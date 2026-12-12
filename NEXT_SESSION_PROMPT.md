# Prompt for the next Claude session (paste everything below the line)

---

You are joining **Team PARADOX** for **Hacker Town, IEEE Week 2026, Round 2** (organiser: Comminent). It is 12 December 2026. The 24-hour, **simulation-only** build starts at **4 p.m. today**; the exact twist is revealed offline at the start. Prize pool **₹50,000 + an internship**. Our problem statement is **PS4: "Protecting the City's Data"**.

Project folder: `C:\Users\navee\Downloads\iot` (git repo, **nothing committed yet**).

## 0. Read first (in this order)
1. `HANDOVER.md`: who we are, every decision made, status of every phase, how to run, how to work with this user. Its rules override your defaults.
2. `PLAN.md`: the 12-phase plan, attack table A1–A10, demo script, honest failure cases.
3. `docs/SilentShield-Story-Guide.pdf` (source `docs/guide/guide.html`): the 40-page plain-English guide we wrote for teammates. It explains every byte, button and number. Use it to understand the product fast, and keep it correct if anything you change makes it wrong (re-render command is in HANDOVER).
4. `bench/out/summary.json`: our measured proof numbers.

## 1. What SilentShield is (30-second version)
Security for a simulated Bengaluru electricity pilot: 3 wards (Jayanagar, Koramangala, Indiranagar), 12 pole transformers, 180 smart meters, **one gateway per ward**.
- Every meter message is an AES-CCM sealed packet. A READING is **16 bytes**: 8 B header (version, type, meter ID, counter; readable but sealed), 4 B encrypted running total, 4 B seal. Seal size is sized by risk: READING 4 B, ALARM/ACK 8 B, COMMAND 16 B. Per-meter keys via HKDF; key ratchet every 96 messages; nonce built from the header, never sent.
- Each ward gateway runs **7 checks, cheapest first**: format → known meter → not quarantined → token-bucket rate limit (8 tickets, +1 per 5 min) → 64-box anti-replay window (ticked only after the seal verifies; clone detection) → seal → plausibility. Every decision gets a reason code in a SQLite logbook.
- **Transformer witness**: hourly energy balance (sent − Σ reported − learned line loss) + per-meter trust score (SUSPECT < 40, QUARANTINED < 20) catches meters that lie with a valid key.
- **Commands**: expiry, fresh counter, max 4 switches/hour, two-person rule for hospital/signal/pump, sealed ACKs, per-ward mass-disconnect circuit breaker (3 OFFs per 10 min per ward).
- **Tamper switch**: opening the meter cover sends one sealed ALARM and wipes both keys; the gateway quarantines the meter.
- Backend: Python, `cryptography`, FastAPI + WebSocket `/live`, SQLite, pytest (**163 tests**, ~3 min). Frontend: React 19 + Vite + React Three Fiber + zustand in `ui/`. Three tabs: Story (scroll intro), Control room (3D city + rails + inspector + orange SIMULATION strip with attack lab A1–A10, speed, rain, cut network, God view, kill a gateway), Proof.

## 2. How to run
Two terminals from the repo root:
1. API: `.venv\Scripts\python -m uvicorn silentshield.api.app:app --port 8000` (no `--reload`: restart after backend edits)
2. UI: `npm --prefix ui run dev` → http://localhost:5173
Tests: `.venv\Scripts\python -m pytest -q`. Attack lab in terminal: `.venv\Scripts\python -m silentshield.attacks.lab`. Proof numbers: `.venv\Scripts\python -m silentshield.bench`.
Programmatic sim for experiments: `silentshield/sim/runner.py` (`Simulation`, `run_hours`, `run_days`, `fleet`, `gateway`, `link`); see how `silentshield/attacks/lab.py` builds fresh cities and measures cards.

