# SilentShield — one-page summary for the team (plain words)

Bro, I wore two hats: a **strict judge**, and then a **hacker attacking our own project**. Short version: **this is a winning-level project.** The big idea works, the numbers are real, and we're honest about limits — judges love all three. But there are a few things that can make the *live demo* break on stage, and we should fix those first. I did **not** change any code — this is just the findings so you four can decide as architects.

Everything below is something I actually ran and measured. Nothing is guessed.

---

## What's great (keep leaning on these)

- **The witness catches a cheater with a valid key.** A meter can have the right secret and still lie about its usage. Our transformer compares "energy sent" vs "energy reported" and the gap points at the thief. Crypto can't do this — physics can. This is our winning idea. *(CS concept: a second, independent source of truth. Think DBMS — like a CHECK constraint the data must also satisfy, not just "is the password right".)*
- **Every number is measured.** 16 bytes per reading vs 214 for plain JSON, 42,894 checks/second, 0 false alarms over 10 city-weeks. The Proof tab shows the same numbers our benchmark produced — I checked, they match.
- **We're honest about what we can't do.** That maturity beats teams who claim "we stop everything."

## What can break on stage — fix these first

1. **Hospital two-person switch-off doesn't work live (fix first).** The rule says the second officer must approve within **10 minutes**. But the live sim runs fast — 10 sim-minutes is about **a third of a real second** — so by the time you click "approve" as the second officer, it's already "too late" and you get refused. The rule itself is correct (it works when the sim is paused). *Fix: measure that 10-minute window in real seconds during the demo, or auto-pause while waiting for the second key.* ~30 min. **This is the scariest one because a judge will try it.** *(GATE tie-in, OS: this is a classic clock/timing mismatch — logical time vs wall-clock time.)*
2. **A crash if you switch off a whole street.** If every house under one transformer is turned off, our energy math goes slightly negative and the program throws an error and stops. *Fix: one line — never let energy go below 0.* ~10 min. A crash on stage is the worst thing that can happen, so this is worth the 10 minutes. *(GATE tie-in, COA/DM: floating-point rounding — tiny errors in decimal numbers add up.)*
3. **Slow blackout sneaks past our breaker.** Our "mass disconnect" protection stops a *sudden* flood of OFF commands, but if an attacker goes **slow** (just a few per 10 minutes), they can darken dozens of homes and **no alarm fires**. I darkened 72 homes with zero alerts. *Fix: add an alarm for "this whole ward is now mostly dark," not just "too many OFFs at once."* ~45 min. This is actually a **great story to tell on stage**: "we attacked ourselves and found this."

## Smaller things (nice to fix, not scary)

4. **No alarm for "someone is guessing our seal from many meters at once."** We alarm per-meter, not city-wide. Real risk is basically zero (guessing our 4-byte seal correctly would take ~100 million years), but we should add the city-wide alarm anyway — it's cheap and it looks good. ~30 min.
5. **The control buttons (ON/OFF) have no password.** Fine for a demo, but say so out loud: "this is a simulation server; the real one would need an operator login." Optional fix: add a simple token. ~45 min.
6. **One harmless red error in the browser console** (only developers see it) — silence it before stage if there's time.

## Numbers I measured (so you can trust them)

- 163/163 tests pass (~51 seconds). The app's Story, Control Room and Proof screens all work; all 5 story scenes reach the "Enter" button; all 10 attack cards say "stopped"; a normal rainy day raises no false alarms.
- Attacks I ran against us: seal-guessing (**blocked, all 720 failed**), silencing a meter by flooding its ID (**detected instantly, no energy lost**), slow blackout (**72 homes dark, 0 alerts — the gap**), small/slow theft (**not named at house level, but transformer flagged; this is a known physics limit**), API poking (**junk input safely rejected, but control buttons need no password**), whole-street-off (**crash**).
- No innocent meter was ever wrongly blamed in any test. That's important — it means we don't punish honest people.

## What to decide (as architects)

- Do fixes **#1 and #2** before anything else — they stop the demo from visibly breaking. (~40 min total.)
- Decide if **#3** (slow-blackout alarm) is worth ~45 min — I think yes, it's also a great stage story.
- Decide whether to add the API password (#5) now or just *say* it's a demo server.
- We're **not** fixing the small-theft limit (#R04) — it's physics, and we handle it honestly (flag the transformer, send an inspector).

Full detail: `docs/judge/REPORT.md` (judge scores + fixes) and `docs/redteam/REPORT.md` (attack table + evidence). Raw measurements in `docs/redteam/results/`.
