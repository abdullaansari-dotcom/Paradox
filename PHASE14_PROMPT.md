# Phase 14 — Judge feedback: optimization + security (prompt for a new session)

Paste everything below the line into a new Claude Code session in `C:\Users\navee\Downloads\iot`.
Run it AFTER the redesign session is done (and ideally after `REDTEAM_FIXES_PROMPT.md`, which fixes stage-breaking bugs F1/F3).

---

You are continuing SilentShield (Team PARADOX, Hacker Town Round 2, PS4 "Protecting the City's Data"). Read `HANDOVER.md` first, then `PLAN.md`, then this prompt.

## What the judges told us (12 Dec 2026, in person)
- Their two priorities: **optimization** (power, bandwidth, memory, all weighted equally) and **security** (protecting the data).
- **Cipher:** "Don't just use an existing cipher. You have 24 hours, modify it, add things." They accepted that we keep standard primitives, but want to see **our own additions and modifications**.
- **Key compromise:** "What happens if somebody steals or changes the key? How do you detect it, and how do you recover?"
- **Tariff/billing:** only an example. **Do NOT build it.**

## Rules (same as always)
- Explain each step to Samuel in plain, simple words (pictures and analogies, no jargon dumps) and get his OK **before coding each part**. He is a 3rd-sem CS student; tie concepts to GATE subjects in 1–2 lines.
- **Never invent a cryptographic primitive** (no homebrew block cipher, hash or MAC as the real protection). Our "modifications" are protocol-level designs built on vetted primitives. Say this openly; it is the honest, strong answer.
- **Ask before installing any software** (e.g. an ASCON library). Pin any new dependency in `requirements.txt`.
- **No unmeasured numbers.** Every byte, speed or RAM figure must come from a run. Battery or energy figures come from a cited radio datasheet and are labelled "estimate".
- Each change gets tests (fail before, pass after). `pytest` must stay green, and `npm --prefix ui run build` must pass.
- Test servers: API on **:8001**, UI on **:5174**. **Never hit 8000/5173** (Samuel's demo).
- **Never overwrite `bench/baseline-before-6b/summary.json`.** Before changing anything, save today's numbers to `bench/baseline-before-14/` for a before/after comparison.
- **No commits** (Samuel says "commit" himself). UI copy stays professional.
- When done, update `HANDOVER.md` (status + next step), add "Phase 14" to `PLAN.md`, and add a chapter to the guide.

## Part A — Optimization (power, bandwidth, memory)
1. **Measure first** and save to `bench/baseline-before-14/`:
   - bytes per message type and bytes per meter per day
   - gateway msgs/sec (red team saw 4,372 msg/s under load)
   - meter state size in RAM and flash
   - flash writes per day
2. **Batching:** N readings (e.g. 4) in one packet with one header and one seal. Keep the anti-replay window and the nonce uniqueness correct (the counter covers the batch). Alarms are never batched (they go out at once).
3. **Delta encoding:** send the change since the last reading in fewer bytes. Send a full total every K packets so a lost packet can't corrupt the sum. Plausibility checks must still work.
4. **Gateway speed:** profile, then fix the hot path (cheapest-first checks, avoid re-deriving keys per message, cache epoch keys).
5. **Budget card** (UI, visual in the new redesign style). For each of bytes/day, radio-on time, RAM, flash writes and battery estimate, show three columns: ours **before** 14, ours **after** 14, and a typical JSON-over-TLS meter (measure or cite the baseline).

## Part B — Cipher: "our own additions" on vetted primitives
Present these options to Samuel, recommend one set, and build only what he OKs:
1. **ASCON-128 / ASCON-AEAD** (NIST lightweight standard for IoT) as a selectable cipher next to AES-CCM, behind one interface. Measure both (speed, bytes). Needs a library, so ask first.
2. **Our protocol modifications** (some exist already; document them as our design and strengthen them):
   - The nonce is built from the header and never sent (saves 13 B per packet).
   - Seal length depends on message class (4/8/8/16 B).
   - The header is locked in as AAD.
   - The key ratchet every 96 messages (forward secrecy).
   - NEW candidate: **per-message key derivation**, a one-way hash chain step per message or per batch, if cost allows.
   - NEW candidate: **a key-confirmation tag** after re-key.
3. Optional stage demo: a **toy homemade cipher (e.g. XOR / Caesar-style) broken live in seconds**, to show why we don't roll our own primitives. It is clearly labelled a teaching demo, never used for real data.

## Part C — Key stolen or changed: detect + recover
Today: per-meter keys, ratchet, CLONE detection, the tamper wipe, and the physics witness (lab card A7: lies sent with a valid key, quarantined in 9 h). The "key revoked" claim is **NOT implemented yet** (see backlog). Build:
1. **Detection story:**
   - Key changed on the meter → seals fail → TAG_FAIL → SEAL_GUESSING alert.
   - Key copied → CLONE.
   - Key stolen and used to lie → the witness catches it and the house is quarantined.
   Make sure each path really fires; add tests.
2. **Revocation:** on quarantine or a confirmed compromise, the gateway marks the key epoch revoked. Messages under a revoked key are rejected with a clear reason.
3. **Re-key over the air:** a sealed REKEY command under a separate key-encryption key (not the reading key). The meter moves to a fresh key, followed by a key-confirmation message. Include replay and expiry protection. Fallback: a technician visit.
4. **Per-ward master keys** (today all 3 gateways share one master), so one stolen master ≠ the whole city. Simulate keeping the master in an HSM (e.g. a separate key-store object that never exports raw keys).
5. **UI: "Key stolen" card** in the new visual style. Five layers: one key = one house, can't go back in time, lies still caught, copies caught, box opened = key wiped. Then: revoke → re-key → back to normal.
6. Add a red-team attack card for it (e.g. "Stolen key"), with before/after results.

## Deliverables
- A before/after table (`docs/phase14/RESULTS.md`) built from measured numbers.
- 3 short stage lines for Samuel: one on optimization, one on the cipher, one on "what if the key is stolen".
- Updated HANDOVER, PLAN and the guide chapter.
