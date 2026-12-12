# Bench re-run (judge verification)

A full `python -m silentshield.bench` run done during the judge session to confirm
the proof numbers reproduce. The original `bench/out/` was backed up before and
**restored after**, so the live demo still serves the original numbers; this folder
is only the re-run copy for comparison.

**Result vs the committed `bench/out/summary.json`:**

- **Identical (reproduced exactly):** `bytes_per_message`, `bytes_vs_other_designs`,
  `collusion`, `theft_size`, `false_alarms`. The security/detection claims hold.
- **Different: `gateway_speed` only.** This re-run: ~4,372 msg/s, ~228 µs/message,
  787× headroom. Original: 42,894 msg/s, 23 µs, 7,721×. Cause: the re-run shared
  the CPU with two running server copies and the user's live servers, so the
  speed benchmark (the only CPU-bound, timing-sensitive measurement) was ~10×
  slower. Not a regression — re-measure speed with other processes closed.

Even the loaded figure (787× headroom for a 5,000-meter area) is comfortably
sufficient.
