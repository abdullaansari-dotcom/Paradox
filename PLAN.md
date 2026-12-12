# SilentShield v2 — Team PARADOX — PS4: Protecting the City's Data

> Round 2 = 24-hour build, **simulation only**. The exact twist is revealed offline at the start, so every part is a separate module you can swap.
> Rule: every member must be able to explain and change any line. Code nobody can explain = disqualification.

---

## 0. Where we are coming from (Round 1) and what changes

**Round 1 SilentShield** (what the judges already saw): per-device keys, AES-CCM authenticated encryption, sequence counters against replay, verification at a local ward gateway, safe behaviour when the cloud link drops. Scenario: 3 Bengaluru wards, 60 water sensors, 3 gateways. Stack: Python + `cryptography` (AESCCM), FastAPI, SQLite, dashboard.

Round 1 also admitted its own weak spot, in writing:
> "physical extraction from a compromised device remains a risk."

**Round 2 story: "In Round 1 we told you our weak spot. Today we closed it."**

| | Round 1 | Round 2 (v2) |
|---|---|---|
| Scenario | Water sensors | **Electricity grid: smart meters, transformer meters, remote ON/OFF switches** (organisers allowed a better idea) |
| Crypto | AES-CCM, same for all | AES-CCM, **tag size by risk class** (4 / 8 / 16 bytes) — still standard crypto, no custom cipher |
| Replay | counter | counter + **sliding window** (handles out-of-order packets) + **command expiry** |
| Captured device | "remains a risk" | **Transformer is the witness**: energy balance + per-meter **trust score** finds the liar |
| Commands | same checks as data | **Meter safety envelope** + gateway **mass-disconnect circuit breaker** |
| Explainability | log reason | every decision has a **reason code** shown in the UI |

Round 1 is a starting point, not a cage: where we have something better, we take it.

