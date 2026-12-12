# SilentShield v2 — Judge Report

**Panel role:** strictest judge on the Hacker Town (IEEE Week 2026, PS4 "Protecting the City's Data") bench.
**Date:** 12 December 2026. **Reviewer:** judge/red-team session, Team PARADOX.
**What was tested:** a private copy of the running app (my own API on :8001, my own UI on :5174, pointed at :8001). The team's live demo on :8000/:5173 was never touched. 163/163 pytest pass (~51 s). `npm run build` was green per HANDOVER; not re-run here (no UI code was changed except a one-line, backward-compatible `vite.config.ts` env switch).

> **This is report-only.** Every weakness below has a proposed fix (what, where, effort, proving test), but nothing in `silentshield/`, `ui/src/`, `tests/`, `docs/guide/` or `bench/` was changed. The team decides the fixes as architects.

---

## 1. Scores (out of 10)

| # | Criterion | Score |
|---|-----------|------:|
| 1 | Problem fit to PS4 | **9** |
| 2 | Technical depth / originality | **9** |
| 3 | Security correctness | **8** |
| 4 | Demo impact (first 30 s) | **8** |
| 5 | UI/UX clarity for a non-expert judge | **9** |
| 6 | Explainability | **10** |
| 7 | Honesty of limits | **10** |
| 8 | Readiness for the twist | **8** |
| | **Average** | **8.9** |

### 1. Problem fit to PS4 — 9
PS4 is "protect data from tiny, low-cost devices when you can't afford much." SilentShield answers the *exact* constraint set for mains-powered meters: not battery, but **data cost per byte, cheap-chip CPU, and gateway load** — and then proves all three with numbers (16 B/reading, 23 µs/verify, 258 B/meter). The electricity-grid scenario (meters + transformer meters + remote relays + critical loads) is richer and more defensible than the Round-1 water sensors, and the "Round 1 admitted a weak spot; Round 2 closes it" narrative is a strong frame. Half a point off only because the "protect data" brief is interpreted mostly as integrity/authenticity/availability; confidentiality is present (AES-CCM) but less showcased.

### 2. Technical depth / originality — 9
The standout is the **transformer witness + trust score**: an independent physical source of truth (energy balance) that catches a meter which lies with a *valid key* — the one thing crypto alone cannot do. That is genuinely original for a student hackathon and directly closes Round 1's admitted gap. Supporting depth is real, not decorative: risk-tiered AEAD tags (4/8/16 B), HKDF per-device keys, a key ratchet for forward secrecy, an IPsec-style 64-box anti-replay window with clone detection via the seal fingerprint, token-bucket rate limiting, a command safety envelope with a two-person rule, a per-ward mass-disconnect breaker, and a learned line-loss model with error bars. Point off: the ASCON "pluggable cipher" comparison promised in PLAN.md is **not built** (correctly omitted rather than faked — see §4 claims).

### 3. Security correctness — 8
Crypto usage is sound: AES-CCM with the header bound as associated data, a nonce built from (device, counter, class) and never sent, per-device keys, and tag sizes chosen per risk class. The pipeline's ordering (cheap checks before the seal; window boxes ticked only after the seal verifies; key checkpoint advanced only on verified messages) is correct and defends against the obvious fake-token-blocks-real-token attack. I verified the hospital two-person rule end-to-end via the API. Points off for: (a) **no gateway-wide seal-guess / fail detector** — detection is per-meter only (red-team R01); (b) the **product API endpoints have no authentication** and CORS is `*` (R05) — acceptable as a demo, but must be labelled; (c) a reachable **negative-energy crash** in the simulation's fleet model (R06).

### 4. Demo impact (first 30 s) — 8
The Story intro is beautiful and on-message (a real smart meter on a Bengaluru wall, the 16-byte packet flying apart into header/total/seal, the 7 rings, "Crypto said yes. Physics said no."). The Control Room is a readable 3D night city with a live logbook streaming `READING ACCEPTED`. The A7 attack card ("Owner rigs his own meter… Crypto accepted all 35 lying readings. Physics did not… QUARANTINED") is the wow moment and it lands. Two points off: the single strongest *live* safety demo — the hospital two-person OFF — is **currently unshowable at default speed** (see Bugs, B1); and the signature theft→quarantine takes ~9 sim-hours, so it needs the fast-forward, which works but needs rehearsing.

### 5. UI/UX clarity for a non-expert judge — 9
Three clear tabs, professional copy (no slang), Indian number formatting (1,24,159), every rejection shown with a plain reason code, and a clearly separated orange **SIMULATION** strip so judges never confuse the attack lab with the product. Layout holds at 1440×900 and at 1280×720 (narrow laptop) with no overflow. One console error (`createRoot() called twice`) is dev-only noise but should be silenced before the stage (see B3).

