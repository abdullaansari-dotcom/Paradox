# Prompt for the RED-TEAM FIXES session (paste everything below the line; run it AFTER the redesign session is done)

---

You are joining **Team PARADOX** for **Hacker Town, IEEE Week 2026, Round 2** (PS4: "Protecting the City's Data"; prize ₹50,000 + an internship). The project is **SilentShield**, in `C:\Users\navee\Downloads\iot` (git repo, nothing committed yet). The user is **Samuel**.

Earlier today a **judge + red-team session** attacked our own simulation and wrote reports, report-only, changing nothing. Then a **redesign session** (Phase 13) rebuilt the UI and may already have fixed some of these findings. **Your job: close every red-team gap that is still open, prove each fix with a test and a re-run of the attack, add the new attack cards, then attack the new code (including Phase 6b) one more time.** Make no mistakes: check the real code, measure before you claim.

## 0. Read first, in this order
1. `HANDOVER.md` (Status, Next step, Fix backlog, how to work with Samuel). Its rules override your defaults.
2. `PLAN.md` **Phase 13**, especially **13.10 (judge + red-team findings F1–F6, cards A11/A12)**, and **Phase 6b**.
3. The reports: `docs/judge-redteam/SUMMARY.md`, `docs/judge/REPORT.md`, `docs/redteam/REPORT.md`, raw data in `docs/redteam/results/`, scripts in `redteam/` (how to run: `redteam/README.md`).
4. What the redesign session changed: HANDOVER Status/Next step, plus `git status` (nothing is committed, so look at file contents and modification times).

