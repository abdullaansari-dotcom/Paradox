# Prompt for the JUDGE + RED-TEAM session (paste everything below the line)

---

You are joining **Team PARADOX** for **Hacker Town, IEEE Week 2026, Round 2** (PS4: "Protecting the City's Data"). Today is 12 December 2026. The project is **SilentShield**, in `C:\Users\navee\Downloads\iot` (git repo, nothing committed yet).

## 0. Read first
1. `NEXT_SESSION_PROMPT.md` in the project folder. **Do sections 4 (THE JUDGE) and 5 (THE HACKER) from it**, and follow its sections 0–3 and 6 for context, how to run, and how to talk to the user. The rules below **override** that file wherever they differ.
2. `HANDOVER.md`, `PLAN.md`, `docs/SilentShield-Story-Guide.pdf`, `bench/out/summary.json`.

## 1. What is different from NEXT_SESSION_PROMPT.md (important)
**A. Report only. Do NOT fix anything.** The team wants the data first, then they will decide the fixes as architects. So:
- Do not change any existing file in `silentshield/`, `ui/src/`, `tests/`, `docs/guide/`, `bench/`, `HANDOVER.md` or `PLAN.md`.
- For every weakness or gap, write the **proposed fix** (what, where, rough effort, test that would prove it) in the report, but do not implement it.
- You may create NEW files only in: `redteam/` (attack scripts), `docs/judge/`, `docs/redteam/`.
- Exception: the one-line `ui/vite.config.ts` change in B is allowed.

**B. Another session is running in this same folder, and the user's demo servers must stay up.**
- The user's own servers run on **port 8000 (API)** and **5173 (UI)**. **Never stop, restart, reset or attack them.** Don't call `/sim/reset`, `/attack/*` or any POST on port 8000.
- Run your own copy on other ports: API on **8001**, UI on **5174**. To point the UI at 8001, change `ui/vite.config.ts` line 6 to `const API = process.env.SS_API ?? "http://127.0.0.1:8000";` (default unchanged), then start it with `$env:SS_API="http://127.0.0.1:8001"; npm --prefix ui run dev -- --port 5174 --bypass-lock`.
- Stop your own servers (8001/5174) when you finish.
- The logbook is in-memory SQLite, so tests and red-team scripts never clash with the running API. Running pytest is fine.
- **Do not overwrite `bench/out/`.** If you re-run `silentshield.bench` to check the numbers, back up `bench/out` first, copy the new output to `docs/judge/bench-rerun/`, then restore the original. Report any differences.
- Do not edit `HANDOVER.md`. The other session owns it. Put your status notes in the reports.

**C. Already known (don't re-report as new; confirm and measure only):**
- Story mode feels slow ("one swipe should go to the next scene").
- The Proof tab can't re-run measurements from a button (bench only from the terminal).

**D. The user is away and reads results later on his phone.** Don't block on questions. Make sensible choices, note them in the report, and keep going. Only stop if something would break the rules above.

## 2. Deliverables
1. `docs/judge/REPORT.md` + screenshots in `docs/judge/` (everything section 4 of NEXT_SESSION_PROMPT.md asks for: 8 scores with paragraphs, top 5 strengths, top 10 weaknesses ranked, bugs, wrong/overstated claims in the UI and guide, unanswerable judge questions, verdict, 5 highest-leverage fixes).
2. `docs/redteam/REPORT.md` + `redteam/r01_*.py …` scripts (everything section 5 asks for: one table row per attack with detected Y/N, time-to-detect in sim minutes and messages, stopped Y/N, damage, false positives, root cause, **proposed** fix; the 3 best findings to say on stage; what we'd choose not to fix and why).
3. `docs/judge-redteam/SUMMARY.md`: **one page in very easy words for Samuel and three teammates (3rd-sem CS students)**. Top findings, what they mean, what we could do, and what to decide. No jargon without a plain explanation next to it. Every number must come from something you measured; say how.
4. **A zip with everything:** `docs/judge-redteam-results.zip` containing `docs/judge/`, `docs/redteam/`, `docs/judge-redteam/` and `redteam/`. Then send the zip and `SUMMARY.md` to the user with SendUserFile (he may be on his phone), and write a full closing message.

## 3. Ground rules
- Scope: only our own code and our own local servers on this laptop. Never touch any external system.
- No unmeasured numbers. If you didn't measure it, don't claim it.
- Don't install software or create accounts without asking.
- Never commit. The user commits later.
- Tone with the user: casual ("bro", "boss"), technical content precise and very simple. Name the CS concept and tie it to a GATE subject where it fits.