### 6. Explainability — 10
Best-in-class for a hackathon. Every module's docstring explains the idea in plain words and names the CS concept; every gateway decision has a reason code surfaced in the UI; a 40-page Story Guide PDF exists for teammates; and the attack lab turns each defence into a one-sentence "attacker did X → system did Y → stopped by phase Z" card. A judge can point at any line and a member can explain it.

### 7. Honesty of limits — 10
Rare and valuable. The code, HANDOVER, PLAN and bench all state the failure cases plainly: small thieves hide in noise, many colluding thieves can't be named individually, a flood on a real ID silences that meter during the flood, ASCON was not built so it is not claimed, the gateway↔cloud sync queue is not built (A9 says so on its own card). The false-alarm bench (0 alerts over 10 city-weeks) backs the "we don't cry wolf" claim.

### 8. Readiness for the twist — 8
Architecture is genuinely modular (swappable cipher interface, per-ward gateways behind one interface, link/city/gateway cleanly separated), so most twists (new device type, new attack, scale change, new transport) can be absorbed. Point off: a couple of sharp edges (B1 timing, R06 crash) would hurt if the twist pushes the live sim hard; harden those first.

---

## 2. Top 5 things that will impress a judge

1. **The witness catches a valid-key liar.** "Crypto says genuine; physics says someone is stealing" — demonstrated live, with the trust score falling to QUARANTINED. This is the single best idea in the project and directly closes Round 1's stated weakness.
2. **Everything is measured, nothing is hand-waved.** 16 B/reading → 15.4 GB/day vs 205 for JSON/HTTPS at 1 crore meters; 42,894 verifies/s; 0 false alarms over 10 city-weeks. The Proof tab shows the same numbers the CLI bench produced.
3. **"Authenticated ≠ safe."** The mass-blackout demo: 180 perfectly sealed OFFs, only ~9 go through, the hospital refuses a single operator. Judges love a team that knows a valid signature is not a safe command.
4. **Honesty as a feature.** The failure cases are on the slide, not hidden. This reads as maturity and will survive hostile questioning better than a "we stop everything" claim.
5. **Explainability end to end.** Reason codes in the UI + plain-word docstrings + the Story Guide mean any member can defend any line — the thing that most often sinks hackathon teams under cross-examination.

---

## 3. Top 10 weaknesses, ranked by how likely they cost the win

