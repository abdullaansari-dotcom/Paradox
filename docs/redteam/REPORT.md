# SilentShield v2 — Red-Team Report

**Role:** the smartest plausible attacker against our OWN simulated SilentShield.
**Scope:** only our code and our own local servers on this laptop (in-process `Simulation`, and a private API copy on 127.0.0.1:8001). No external system, real meter or third party was touched. The team's live demo (:8000/:5173) was never hit.
**Date:** 12 December 2026. **Reproduce:** `.venv\Scripts\python -m redteam.rNN_*` (raw JSON in `docs/redteam/results/`).

> **Report-only.** Every gap has a *proposed* fix (what, where, effort, failing-then-passing test). Nothing in the product was changed.

Each attack builds a fresh city, warms it up, launches at a known slot, and measures **detected? / time-to-detect / stopped? / damage / false positives / root cause / fix**.

---

## 1. Attack results

| # | Attack angle | What I did | Detected? | Time-to-detect | Stopped? | Damage before stop | False positives | Root cause | Proposed fix |
|---|---|---|---|---|---|---|---|---|---|
| **R01** | Gateway-wide seal guessing | 720 forged READING seals, 4 per meter across all 180 IDs, in-window counters so each reaches the seal check | **No alert** | never (no city-wide detector) | **Yes** (all 720 `TAG_FAIL`, 0 accepted) | none — 4-byte seal = 1 in 4.3 billion/guess; ~2e-6 forgeries/day | 0 | Detection is **per-meter only**; no city-wide TAG_FAIL counter | F4: add `WIDE_SEAL_GUESSING` to `policy.py` |
| **R02** | Rate-limit silencing (framing DoS) | Flood 20 forged packets/slot at honest meter #47's ID for 8 slots to burn its tickets (no key needed) | **Yes — `FLOOD`** | **0 min** (first slot) | Partly | #47's genuine readings dropped during the flood (139 `RATE_LIMIT`, 0 accepted); **0 energy lost** — bill healed after | 0 | Token bucket is spent at check 4, before the seal at check 6 (known, documented limit) | F6 (optional): sampled seal fast-lane; likely accept as-is |
| **R03** | Slow-drip mass disconnect | Hacked control room pacing OFFs at each ward's 10-min limit; 24 h | **No alert** | never | **No** | 72 homes dark, breaker never tripped, **0 alerts** (capped at 6/transformer to dodge R06; gap is depth-independent) | 0 (criticals safe via two-person) | Breaker catches a **burst**, not a **cumulative** campaign; no "ward is mostly dark" check | **F2: cumulative `WARD_MOSTLY_DARK` alert** |
| **R04a** | Theft below the noise band | Steady 15% under-report for 24 h | Partly | transformer flagged in a few h | Named? **No** | house #17 never named; transformer flagged `UNMETERED` (3 h) | 0 | Theft below measurement noise is a physics limit (documented) | None (honest limit) + transformer flag + inspection |
| **R04b** | Slow-ramp theft | +2%/day for 7 days (reaches 14%) | **No** | — | Named? **No** | #17 never named, transformer not even flagged (stayed under noise) | 0 | 14% stays under the noise floor; `MAX_NORMAL_LOSS=6.5%` still caps bigger ramps | None (honest limit); optional long-horizon drift test |
| **R05** | Demo API surface | Unauth `/command`, oversized `n`, malformed JSON, out-of-range body, path traversal (local :8001 only) | n/a | — | Mixed | Unauth command **accepted** (no token); CORS `*` | 0 | Product endpoints have no auth (demo); CORS wide open | **F5: operator token on product routes; split sim vs product** |
| **R06** | Negative-energy crash | Switch off every house under an ordinary transformer, run the sim | n/a | — | **Crash** | `ValueError: energy can't be negative` kills the tick/worker (transformer 9003, after 15/15 off) | 0 | Transformer meter's ±0.3% noise exceeds the tiny remaining true energy; subtraction goes negative | **F3: clamp to `max(0.0, …)` (one line)** |

**Robustness that held up (R05):** oversized `n` is clamped server-side to 672; malformed JSON → `422`; out-of-range fraction → `422`; path traversal (encoded and plain `../`) → `404`. StaticFiles never served a file outside `bench/out/`.

---

## 2. The 3 best findings to say on stage ("we attacked ourselves")

1. **"We tried to black out the city slowly — and our own breaker didn't notice."** (R03) The circuit breaker stops a *burst* of OFFs, but a patient attacker pacing just under the limit darkened 72 homes with zero alerts. The fix is a cumulative "this ward is mostly dark" alert. This shows we think like an attacker, not just a defender — *authenticated isn't safe, and neither is rate-limited*.
2. **"We found a crash before a judge could."** (R06) Switching off a whole transformer's worth of houses made our energy model go negative and crash. One-line clamp fixes it. Finding and fixing your own crash is exactly the maturity judges reward.
3. **"Guessing our seal, spread thin, raises no city-wide alarm — but the math makes it pointless."** (R01) We have no distributed-guess detector, and we say so; but a 4-byte seal is 1-in-4.3-billion per try, so an attacker needs ~10^8 years of guessing. We'll add the detector anyway (defence in depth) — honesty + a real improvement.

---

## 3. What we'd choose NOT to fix, and why (honest limits for the deck)

- **R02 (rate-limit silencing):** we accept it. A flood on a real meter's ID does silence that meter *during the flood*, but it's detected instantly (`FLOOD` names the meter) and **no energy is lost** — running totals mean the next accepted reading carries the full odometer value. A "sampled seal fast-lane" would cost crypto on junk for little gain. We state it as a known limit, not a hole.
- **R04 (small / slow theft):** this is physics, not a code bug. Theft below the measurement noise floor (~15–20%) can't be named at the house level in a day; `MAX_NORMAL_LOSS=6.5%` stops a slow ramp from teaching the model that theft is normal, and the **transformer-level `UNMETERED` flag plus field inspection** is the real-world answer. No innocent meter was ever wrongly blamed in any run (0 false positives across every attack above).

---

## 4. Proposed new attack-lab cards (for the UI, once fixed)

When the team implements the fixes, add these so the UI shows the new defences:
- **A11 "Slow blackout"** → after F2, shows `WARD_MOSTLY_DARK` firing on a paced campaign.
- **A12 "Distributed seal guessing"** → after F4, shows `WIDE_SEAL_GUESSING` on spread forgeries.
- Extend **A6** notes to mention the cumulative check, and add a regression test for R06 (whole-transformer-off → no crash).

---

## 5. Measured evidence index

| File | Headline measurement |
|---|---|
| `results/r01_cross_id_seal_guessing.json` | 720 forgeries reach seal, all `TAG_FAIL`, 0 alerts |
| `results/r02_rate_limit_silencing.json` | `FLOOD` at +0 min, bill healed = true |
| `results/r03_slow_drip_disconnect.json` | 72 homes dark, breaker tripped = false, 0 mass-disconnect alerts |
| `results/r04_stealth_theft.json` | 15% not named (transformer flagged); 14% ramp not flagged; 0 innocents |
| `results/r05_api_surface.json` | unauth `/command` = 200; traversal = 404; malformed = 422 |
| `results/r06_negative_energy_crash.json` | reproducible crash on transformer 9003, 15/15 off |

All scripts are deterministic (seeded) and in-process except R05 (hits the local :8001 copy only; it refuses to run against :8000).
