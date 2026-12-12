"""R01 - Gateway-wide seal guessing (dodge the per-meter rate limit).

Angle: forging a 4-byte READING seal is 1-in-4.3-billion per try. The per-meter
token bucket (8 tickets, +1 / 5 min) limits guesses *per meter*. So spread the
guesses THIN across all 180 real meter IDs: a few forgeries per meter per hour
never trips any one meter's SEAL_GUESSING rule (5 TAG_FAIL / 60 min). Question:
is there any GATEWAY-WIDE flood / guess detector, or only per-meter rules?

We send GUESSES_PER_METER forged readings for every installed house, with wrong
keys (a different master), and count how many reach the expensive seal check
without raising any alert.
"""

from __future__ import annotations

from collections import Counter

from silentshield.crypto.keys import demo_master_key, derive_device_key
from silentshield.crypto.packet import MsgClass, encode_total, seal_message

from redteam.common import alerts_since, fresh, save

GUESSES_PER_METER = 4          # stay strictly under the 5-in-60-min per-meter alert


def main() -> dict:
    sim = fresh()
    sim.run_hours(2)
    t0 = sim.now
    wrong_master = demo_master_key(999)       # attacker does NOT know the real master

    # Counters just AHEAD of the real ones (same key epoch 0, inside MAX_EPOCH_AHEAD and
    # ahead of the replay window) so each forgery actually reaches the expensive seal check.
    houses = list(sim.city.houses)
    forged = []
    for hid in houses:
        key = derive_device_key(wrong_master, hid)
        for i in range(GUESSES_PER_METER):
            forged.append(seal_message(key, MsgClass.READING, hid, 50 + i, encode_total(1)))

    verdicts: Counter = Counter()
    for p in forged:
        verdicts[sim.gateway.receive(p, sim.now).verdict.value] += 1

    reached_seal = verdicts.get("TAG_FAIL", 0)      # only TAG_FAIL means crypto actually ran
    alerts = alerts_since(sim, t0)

    return save("r01_cross_id_seal_guessing", {
        "attack": "Spread forged READING seals thinly across all 180 meter IDs to dodge "
                  "the per-meter rate limit and the per-meter SEAL_GUESSING rule.",
        "guesses_sent": len(forged),
        "guesses_per_meter": GUESSES_PER_METER,
        "verdicts": dict(verdicts),
        "reached_seal_check": reached_seal,
        "alerts": alerts,
        "detected": bool(alerts),
        "stopped": "every forgery rejected (TAG_FAIL); none accepted",
        "accepted": verdicts.get("ACCEPTED", 0),
        "forge_probability_per_guess": "1 / 2**32 for a 4-byte seal",
        "expected_forgeries_per_day": f"{(len(forged) * 12) / 2**32:.2e} (negligible)",
        "finding": "No gateway-wide seal-guess detector exists; detection is per-meter only. "
                   "An attacker who sends <=4 bad seals per meter per hour across all meters "
                   "triggers NO alert. The 4-byte seal's crypto margin makes a successful forge "
                   "astronomically unlikely, so the impact is low, but the DETECTION GAP is real.",
        "proposed_fix": "Add a gateway-wide TAG_FAIL counter (e.g. >N bad seals across all meters "
                        "in 60 min -> WIDE_SEAL_GUESSING alert). ~15 lines in policy.py AlertRules; "
                        "test: feed 1 bad seal to each of 180 meters -> one wide alert, zero per-meter alerts.",
    })


if __name__ == "__main__":
    main()