### Upgrades beyond Round 1
| Area | Round 1 choice | v2 choice | Why it's better |
|---|---|---|---|
| Cipher | AES-CCM only | **Pluggable cipher: AES-CCM + ASCON-128** (NIST's lightweight standard, built for tiny chips), benchmarked side by side | We measure the choice instead of claiming it |
| Keys | fixed per-device key | **Key ratchet**: every epoch `key_next = HKDF(key_now)`, old key deleted | A meter stolen today cannot decrypt yesterday's captured traffic (forward secrecy, almost free) |
| Captured device | "remains a risk" | Transformer witness + trust score | Closes the weak spot Round 1 admitted |
| Commands | same checks as data | Safety envelope + mass-disconnect breaker + expiry | Authenticated ≠ safe |
| Transport | MQTT over Wi-Fi | In-memory lossy link first (we control drop/delay/corrupt for demos); MQTT topic names kept so a real broker can be plugged in | Repeatable demos, no broker setup risk |

---

## 1. Scenario: a Bengaluru electricity pilot (simulated)

- 3 wards → each ward has 1 **gateway** and 4 **transformers** (the grey box on the pole) → each transformer feeds ~15 **houses** = ~180 smart meters.
- **Smart meter** (in each house): sends energy used every interval; has a **relay** = remote ON/OFF switch the company can use (e.g. prepaid balance over).
- **Transformer meter**: measures total energy sent out to all its houses.
- **Critical loads** flagged: hospital, traffic signals, water pumping station.

Note: electricity meters run on mains power, so the constraint is **not battery**. It is:
1. **Cheap chip** (little memory/CPU),
2. **Slow, paid data link** (RF mesh / cellular data billed per MB — multiply every extra byte by crores of meters),
3. **Gateway load** (thousands of messages per second to verify).

---

### Real-city scale (simulation is a small pilot slice)
- A real ward has tens of thousands of meters over several km². Radio reach is limited, so a real ward has **many gateways** (one per transformer / few streets, like real data concentrator units), not one.
- Each gateway is independent (own windows, rate limits, log) → add gateways to grow (horizontal scaling). Cost per meter on a gateway ≈ 258 bytes; 10,000 meters ≈ 2.6 MB.
- Each meter has one **home gateway**; if a neighbouring gateway also hears it, it forwards to the home gateway (so the replay window lives in one place).
- **Area master keys**: a gateway never holds the city master. area_master = HKDF(city_master, gateway_id); meter keys derive from the area master. A stolen gateway exposes only its own area.

## 2. Attacks we handle

| # | Attack | Example | Caught by |
|---|---|---|---|
| A1 | Eavesdrop | read a house's usage pattern (tells when nobody is home) | AES-CCM encryption |
| A2 | Tamper | change 12 units → 2 units in the air | AES-CCM tag |
| A3 | Spoof | fake meter sends readings | per-device key / unknown ID |
| A4 | Replay reading | resend yesterday's low reading | counter window |
| A5 | **Replay command** | record one valid "OFF" and resend it | counter + expiry |
| A6 | **Mass disconnect** | valid-looking "OFF" to 5,000 meters at once | gateway circuit breaker + meter safety envelope |
| A7 | **Captured meter (theft)** | open meter, steal key, under-report with valid crypto | **transformer witness + trust score** |
| A8 | Flood | junk packets to overload the gateway | cheap checks first + rate limit |
| A9 | Gateway ↔ cloud link down | — | local verification keeps working, commands expire; a gateway→cloud store-and-forward queue is design only (not built) |
| A10 | **Open meter cover** (physical tamper) | thief/owner opens the meter to pull the key | tamper switch → meter wipes key + sends ALARM → gateway quarantines it |

---

## 3. Build phases (do them in order — each one runs on its own before the next starts)

Every phase lists: **Goal → Files → Concept you learn → Done when.**

### Phase 0 — Setup (30 min)
- Goal: project skeleton, virtual env, git repo, dependencies.
- Files: `requirements.txt`, `README.md`, folder layout below.
- Deps: `cryptography`, `fastapi`, `uvicorn`, `pydantic`, `pytest`. (SQLite comes with Python.)
- Done when: `pytest` runs (0 tests) and `uvicorn` serves "hello".

```
silentshield/
  grid/        model.py           # wards, transformers, houses, load curves, line loss
  crypto/      keys.py packet.py  # per-device keys, packet format, AES-CCM, tag tiers
  devices/     meter.py transformer.py relay.py
  net/         link.py            # lossy link: drop, delay, duplicate, bit-flip
  gateway/     verify.py replay.py policy.py witness.py trust.py eventlog.py
  commands/    issuer.py safety.py
  attacks/     lab.py             # A1–A9
  sim/         engine.py clock.py # runs everything tick by tick
  bench/       bytes.py detection.py
  api/         app.py             # FastAPI + WebSocket
  ui/          (Phase 10)
  tests/
```

### Phase 1 — Grid model (the fake city) (1.5 h)
- Goal: generate realistic electricity numbers. Each house follows a daily curve (low at night, peaks morning and 7–10 pm) + random noise. Transformer reading = sum of houses + line loss (3–6%, varies slightly).
- Concept: *simulation with a seeded random generator* → same seed = same run = repeatable demo.
- Done when: printing one simulated day shows the evening peak and transformer ≈ sum of houses + loss.

### Phase 2 — Crypto core: the SilentShield packet (2.5 h)
- Goal: `seal(device, reading)` → bytes, `open(bytes)` → reading or a **reason code** on failure.
- Packet (header is sent in clear but authenticated as AAD):
  ```
  | ver 1B | class 1B | device_id 2B | counter 4B | ciphertext | tag 4/8/16B |
  ```
- **Nonce = device_id ‖ counter ‖ padding** (13 bytes) → never sent, never repeats as long as the counter never repeats.
- **Per-device key = HKDF(master_key, device_id)** → one stolen meter key is useless for any other meter.
- Tag tiers: T0 reading = 4 B, T1 alarm = 8 B, T2 command = 16 B. (`AESCCM(key, tag_length=...)` supports these.)
- Concept: *AEAD* = encryption + tamper seal in one step; *nonce reuse* is the classic way to break it.
- Done when tests pass: round trip ok; one flipped bit → `TAG_FAIL`; wrong key → `TAG_FAIL`; changed header → `TAG_FAIL`.

### Phase 3 — Devices + lossy link (2 h)
- Goal: `SmartMeter`, `TransformerMeter`, `Relay` objects that read from the grid model and send packets through `Link`.
- `Link` settings: drop %, delay range, duplicate %, bit-flip %.
- Meters store their counter and persist it every K messages; on reboot they jump ahead by K (never reuse a counter).
- **Self-changing key (ratchet)**: key epoch = counter // 96 (~1 day of readings). Next epoch key = HKDF(previous), old one deleted from the meter. Gateway derives any epoch's key from the master. No clock, no GPS, no extra bytes.
- **Tamper switch**: opening the cover wipes the key and sends one ALARM.
- Optional batching: 4 readings in one packet → one header + one tag.
- Concept: *unreliable network* — like UDP: packets can be lost, late, doubled or corrupted.
- Done when: 180 meters send for 1 simulated day; gateway side receives ~(100 − drop)% of them.

### Phase 4 — Gateway verification pipeline (2.5 h)
- Order matters — **cheapest check first** so junk is thrown away before expensive crypto:
  1. parse + known device ID? → `UNKNOWN_DEVICE`
  2. device quarantined? → `QUARANTINED`
  3. rate limit → `RATE_LIMIT`
  4. counter inside sliding window and not seen? → `REPLAY` / `TOO_OLD`
  5. AES-CCM open → `TAG_FAIL`
  6. value sanity (negative, impossibly high) → `IMPLAUSIBLE`
  7. ✅ `ACCEPTED`
- Sliding window = remember highest counter + a 64-bit bitmap of the recent ones (same trick as IPsec).
  It is an anti-replay window, NOT an in-order delivery window: no waiting for gaps (readings are never resent, so waiting would freeze forever), no ACKs for readings.
- Window boxes are ticked ONLY after the seal verifies (a fake #901 can never block the real #901).
- **Clone detection**: each ticked box also keeps a 4-byte fingerprint of the accepted message. Same token + identical bytes = network duplicate (drop quietly). Same token + DIFFERENT bytes with a valid seal = two devices share one key → `CLONE_DETECTED`, quarantine.
- Every decision → SQLite `events` table: time, device, decision, reason code, details.
- Concept: *defence in depth* and *fail fast*.
- Done when: unit tests for each reason code + one full simulated day logs only `ACCEPTED` (and link-noise `TAG_FAIL`s).

### Phase 5 — Commands that can't be abused (2 h)
- `issuer.py`: city signs a command `{target, action ON/OFF, counter, expires_at}` as a T2 packet.
- `safety.py` on the meter/relay (runs even if the command is perfectly valid):
  - expired → refuse; counter not fresh → refuse
  - max N switches per hour
  - critical load (hospital, signals, water pump) → OFF needs a second, separate confirmation
- Gateway **circuit breaker**: if OFF commands in the last minute exceed X% of a ward → hold all, alert operator.
- Concept: *authenticated ≠ safe*. Crypto proves who sent it, not that it's sensible.
- Done when: valid OFF works; replayed OFF refused; expired OFF refused; 5,000-meter OFF blast held; hospital OFF waits for confirm.

### Phase 6 — Transformer witness + trust score (the killer feature) (3 h)
- Each window (e.g. 15 sim-minutes), per transformer:
  `gap = transformer_energy − Σ house_readings − expected_loss`
- If gap is above the noise band → something is wrong under this transformer.
- **Find the liar (leave-one-out / history)**: for each meter, compare its reading to its own history and to the gap; the meter whose drop matches the gap pattern gets blamed. Over many windows the blame concentrates on the real thief.
- **Trust score** 0–100 per meter: drops when blamed, recovers slowly when clean (moving average). Below 40 → `SUSPECT`, below 20 → `QUARANTINED` → its readings are refused at the gateway (check 3). *(12 Dec: no key is revoked or re-issued; earlier wording claimed that.)*
- Concept: *a second, independent source of truth* — physics doesn't care if your key is valid.
- Done when: capture 1 meter → caught within a few windows; normal noise → no false alarm over a simulated week.

#### Phase 6b — Multi-day thief tracking (Samuel's design, 12 Dec; build later)
- **Problem (measured):** judging one hour at a time, an honest home's normal swing (~20%) hides a 10–40% thief, so those thieves are never named; with 5–15 thieves on one transformer only ~40% are named, because no single house explains the whole gap.
- **Key observation:** honest homes **fluctuate both ways** (−20%, −10%, 0, +20%…) around their usual. A thief is **always below** his usual: he stays steady at −20% if he is smart, or goes lower if he is greedy. He **never comes back up**.
- **Method:** when a transformer is flagged, start **observing each of its houses for 3–5 days**. Per house, keep running evidence of "how often and how much below its usual" (e.g. CUSUM-style sum that honest up-and-down swings cancel out, but a one-way thief keeps growing). Compare against habits learned **before** the flag (freeze habit learning for houses under observation, so a thief can't drag his own "usual" down). Rank the houses by evidence and name the ones that stand out.
- **Collusion:** same tracking, per house, so each of 5/10/15 thieves builds up his own evidence; no need for one house to explain the whole gap.
- **Goal:** name a steady 20% thief **within 3 days**; for groups, pinpoint within 3–5 days.
- **Must keep:** 0 innocents blamed (re-run the bench: theft-size + collusion + false-alarm week) before claiming any new number.
- **Proof tab shows BEFORE vs AFTER (Samuel, 12 Dec):** the numbers from before 6b are frozen in `bench/baseline-before-6b/summary.json` (copied 12 Dec from `bench/out/summary.json`). After 6b, re-run the bench and show both side by side in the Proof tab (theft-size and collusion charts: "before" bars vs "after" bars, plus false alarms before/after), so judges see what the upgrade changed.

### Phase 7 — Attack lab (2 h)
- `attacks/lab.py`: one function per attack A1–A9, each returns `{attack, what attacker did, what system did, reason code, caught: bool}`.
- Done when: `python -m attacks.lab --all` prints a table, every row caught (A7 caught by witness, not crypto).

### Phase 8 — Proof numbers (bench) (2 h)
- **Bytes**: per message, per class, vs "16-byte tag on everything" vs a rough TLS-session estimate → scale to 1 crore meters × messages/day = GB/day saved.
- **Gateway speed**: verifications per second on a laptop.
- **Detection vs number of captured meters**: 1, 2, 5, 10, 20 colluding thieves under one transformer → detection % and time-to-detect. Show where it breaks and why (honest failure case).
- **False alarm rate** across a simulated week.
- Done when: each produces a CSV + a chart for slides/UI.

### Phase 9 — API + live sim (1.5 h)
- FastAPI: `GET /state`, `GET /events`, `POST /attack/{name}`, `POST /command`, `POST /sim/speed`, `POST /link/outage`.
- WebSocket `/live` streams ticks: readings, decisions, trust scores, alerts.
- Done when: open browser console, see live JSON flowing; attack endpoint makes events appear.

### Phase 10 — UI (your specialty) (as much time as is left)
Screens the judges should see:
1. **City map** — wards → transformers → houses as nodes; glow green/amber/red by trust score; packets animated along the lines.
2. **Attack console** — big buttons A1–A9 that the *judges* press; each shows a step-by-step "what happened" card with the reason code.
3. **Transformer witness panel** — live bar: energy sent vs energy reported; the gap lights up; the blamed meter is highlighted.
4. **Command center** — send ON/OFF, watch safety envelope / circuit breaker decisions.
5. **Proof panel** — bytes saved, verifications/sec, detection-vs-thieves chart.
6. **Outage switch** — cut the cloud link, show gateway still working, queue growing, then syncing. *(12 Dec note: the gateway→cloud queue was NOT built; the live "Cut network" is a meter→gateway outage. Don't claim a queue.)*

### Phase 13 — Judge-friendly redesign (decided 12 Dec by Samuel after clicking every button)
**Why:** Samuel (our "non-expert judge") pressed every button and could not follow it: cards are walls of technical words, "gibberish" is never actually shown, nothing is pictorial, there is no flow from attack → check → result, God view seems to do nothing, and after skipping days there is nowhere that clearly says "we caught these thieves → inspector sent → quarantined". **Goal: a judge who knows nothing understands every button in ~10 seconds, by looking, not reading.** Product copy stays professional (no slang). No unmeasured numbers anywhere.

**13.1 Every attack card becomes a visual story (A1–A10, CONTROL, and any new red-team cards)**
- Same 4-beat flow for every card, animated step by step, with a "Next →" / auto-play: **① What the attacker tries** (one plain sentence + picture) → **② What travels on the air** (the real packet as 16 coloured byte tiles, from the backend, not fake) → **③ The guard's 7 checks** (a row of 7 gates; the packet walks through; the gate that stops it lights red with a plain reason, e.g. "Seal doesn't match: someone changed it") → **④ Result** (big STOPPED / GOT THROUGH, what was protected, time to stop, in plain words).
- Show the real thing, not a description: A1 shows **what the attacker wanted** ("House 17 used 12.3 kWh") next to **what he actually sees** (the real ciphertext hex) → "gibberish" is visible. A2 shows the exact flipped bit highlighted and the seal mismatch. A4/A5 show the old token vs the window. A6 shows 180 OFF arrows hitting the breaker, 9 pass, 171 held, as a picture. A7 shows the sent-vs-reported bars and the trust score falling over hours. A8 shows the flood hitting the ticket machine. A9 shows the radio cut, totals healing after. A10 shows the cover opening and the key icon turning to WIPED.
- Technical detail (reason codes, counts) moves to a collapsible "Details for engineers" section. The main view uses plain words + icons.
- Backend: each lab card returns the structured data the visual needs (packet bytes, which check fired, timeline points), not only sentences. Add tests for the new card fields.
- Optional (if time): "Play on the live city": the camera flies to the target house/transformer and the attack is shown there.

**13.2 Every button explains itself**
- Plain labels + one-line helper text or tooltip on every control. Examples: speed "30m/s" → "1 sec = 30 min"; "+1 day" → "Skip 1 day (let the guard learn normal life)"; add **"+5 days"**; "Kill a gateway" → "Switch off a ward's guard"; "God view" → "Show the truth (audience only)".
- A short legend for the 3D city (what lit windows, roof colours, flying lights mean).
- A first-time "guided tour" overlay (3–5 steps) is welcome if time allows.

**13.3 Fix God view (bug)**
- Today it only tints the small roof band of houses rigged from the live inspector (`ui/src/three/City.tsx` ~line 330, `m.truth.hides > 0`), stops once quarantined, ignores hooks and open covers, and lab attacks run on separate cities, so with no live thief **nothing visible happens**. The guide claims it also shows hooks and covers.
- Fix: clear visual (e.g. red beam/outline over real thieves, hook marker on the pole, open-cover icon), a banner "God view: showing the truth the guard cannot see", and an empty-state message "No hidden attacks right now: rig a meter or add a hook to see them."

**13.4 "Cases" panel: show that we caught them (the missing payoff)**
- A clear place, visible after "+1 day / +5 days", that tells the story per incident: **Transformer W1-T2 flagged → houses under observation (Phase 6b: day 1/3, 2/3…) → suspect named (#17) → "Inspector needed" → quarantined**, with a timeline and a mini chart of the house's reported usage vs its usual (the thief's line stays below; honest homes swing both ways).
- Alerts become prominent and human: icon + plain sentence + what to do ("Send an inspector to house #17"). Quarantined / suspect / inspector-needed states visible on the map and in the case list.
- After a day-skip, show a short **"While you skipped: N thieves named, M inspectors needed, K quarantined, 0 innocents blamed"** summary.

**13.5 Phase 6b: multi-day thief tracking** — see Phase 6b above (backend + tests + bench), and feed its observation state into the Cases panel.

**13.6 Proof tab**
- **Before vs after 6b** side by side (baseline frozen in `bench/baseline-before-6b/summary.json`).
- **"Re-run measurements" button** (background job, progress, auto-refresh).
- Charts and numbers explained in plain words under each one.

**13.7 Story mode faster** — one swipe / arrow key = next scene (snap), clickable scene dots, lower damping.

**13.8 Small fixes and honest wording** — every item in HANDOVER "Fix backlog" (crypto demo crash, "key revoked" claim, A9/cloud-queue claim, pinned requirements, etc.) plus anything the judge/red-team reports find.

**13.10 Judge + red-team findings (reports in `docs/judge/REPORT.md`, `docs/redteam/REPORT.md`, `docs/judge-redteam/SUMMARY.md`; all measured, nothing changed yet).** Do F1 and F3 FIRST: they are the two ways the live demo can visibly break.
- **F1 (B1, do first): hospital two-person OFF fails live.** `CONFIRM_WINDOW_MIN = 10` sim-minutes in `commands/safety.py`; at default speed that is ~0.3 real seconds, so a real second approve gets `BAD_CONFIRM` (works only when paused). Fix: auto-pause / hold the clock while a critical OFF waits for its second key, or measure the confirm window in real seconds for the live demo. Test: hospital OFF, advance a few live ticks, approve as a different operator → `DONE`.
- **F3 (B2/R06, do second): crash when a whole street is switched off.** Switching off all 15 houses under an ordinary transformer (reproduced on 9003) makes the transformer energy go slightly negative (its ±0.3% meter noise) → `ValueError: energy can't be negative` kills the tick. Fix: clamp to `max(0.0, …)` in `devices/fleet.py` (or in `SmartMeter.add_usage`). Test: all non-critical houses under one transformer OFF, run 4 slots, no exception, reading ≥ 0.
- **F2 (R03): slow-drip blackout raises no alert.** Pacing OFFs just under the breaker (3 per 10 min per ward) darkened **72 homes in 24 h with 0 alerts**. Fix: cumulative `WARD_MOSTLY_DARK` alert when the share of a ward currently OFF stays above a threshold, independent of the 10-minute rate. Test: paced OFFs → alert fires. New lab card **A11 "Slow blackout"**.
- **F4 (R01): no city-wide seal-guessing alarm.** 720 forged seals spread 4 per meter → all rejected (`TAG_FAIL`), but no alert, since detection is per meter. Fix: gateway-wide TAG_FAIL counter → `WIDE_SEAL_GUESSING` in `gateway/policy.py`. Test: one bad seal to each of 180 meters → one city-wide alert, no per-meter alerts. New lab card **A12 "Distributed seal guessing"**.
- **F5 (R05): product API has no login, CORS `*`.** `/command`, `/breaker/release`, `/gateway/{ward}` accept anyone. Fix: split SIMULATION vs PRODUCT routes; operator bearer token (env var) on product routes; tests 401 without / 200 with. Decide with Samuel; at minimum say on stage "demo server".
- **F6 (B3): dev-only console error** `createRoot() called twice` on mode switch. Silence before stage.
- **A6 card:** extend notes with the new cumulative check; add a regression test for R06.
- **Accepted honest limits (say them, don't hide):** R02 (flooding a real meter's ID silences it during the flood: detected instantly as `FLOOD`, 0 energy lost); R04 (small/slow theft: 15% steady and a +2%/day ramp to 14% were not named at house level; Phase 6b is our attempt to improve this, then re-measure).
- **Wording watch-items:** gateway speed fell ~10× (42,894 → 4,372 msg/s) when re-run on a busy laptop, so quote it as "on one idle laptop core" and re-measure with other servers closed before showing it; keep "estimate, handshake excluded" next to the DTLS/JSON rows; keep "measured over 10 city-weeks" next to "0 false alarms".
- **Questions we can't fully answer yet:** ASCON benchmark (planned, not built: "cipher sits behind an interface"); gateway→cloud sync after an outage (design only: store-and-forward, idempotent by token); transformer meter itself captured (cross-check one level up: written, not built).

**13.11 3D lag: make the whole UI fast, not just Story (Samuel, 12 Dec: "it's lagging the 3D interface").**
- Measure first: Chrome Performance panel / an FPS counter on the Story and Control room at 1440×900, idle and while the sim runs at 120 m/s; note what eats each frame (React re-renders from every WebSocket tick, drei `<Html>` labels, shadows, pixel ratio, per-frame loops, post-effects).
- Likely fixes (apply only what the measurement shows): zustand selectors so a tick doesn't re-render the whole tree; cap pixel ratio (`dpr={[1, 1.5]}`); fewer or cheaper `<Html>` labels; no real-time shadows where baked lighting will do; instancing everywhere; throttle non-visual UI updates (logbook, counters) to a few per second; `frameloop="demand"` where nothing moves; Story snap + lower damping (13.7).
- Done when: both screens feel smooth on this laptop, with before/after FPS numbers measured and noted in HANDOVER (no unmeasured claims).

**13.9 Keep the guide true** — update `docs/guide/guide.html` + re-render the PDF for every changed screen/button; update screenshots.

**Done when:** a teammate who has never seen the app can press any button and say in one sentence what happened; after "+5 days" with 5 thieves on one transformer, the Cases panel shows who was caught, when, and what to do; God view visibly shows hidden attacks; Proof shows before vs after; `pytest` and `npm --prefix ui run build` green; checked in the browser at 1440×900 and ~1280×720 with screenshots.

### Phase 12 — Realistic scale-up (after the model works end to end)
- Research real public data for Jayanagar, Koramangala, Indiranagar: households, shops, population, typical monthly units (BESCOM tariffs/consumption), rough transformer counts and sizes.
- Feed it into `CityConfig` (more transformers, realistic houses per transformer, building mix per ward).
- Add many gateways per ward (home gateway per meter, area master keys).
- Check Python speed at tens of thousands of meters; if slow, sample or batch.
- Re-run the proof numbers (Phase 8) at real scale.

### Phase 11 — Harden + rehearse (last 2–3 h)
- Freeze features. Fix bugs only.
- Each member explains every folder out loud to the others (judges may ask anyone).
- Update deck: same 6 headings, Round 1 → Round 2 story.
- Record a backup demo video in case the laptop/Wi-Fi fails on stage.

---

## 4. Cut list (cut from the top if behind)
1. Packet batching
2. Key epoch rotation animation (just quarantine)
3. Real MQTT broker (in-memory link is fine; keep the same topic names)
4. TLS comparison in bench
**Never cut:** tag fail, replay rejection, command replay + mass-disconnect breaker, transformer witness catching a captured meter, offline gateway, event log with reasons.

## 5. Demo script (~3 min)
1. "In Round 1 we admitted one weak spot: a captured device. Today we close it."
2. Map live, all green. Judge presses **Tamper** → rejected `TAG_FAIL`.
3. Judge presses **Replay OFF command** → rejected `REPLAY`.
4. Judge presses **Mass disconnect** → circuit breaker holds it.
5. Judge presses **Capture meter #47** → crypto says valid ✅… transformer gap appears… meter #47 trust drops… quarantined. **Wow moment.**
6. Pull the cloud plug → gateway keeps working.
7. Proof panel: bytes saved at city scale, detection vs number of thieves (and where it breaks).

## 6. Failure cases we talk about honestly
- Many thieves on one transformer colluding → blame spreads; detection drops (show the graph). Mitigation: transformer-level alert still fires; field inspection.
- Transformer meter itself captured → cross-check with feeder meter one level up (same idea, one level higher).
- Meter reboot → counter jump-ahead prevents reuse.
- Real power cut vs attack → transformer reports zero too, so no false blame.
- Master key leak on the server → catastrophic; keep it only on the gateway/HSM, rotate per epoch.