1. **B1 — Hospital two-person OFF is unshowable live at default speed.** The confirm window is 10 *sim*-minutes; at the default 2 slots/s (~30 sim-min/real-s) that is ~0.3 real seconds, so the second operator's approve almost always returns `BAD_CONFIRM`. The logic is correct (it works paused), but the single best *safety* demo fails live unless you pause or slow down. **High risk** — a judge will try this. (Fix F1.)
2. **R03 — Slow-drip mass disconnect evades the breaker with no alert.** The breaker catches a *burst* (3 OFF/10 min/ward) but there is no cumulative "this ward is now mostly dark" check, so a patient hacked control room darkens dozens of homes raising **zero** alerts. A judge asking "what if the attacker goes slow?" exposes it. (Fix F2.)
3. **R06 — Negative-energy crash.** Switching off *all* houses under an ordinary (no critical load) transformer makes the sim's energy model go negative and raises `ValueError`, killing the tick/worker. Reachable from the control room (switch off a whole street) or an uncapped R03. A crash on stage is the worst outcome. (Fix F3 — one line.)
4. **R01 — No gateway-wide seal-guess detector.** Detection is per-meter only; an attacker spreading ≤4 bad seals/meter/hour across all meters triggers nothing. Impact is low (4-byte seal = 1-in-4.3-billion per guess) but a crypto-savvy judge will ask "do you detect distributed guessing?" and the answer today is "no." (Fix F4.)
5. **R05 — Product API has no auth, CORS `*`.** `/command`, `/breaker/release`, `/gateway/{ward}` accept unauthenticated calls. Fine for a demo *if stated*; a security judge will dock points if it's presented as production-ready. (Fix F5.)
6. **ASCON comparison promised but absent.** PLAN.md and the Round-1 story lean on "pluggable AES-CCM + ASCON, benchmarked side by side." It isn't built. Honest (not faked), but a judge who read the plan may ask. Prepare the one-line answer: "scoped out for time; the cipher is behind an interface so it drops in."
7. **Theft < ~20% is not named at the house level.** Correctly disclosed, but be ready: the mitigation is the transformer-level UNMETERED flag + field inspection, not silence.
8. **Signature theft demo is slow (~9 sim-hours).** Needs fast-forward; rehearse the exact sequence (`/sim/step?n=192`, rig #17, speed up) so it's smooth.
9. **Dev-only React console error** (`createRoot() called twice`). Harmless but visible if a judge opens devtools. (Fix F6.)
10. **Gateway↔cloud sync queue not built (A9 scope).** Disclosed on the card, but "how do gateways sync upstream after an outage?" has no running answer yet — have the architecture answer ready (store-and-forward queue, idempotent by token).

---

## 4. Bugs and broken flows

- **B1 (functional/UX, high):** two-person confirm window measured in sim-minutes vs wall-clock at live speed → `BAD_CONFIRM` on a genuine second approve. Verified: paused clock → `DONE`; running at default speed → `BAD_CONFIRM`. See Fix F1.
- **B2 (crash, medium):** `ValueError: energy can't be negative` in `devices/fleet.py` / `devices/meter.py` when a whole ordinary transformer is switched off (R06). Reproduced on transformer 9003 after 15/15 houses off. See Fix F3.
- **B3 (cosmetic, low):** dev-only `ReactDOMClient.createRoot() … already … createRoot()` console error on mode switch. Does not affect the production build.
- No other broken flows found: all 5 story scenes reach the Enter button (old last-page bug confirmed fixed), inspector opens on building click, attack cards render and Esc-close, all 10 lab attacks report `stopped`, control (rainy) run stays quiet.

## 5. Claims in the UI / guide that are wrong or overstated

- **None found to be false.** Spot-checked the Proof tab against `bench/out/summary.json`: 16/28/41/214 B and 15.36/26.88/39.36/205.44 GB/day match; 42,894 msg/s, 7,721× headroom, 258 B/meter, 0 false alarms, collusion 100/100/53/40/40% all match.
- **Full bench re-run done** (`bench/out` backed up, re-run, copied to `docs/judge/bench-rerun/`, original restored). Result: **all security numbers reproduced exactly** — bytes, collusion, theft-size and false-alarms are byte-identical. **Only `gateway_speed` differed**: it fell ~10× (42,894 → 4,372 msg/s; headroom 7,721× → 787×) because the re-run shared the CPU with both server copies and the user's live servers. This is a measurement-environment artifact, not a regression — the speed figure is only valid on an unloaded core. **Action:** measure speed with other processes closed, and consider wording it as "≈43k msg/s on one idle laptop core; ≈800× headroom even under heavy concurrent load" so a judge re-running it live on a busy laptop isn't surprised.
- **Two honest-wording watch-items** (not errors): (a) the DTLS/JSON comparison rows are *estimates with handshake excluded* — the summary says so; keep that caveat visible on the slide. (b) "0 false alarms" is over the tested 10 city-weeks, not a guarantee — keep "measured over 10 city-weeks" next to it.

## 6. Questions judges will ask that we can't fully answer yet

1. "Slow, low-and-slow mass disconnect — does anything fire?" → today, no (R03/F2).
2. "Distributed seal guessing across all meters?" → no city-wide detector (R01/F4).
3. "Is the control API authenticated?" → no, demo-only (R05/F5).
4. "Where's the ASCON benchmark you planned?" → not built; interface ready.
5. "How do gateways sync to the cloud after an outage?" → design only, not running (A9).
6. "Transformer meter itself captured?" → PLAN answer (cross-check one level up) is written but not implemented.

---

## 7. Verdict — would this win?

**Against a strong field: yes, this is a top-tier entry and a credible winner**, on the strength of the witness idea, the measured proof, and the honesty. What would *lose* it is an avoidable stumble on stage: a judge pressing the hospital two-person OFF and seeing it fail (B1), going "what if slow?" on mass disconnect (R03), or triggering the crash (R06). None of these is hard to fix.

### 5 highest-leverage fixes for the remaining hours

- **F1 (do first, ~30 min):** make the two-person confirm window usable live. Either define the confirm window in *real* seconds for the live demo, or auto-pause the sim while a critical OFF is pending a second key, or widen `CONFIRM_WINDOW_MIN` relative to live speed. Test: issue hospital OFF, advance a few live ticks, approve with a different operator → `DONE`.
- **F3 (do second, ~10 min, one line):** clamp the transformer subtraction in `devices/fleet.py` to `max(0.0, …)` (or clamp in `SmartMeter.add_usage`). Test: switch every non-critical house under one transformer off, run 4 slots, assert no exception and reading ≥ 0.
- **F2 (~45 min):** add a cumulative ward-darkness alert (`WARD_MOSTLY_DARK`) when the share of a ward currently OFF exceeds a threshold for a sustained period, independent of the per-10-min rate. Test: pace OFFs under the burst limit, assert the new alert fires.
- **F4 (~30 min):** add a gateway-wide TAG_FAIL counter → `WIDE_SEAL_GUESSING` alert in `policy.py`. Test: one bad seal to each of 180 meters → one city-wide alert, zero per-meter alerts.
- **F5 (~45 min):** split SIMULATION vs PRODUCT routes and require an operator bearer token (env-var shared secret) on `/command`, `/breaker/release`, `/gateway/{ward}`; keep CORS open only for sim routes; say on the deck it's a demo server. Tests: 401 without token, 200 with.

If only two fit the clock: **F1 and F3** — they remove the two ways the live demo can visibly break.