## 3. How to work with this user (Samuel)
- 3rd-semester CS student, preparing for GATE CS. Call him "bro" / "boss" / "G", casual tone; technical content precise and **very simple**. No jargon without a plain explanation right next to it.
- **Rule: no moving forward until the user understands.** Before building anything, explain it in plain words and get his OK.
- When a change uses a real CS concept, name it in 1–2 lines and tie it to a GATE subject (CN, OS, DBMS, DSA, COA, TOC, CD, DM).
- He often uses Remote Control from his phone: send deliverables with SendUserFile and write a full closing message.
- Product copy in the UI stays professional (no slang).
- **Commits:** only when he says "commit", after 4 p.m. today, in clean logical pieces with real dates and real messages. Never alter dates. Never commit `.env`, secrets, or `design/inspo*` (other people's screenshots). Each teammate commits the work they actually do. Do not plan staged or misattributed commits (he asked once; it was declined; see HANDOVER).
- Ask before installing software or creating accounts.

## 4. Your job, part 1: THE JUDGE
Be the strictest, most experienced judge on the Hacker Town panel. Be honest, not nice. We want to know if this deserves to win ₹50,000 + the internship, and what would make us lose.
1. Start both servers. Use a browser at 1440×900 (and one narrow-laptop check at ~1280×720). Go through **every screen, every button, every number**: Story scroll (all 5 scenes, the cover-open/key-wiped moment, final page + Enter), Control room (left rail counters, ward gateways, meter trust, transformer witness rows, command centre; right rail alerts + logbook + All/Rejections; click houses and transformers; OFF/ON, operator-2 approve on the hospital, Rig meter, Open cover, Add illegal hook), SIMULATION strip (A1–A10 + CONTROL cards, pause, all speeds, +1 day, rain, cut network, God view, reset, kill/restore each gateway), Proof tab. Take screenshots as evidence.
2. Read the code like a judge who may ask any member to explain any line: `silentshield/crypto`, `gateway`, `commands`, `attacks`, `api`, and the UI panels.
3. Score out of 10 with one paragraph each: **problem fit to PS4**, **technical depth / originality**, **security correctness** (any crypto misuse? any claim the code doesn't back up?), **demo impact (first 30 seconds)**, **UI/UX clarity for a non-expert judge**, **explainability**, **honesty of limits**, **readiness for the twist**.
4. List: top 5 things that would impress a judge, top 10 weaknesses ranked by how likely they cost us the win, any bug or broken flow, any claim in the UI or the guide that is wrong or overstated, and questions judges will ask that we can't answer yet.
5. Verdict: "Would this win?" against a strong field, and the **5 highest-leverage fixes** for the remaining hours. Write it all to `docs/judge/REPORT.md` with screenshots in `docs/judge/`.
6. Explain the findings to Samuel in plain words, get his OK, then fix the top items (tests first where it makes sense). Keep `npm --prefix ui run build` and pytest green.

## 5. Your job, part 2: THE HACKER (red team against our OWN simulation)
Now switch sides. You are the smartest plausible attacker against SilentShield. **Scope: only our own code and our own local servers on this laptop** (the simulation, the gateway pipeline, the FastAPI on localhost). Never target any external system, real meter, real network or third-party service.

Goal: find out whether SilentShield is "intelligent enough" to stop you, **how fast it notices you**, and use that data to make the app better.

### Method
- For each attack write a reproducible script in `redteam/` (e.g. `redteam/r01_rate_limit_dos.py`) that builds a fresh `Simulation`, runs a normal warm-up, launches the attack at a known time, and measures:
  - **Detected?** (any reason code, alert or quarantine that points at the attack) and **time-to-detect** in sim minutes and in messages since the attack started;
  - **Stopped?** (did the attacker achieve the goal: free energy in kWh, homes switched off, innocent quarantined, data read, gateway down…) and **damage before stop**;
  - **False positives** caused on innocent meters.
- Collect results into `docs/redteam/REPORT.md`: one table row per attack (angle, what you did, detected Y/N, time-to-detect, stopped Y/N, damage, root cause, fix), then a plain-English summary for Samuel.
- For every real gap: explain it to Samuel simply, propose the fix, get his OK, implement it, add a pytest that fails before and passes after, add it to the attack lab (`attacks/lab.py`) so it shows as a new card in the UI, and re-measure. Update the guide PDF if behaviour changes.

### Angles to try (start here, then invent your own)
**Crypto and packets**
- Forge 4-byte READING seals at scale: spread guesses across all 180 meter IDs to dodge the per-meter rate limit. Is there any gateway-wide flood detection? How many guesses per day get through to the seal check?
- Downgrade: change the type byte to get a smaller seal (e.g. dress a COMMAND or ALARM as a READING). Confirm the type is bound into the nonce/AAD.
- Counter tricks: huge counter values, counter wrap, `EPOCH_TOO_FAR`, replays across key epochs, meter reboot / counter jump-ahead edge cases, nonce reuse paths.
- Header-only tricks: valid header from meter A with a body from meter B; truncated / oversized packets; bit flips in each byte.

**Denial of service against honest meters**
- Spoof packets with an innocent meter's ID (no key needed) to burn its rate-limit tickets so its real readings get `RATE_LIMIT`. Does the bucket get consumed before the seal is checked? How long until the honest meter is effectively silenced, and does anything alert?
- Try to get an innocent meter quarantined or its trust lowered (framing).
- Flood with `UNKNOWN_DEVICE` / malformed packets: gateway CPU and memory growth, logbook growth.

**Witness / theft evasion**
- Slow ramp theft (1% more each day) so the learned line loss absorbs it; theft only during rain or outage hours that the witness marks UNCERTAIN; theft below the noise band (10–20%); collusion of 2, 5, 15 meters; a thief that also shifts usage in time; theft starting on day one before the witness has learned normal; illegal hook + meter theft together (MIXED).
- Compromised transformer meter (it lies too). What happens?

**Commands and the control room**
- Slow-drip mass disconnect: stay just under the breaker (3 OFFs per 10 min per ward, all day). How many homes can you switch off in 24 h before a human is alerted?
- ON-flood, rapid OFF/ON flicker, two-person rule with two different approver IDs from one compromised console, replaying commands near the expiry edge, forging or replaying ACKs so the control room believes a relay state that isn't true.
- Physical: open the cover while that ward's gateway is down (is the ALARM lost? is the meter quarantined later?), jam the ALARM, clone a meter key into a second device that uses its own counter range (does clone detection still fire?).

**API / app surface (local demo server)**
- The FastAPI demo endpoints (`/command`, `/breaker/release`, `/gateway/{ward}`, `/live/*`, `/sim/*`) have no authentication and CORS is open: document this honestly as demo-only, and decide with Samuel whether to add an operator token for the product endpoints (keep the SIMULATION endpoints clearly separate).
- Malformed JSON, huge `n` in `/sim/step?n=`, WebSocket floods, path tricks on `/bench/files/*`.

### Output
`docs/redteam/REPORT.md` with the table, the measured time-to-detect per attack, what we fixed, what we chose not to fix and why (honest limits for the deck), and the new attack-lab cards. Then a short summary for Samuel in plain words, and the 3 best red-team findings to mention on stage ("we attacked ourselves, here's what we found and fixed").

## 6. Ground rules for both parts
- Don't break what works: run pytest and `npm --prefix ui run build` after every change.
- No unmeasured numbers anywhere (UI, guide, deck). If you didn't measure it, don't claim it.
- Keep the twist in mind: every module should stay swappable.
- When done, update `HANDOVER.md` Status and Next step.