## 1. The findings, in plain words (this is the list to close)
| # | What the red team did | What went wrong | Fix (from the reports) |
|---|---|---|---|
| **F1** (judge B1) | Pressed OFF on the hospital, then "Approve as operator 2" | The second approval has 10 *simulated* minutes, about 0.3 real seconds at normal speed, so it is always "too late" (`BAD_CONFIRM`). Works only when paused. | Hold/pause the clock while a critical OFF waits for its second key, or measure that window in real seconds for the live demo. Test: OFF, a few live ticks, approve as a different operator → `DONE`. |
| **F3** (R06) | Switched off all 15 houses under one ordinary transformer (9003) | The transformer's energy went slightly below zero (its tiny meter error) → `ValueError: energy can't be negative` → the live sim crashes | Clamp to `max(0.0, …)` in `devices/fleet.py` (or `SmartMeter.add_usage`). Test: whole street OFF, run 4 slots, no crash, readings ≥ 0. |
| **F2** (R03) | Hacked control room sent OFFs slowly, just under the breaker limit (3 per 10 min per ward), for 24 h | **72 homes dark, 0 alerts.** The breaker only catches a burst, not a slow campaign | Cumulative `WARD_MOSTLY_DARK` alert when the share of a ward that is OFF stays above a threshold. Test: paced OFFs → alert fires; normal day → no alert. New card **A11 "Slow blackout"**. |
| **F4** (R01) | Forged 720 seals, 4 per meter across all 180 meters | All rejected (good), but **no alarm**: alarms are per meter only | Gateway-wide TAG_FAIL counter → `WIDE_SEAL_GUESSING` in `gateway/policy.py`. Test: one bad seal to each of 180 meters → one city-wide alert, no per-meter alerts; rainy honest day → no alert. New card **A12 "Distributed seal guessing"**. |
| **F5** (R05) | Called `/command` etc. on a local API copy with no login | Accepted: product routes have no auth; CORS `*` | Split SIMULATION vs PRODUCT routes; operator bearer token (env var) on `/command`, `/breaker/release`, `/gateway/{ward}`; tests 401 without / 200 with; the UI sends the token. **Ask Samuel first** (options: build it, or just say "demo server" on stage). |
| **F6** (judge B3) | Switched modes in the UI | Dev-only console error `createRoot() called twice` | Find the double mount and fix it, or confirm it's gone after the redesign. |
| A6 note | n/a | n/a | Add the cumulative check to the A6 card notes; add a regression test for the R06 crash. |
| Wording | Judge re-ran the bench on a busy laptop | Gateway speed fell ~10× (42,894 → 4,372 msg/s) because other servers shared the CPU | Re-measure speed with other servers closed; show it as "on one idle laptop core"; keep "estimate, handshake excluded" next to the DTLS/JSON rows and "measured over 10 city-weeks" next to "0 false alarms". |

**Accepted limits (don't "fix", explain on stage):** R02 (flooding a real meter's ID silences that meter during the flood; detected instantly as `FLOOD`; 0 energy lost thanks to running totals). R04 (small/slow theft: a steady 15% and a +2%/day ramp to 14% were not named at house level). Phase 6b was built to improve this, so **re-measure R04 after 6b** and report the honest before/after.

## 2. Order of work
**Step 0: Find out what's still open.** Re-run every red-team script against the current code (`.venv\Scripts\python -m redteam.r01_cross_id_seal_guessing` … `r06`; `r05` needs an API copy on :8001: `.venv\Scripts\python -m uvicorn silentshield.api.app:app --port 8001`). Save the outputs as "before" (don't overwrite the morning's results: write to `docs/redteam/results/before-fixes/`). Make a table: finding → already fixed by redesign? (evidence) → still open?

**Step 1: Explain to Samuel and get his OK.** One plain-words line per open item ("what breaks, how we fix it, how we prove it"). Ask the F5 question.

**Step 2: Fix, one at a time, F1 and F3 first.** For each: write the test that fails first, fix, see it pass, re-run the matching red-team script and confirm the attack is now detected/stopped, then run the full `pytest` and `npm --prefix ui run build`.

**Step 3: New attack-lab cards A11 and A12** in `silentshield/attacks/lab.py`, in the **new visual card format the redesign session built** (structured data: real bytes, which check fired, timeline points), with tests, shown in the UI's attack lab.

**Step 4: Round 2 of attacks, on the NEW code.** Write `redteam/r07_…`, `r08_…` and so on, at minimum:
- **Beat Phase 6b:** a "smart thief" who adds fake upswings so his usage swings both ways like an honest home; a thief who steals only on some days; framing an innocent house so 6b blames it.
- **Beat the new alarms:** stay just under the `WARD_MOSTLY_DARK` threshold; spread seal guesses slowly enough to dodge `WIDE_SEAL_GUESSING`.
- **New UI/API surface** the redesign added (new endpoints, Cases panel data, the Proof "re-run" endpoint: can it be spammed, can it overwrite `bench/baseline-before-6b/`?).
For each: detected? time-to-detect (sim minutes + messages), stopped?, damage, false positives, root cause, proposed fix. Explain gaps to Samuel; fix only after his OK.

**Step 5: Write it up.** `docs/redteam/AFTER.md`: a before/after table per finding (R01–R06 + new ones), what we fixed, what we chose not to fix and why, and the **3 best "we attacked ourselves" lines for the stage**. Then a plain-words summary for Samuel. Update the guide (`docs/guide/guide.html` + re-render the PDF; command in HANDOVER) for any changed behaviour or new card, and update HANDOVER Status and Next step.

## 3. Rules (non-negotiable)
- Samuel: 3rd-sem CS, preparing for GATE CS. Call him "bro" / "boss" / "G", casual tone. Content precise and **very simple**, as if he knows nothing; analogies welcome; no jargon without a plain explanation. Name the CS concept and the GATE subject for each fix in 1–2 lines.
- **No building until he understands and says OK.** He often reads on his phone: send files and screenshots with **SendUserFile**, and write a full closing message.
- **Scope: only our own code and our own local servers.** Never touch any external system. Never hit Samuel's demo servers on **8000/5173** with attacks; use :8001 for API attacks.
- **No unmeasured numbers** anywhere. Every "fixed" claim needs a test plus a re-run of the attack.
- Don't break what works: `pytest` and `npm --prefix ui run build` green after every change.
- Product copy in the UI stays professional; the SIMULATION strip stays clearly separate.
- **Never commit** (Samuel commits later). Ask before installing anything.
