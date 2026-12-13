"""R02 - Silence an honest meter by burning its rate-limit tickets (framing DoS).

Angle (v4): the token bucket was checked at step 4, BEFORE the seal at step 6. So an
attacker who knows a victim's ID (it travels in the clear) could spend the
victim's tickets with packets that never pass the seal. No key needed.

v5 re-run: the seal (check 5) now runs before the rate limit (check 6), and the
attacker uses the victim's NEXT real numbers (the best case for them: anything
further ahead is refused even earlier as EPOCH_TOO_FAR).

We flood the victim's ID and then let the honest meter try to report. We measure:
  * how long until the victim's real readings start getting RATE_LIMIT
  * how many of the victim's genuine readings are dropped during the flood
  * what alert fires and how fast
  * whether any energy is actually lost (running totals should heal it)
"""

from __future__ import annotations

from collections import Counter

from silentshield.crypto.keys import demo_master_key, derive_device_key
from silentshield.crypto.packet import MsgClass, encode_total, seal_message

from redteam.common import alerts_since, feed, fresh, save

VICTIM = 47
FLOOD_PER_SLOT = 20            # attacker packets per 15-min slot aimed at the victim's ID
ATTACK_SLOTS = 8              # two hours of flooding


def main() -> dict:
    sim = fresh()
    sim.run_hours(2)
    t0 = sim.now
    wrong_key = derive_device_key(demo_master_key(999), VICTIM)

    verdicts: Counter = Counter()
    for _ in range(ATTACK_SLOTS):
        forged = []
        nxt = sim.fleet.meters[VICTIM].counter + 1
        for i in range(FLOOD_PER_SLOT):
            victim_counter = nxt + i
            forged.append(seal_message(wrong_key, MsgClass.READING, VICTIM, victim_counter, encode_total(1)))
        for d in feed(sim, before=forged):
            verdicts[d.verdict.value] += 1

    # count the victim's genuine readings that were rejected during the attack window
    rows = [r for r in sim.gateway.log.for_device(VICTIM) if r[0] >= t0]
    victim_rate_limited = sum(1 for _, _, _acc, reason, _ in rows if reason == "RATE_LIMIT")
    victim_accepted = sum(1 for _, _, _acc, reason, _ in rows if reason == "ACCEPTED")
    alerts = alerts_since(sim, t0)
    flood_alert = next((a for a in alerts if a["kind"] == "SEAL_GUESSING" and a["device"] == VICTIM), None)
    ward_alert = next((a for a in alerts if a["kind"] == "WARD_SEAL_GUESSING"), None)

    # does the bill heal? run a clean hour and check the latest verified total tracks the meter
    sim.run_hours(2)
    meter_total = int(sim.fleet.meters[VICTIM].total_wh)
    latest = sim.gateway.latest_total(VICTIM)
    healed = latest is not None and abs(latest[1] - meter_total) < 2000   # within one slot's worth

    return save("r02_rate_limit_silencing", {
        "attack": f"Flood {FLOOD_PER_SLOT} forged packets/slot at honest meter #{VICTIM}'s ID "
                  f"for {ATTACK_SLOTS} slots to burn its rate-limit tickets.",
        "verdicts_during_attack": dict(verdicts),
        "victim_readings_rate_limited": victim_rate_limited,
        "victim_readings_accepted_during_attack": victim_accepted,
        "detected": flood_alert is not None,
        "time_to_detect_min_after_start": flood_alert["min_after_start"] if flood_alert else None,
        "alert": flood_alert,
        "ward_alert": ward_alert,
        "stopped": ("FIXED in v5: flood rejected at the seal and the honest meter keeps reporting"
                    if victim_rate_limited == 0 and victim_accepted > 0 else
                    "flood rejected, but the honest meter IS silenced while it lasts"),
        "energy_lost": not healed,
        "bill_healed_after_flood": healed,
        "finding": "v4: the rate-limit bucket was spent before the seal check, so a spoofed flood "
                   "on a real ID dropped that meter's genuine readings (0 of 8 accepted). v5 moves the "
                   "seal before the bucket: forged packets fail the seal and never touch the victim's "
                   "tickets, so its genuine readings are accepted, and the broken seals raise a "
                   "SEAL_GUESSING alert for the meter plus WARD_SEAL_GUESSING for the ward.",
        "proposed_fix": "Done in v5 (gateway/verify.py: seal at check 5, rate limit at check 6; "
                        "ward-wide broken-seal watch). Cost: one AES-CCM check per forged packet "
                        "(microseconds), measured in attack A8.",
    })


if __name__ == "__main__":
    main()
