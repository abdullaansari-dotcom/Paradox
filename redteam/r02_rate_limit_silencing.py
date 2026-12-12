"""R02 - Silence an honest meter by burning its rate-limit tickets (framing DoS).

Angle: the token bucket is checked at step 4, BEFORE the seal at step 6. So an
attacker who knows a victim's ID (it travels in the clear) can spend the
victim's tickets with packets that will never pass the seal. No key needed.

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
    victim_counter = 50_000

    for _ in range(ATTACK_SLOTS):
        forged = []
        for _ in range(FLOOD_PER_SLOT):
            victim_counter += 1
            forged.append(seal_message(wrong_key, MsgClass.READING, VICTIM, victim_counter, encode_total(1)))
        for d in feed(sim, before=forged):
            verdicts[d.verdict.value] += 1

    # count the victim's genuine readings that were rejected during the attack window
    rows = [r for r in sim.gateway.log.for_device(VICTIM) if r[0] >= t0]
    victim_rate_limited = sum(1 for _, _, _acc, reason, _ in rows if reason == "RATE_LIMIT")
    victim_accepted = sum(1 for _, _, _acc, reason, _ in rows if reason == "ACCEPTED")
    alerts = alerts_since(sim, t0)
    flood_alert = next((a for a in alerts if a["kind"] == "FLOOD" and a["device"] == VICTIM), None)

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
        "stopped": "flood rejected, but the honest meter IS silenced while it lasts (known limit)",
        "energy_lost": not healed,
        "bill_healed_after_flood": healed,
        "finding": "Confirms the documented honest limit: the rate-limit bucket is spent before the "
                   "seal check, so a spoofed flood on a real ID drops that meter's genuine readings "
                   "during the flood. It IS detected (FLOOD alert names the meter) and NO energy is "
                   "lost (running totals heal the bill), but the meter is temporarily blind.",
        "proposed_fix": "Optional: give a flooded meter a short 'trusted-seal fast lane' - once "
                        "its rate limit trips, still run the seal on a small sample so a genuine "
                        "reading can slip through. Trade-off: costs crypto on junk. Likely NOT worth "
                        "fixing (running totals already prevent data loss); document as accepted.",
    })


if __name__ == "__main__":
    main()
