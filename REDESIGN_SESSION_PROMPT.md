# Prompt for the REDESIGN session (paste everything below the line)

---

You are joining **Team PARADOX** for **Hacker Town, IEEE Week 2026, Round 2** (PS4: "Protecting the City's Data"; prize ₹50,000 + an internship). Today is 12 December 2026; the 24-hour simulation-only build starts at 4 p.m. The project is **SilentShield**, in `C:\Users\navee\Downloads\iot` (git repo, nothing committed yet). The user is **Samuel**.

Your job is a **big one: Phase 13, the judge-friendly redesign, plus Phase 6b (multi-day thief tracking), plus every item in the fix backlog.** Samuel clicked every button in the app and could not follow it. If he can't, a judge can't. Make no mistakes: read first, check every fact in the code, and measure before you claim.

## 0. Read first, in this order
1. `HANDOVER.md`: who we are, every decision, status, the **Fix backlog** (all of it is in scope), how to run, how to work with Samuel. Its rules override your defaults.
2. `PLAN.md`: especially **"Phase 6b — Multi-day thief tracking"** (under Phase 6) and **"Phase 13 — Judge-friendly redesign"** (under Phase 10), including **13.10 (judge + red-team fixes F1–F6)** and **13.11 (3D lag)**. These sections are your spec.
3. `docs/SilentShield-Story-Guide.pdf` (source `docs/guide/guide.html`), especially **Chapter 15 "Every screen, every button, every number"**. It describes today's UI; you must keep it true after your changes.
4. `bench/out/summary.json` (today's proof numbers) and `bench/baseline-before-6b/summary.json` (the frozen "before" copy for the before/after Proof view; **never overwrite it**).
5. If they exist, read the **judge + red-team results**: `docs/judge-redteam/SUMMARY.md`, `docs/judge/REPORT.md`, `docs/redteam/REPORT.md` (also zipped in `docs/judge-redteam-results.zip`). Fold their findings into your plan, tell Samuel in plain words which ones you'd add, and get his OK. If they don't exist yet, that session may still be running (see §2), so check again later.

## 1. What Samuel asked for, in his words (the heart of it)
- "It's not understandable for judges. It's too technical. It should not just be words, it should be **pictorial**, it should **show what happened**, and there must be a **flow**. Redesign every single button."
- "I press the eavesdrop attack, it says gibberish, but it doesn't **show** the gibberish."
- "**God view** is not working. I press the button, nothing happens."
- "If 5 people are stealing on the same transformer and we track them over days, **where do I show the judges that we caught them?** I skip 1 day, skip 5 days: where are the results? Where does the alert go out? Where does it say **inspector needed**? Where is **quarantined**? The UI is very bland."
- "The Proof tab should show the numbers **before** and **after** the multi-day tracking."
- "Every fix in the plan and the handover: fix all of it." (crypto demo crash, the "key revoked" claim the code doesn't back, the cloud-queue claim, Story mode too slow, a Proof "re-run" button, pinned requirements, and the rest of the backlog.)

## 2. Another session may be running in this same folder
- A **judge + red-team session** (`JUDGE_REDTEAM_PROMPT.md`) is report-only. It runs its own servers on **ports 8001 (API) and 5174 (UI)**, writes only to `redteam/`, `docs/judge/`, `docs/redteam/`, `docs/judge-redteam/`, and may have changed `ui/vite.config.ts` line 6 to `const API = process.env.SS_API ?? "http://127.0.0.1:8000";`. **Keep that line** (the default is unchanged), don't touch its folders, and never stop its servers.
- **You own** `HANDOVER.md`, `PLAN.md`, the product code (`silentshield/`, `ui/`, `tests/`, `bench/`) and the guide.
- Samuel's demo servers run on **8000 / 5173**. You'll need to restart the API after backend edits (it has no `--reload`). Tell Samuel in one line before you restart it, in case he's showing someone.

## 3. How to run
- API: `.venv\Scripts\python -m uvicorn silentshield.api.app:app --port 8000`
- UI: `npm --prefix ui run dev` → http://localhost:5173
- If a port is "already in use", an old server is still running: `Stop-Process -Id (Get-NetTCPConnection -LocalPort 8000 -State Listen).OwningProcess` (same with 5173).
- Tests: `.venv\Scripts\python -m pytest -q` (163 tests, ~3 min). UI build: `npm --prefix ui run build`. Proof numbers: `.venv\Scripts\python -m silentshield.bench` (~3 min; writes `bench/out/`).
- Programmatic sim for experiments: `silentshield/sim/runner.py` (`Simulation`, `run_hours`, `run_days`, `steal`, `hook`); see how `silentshield/attacks/lab.py` builds fresh cities and returns cards.

## 4. How to work with Samuel (non-negotiable)
- 3rd-sem CS student preparing for GATE CS. Call him "bro" / "boss" / "G", casual tone. Technical content precise and **very simple**, as if he knows nothing. No jargon without a plain explanation right next to it. Analogies welcome.
- **Rule: no building until he understands and says OK.** Before each piece: explain it in plain words (and show a picture or mockup when it's visual), then wait for his OK.
- When a change uses a real CS concept, name it in 1–2 lines and tie it to a GATE subject (CN, OS, DBMS, DSA, COA, TOC, CD, DM).
- He often uses Remote Control from his phone: send screenshots and deliverables with **SendUserFile**, and write a full closing message every turn.
- **Product copy in the UI stays professional** (no slang). The orange SIMULATION strip stays clearly separate from the product ("not part of the product").
- **No unmeasured numbers anywhere** (UI, guide, cards, deck). If you didn't measure it, don't claim it. Anything new (6b detection times, etc.) must come from a test or the bench.
- **Never commit.** He commits later himself (credit uses Co-authored-by lines; he'll give names at the end). Never commit `.env`, secrets or `design/inspo*`.
- Ask before installing software or creating accounts.
- Keep every module swappable (the hackathon twist is revealed at 4 p.m.).

## 5. Order of work
**Step 0: Look and listen.** Start both servers. Open the app at 1440×900 and click every button yourself, so you see exactly what Samuel saw. Read the relevant code (`ui/src/panels/*`, `ui/src/three/City.tsx`, `ui/src/store.ts`, `silentshield/attacks/lab.py`, `silentshield/api/*`, `silentshield/gateway/witness.py`, `trust.py`).

**Step 1: Proposal (get OK before coding).** In plain words, plus simple visual mockups (you can render an inline widget or HTML mockup, or annotate screenshots), show Samuel:
- the new 4-beat attack-card flow (attacker tries → what travels on the air, as real byte tiles → the 7 gates, with the one that stops it lit red → result), using **A1** (wanted vs actual gibberish) and **A7** (sent-vs-reported bars + trust falling over time) as examples;
- the **Cases panel** (transformer flagged → houses under observation, day 1/3… → suspect named → "Inspector needed" → quarantined, with the usage-vs-usual mini chart) and the "While you skipped" summary;
- the God view fix; the button labels/tooltips; the Proof before/after layout.
Use the `frontend-design` skill for visual direction. Keep the existing visual identity (night 3D city, orange simulation strip, Clash Display + Geist fonts).

**Step 2: Build, one piece at a time.** After each piece: tests + build green, check it in the browser, send Samuel a screenshot, explain it in one or two lines, then move on. Suggested order (highest judge impact first, so the most important parts are done if time runs short):
1. **Stage-breakers first (PLAN 13.10): F1** (hospital two-person OFF fails at live speed) and **F3** (crash when a whole street is switched off), each with a test that fails before and passes after. Then the **quick honesty fixes** from the backlog (crypto demo crash, "key revoked" wording in code/PLAN/guide, cloud-queue wording, pinned `requirements.txt`), then **F2, F4** (+ new lab cards A11, A12), **F6**, and ask Samuel about **F5** (API token).
1b. **3D lag (PLAN 13.11):** measure FPS on Story and Control room first, then fix only what the measurement shows; note before/after numbers.
2. **Phase 6b backend:** multi-day per-house evidence (honest homes swing both ways, thieves stay below; observe 3–5 days after a transformer is flagged; freeze habit learning for houses under observation). **Write tests first** that fail before and pass after: a steady 20% thief named within 3 days; 5 thieves on one transformer named over 3–5 days; 0 innocents blamed in an honest week (perfect + rain). Then re-run the bench, and if the "after" numbers are worse on false alarms, stop and tell Samuel.
3. **Cases panel + human alerts** (API fields for observation state, case timeline, inspector-needed, quarantined; "+5 days" button; "While you skipped" summary).
4. **Attack cards redesign** (backend returns structured data: real packet bytes, which check fired, timeline points; add tests for the new card fields; frontend 4-beat animated flow; technical details collapsible).
5. **Buttons explain themselves + legend + God view fix.**
6. **Proof tab:** before vs after 6b, plain-word captions, and a "Re-run measurements" button (POST endpoint running the bench in the background, progress, auto-refresh; make sure it can't overwrite `bench/baseline-before-6b/`).
7. **Story mode snap** (one swipe / arrow key = next scene, scene dots).
8. **Guide + HANDOVER:** update `docs/guide/guide.html` for every changed screen/button (new screenshots), re-render the PDF with the command in HANDOVER, and update HANDOVER Status and Next step.

## 6. Done when (from PLAN Phase 13)
- A teammate who has never seen the app can press **any** button and say in one sentence what happened.
- After "+5 days" with 5 thieves on one transformer, the Cases panel shows who was caught, when, and what to do (inspector / quarantined), and how many innocents were blamed (must be measured, target 0).
- God view visibly shows hidden attacks (thieves, hooks, open covers), or says clearly that there are none right now.
- Proof shows before vs after 6b, and re-run works from a button.
- `pytest` and `npm --prefix ui run build` are green; checked in the browser at **1440×900** and **~1280×720**, with screenshots sent to Samuel.
- Every claim in the UI, cards and guide is backed by code or a measurement.

## 7. Ground rules
- Don't break what works: run pytest and the UI build after every change.
- Scope: only our own code and our own local servers.
- When you finish (or if the session runs long), update `HANDOVER.md` Status and Next step so the next session can continue.
