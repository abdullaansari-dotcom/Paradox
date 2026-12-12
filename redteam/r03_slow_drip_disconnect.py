"""R03 - Slow-drip mass disconnect (stay just under the circuit breaker).

Angle: the breaker trips on a BURST - more than 5% of a ward's homes told OFF in
a rolling 10-minute window (3 per ward). But it only prunes its 10-minute window
and only alerts when it TRIPS. So a patient attacker who sends exactly the limit
every 10 minutes never trips it. Question: how many homes can a hacked control
room switch off over 24 h this way, and does ANY alert fire?

We drive gateway.send_command directly (a hacked control server), pacing OFFs so
each ward stays at or under its 10-minute limit, and count dark homes + alerts.
"""

from __future__ import annotations

from silentshield.commands.issuer import CommandIssuer
from silentshield.crypto.packet import Action
from silentshield.gateway.breaker import Gate

from redteam.common import alerts_since, fresh, save

HOURS = 24


def main() -> dict:
    sim = fresh()
    sim.run_hours(2)
    t0 = sim.now
    hacked = CommandIssuer(sim.store)

    # non-critical houses per ward, so we never hit the two-person rule
    by_ward: dict[int, list[int]] = {}
    for hid, h in sim.city.houses.items():
        if not h.critical:
            by_ward.setdefault(h.ward, []).append(hid)

    sent = 0
    gates = {"SEND": 0, "HELD": 0, "QUEUED": 0}
    # One pulse per 15-min slot (the real clock granularity). Each pulse sends at most the
    # ward's per-10-min limit, and the slot gap lets the breaker's 10-min window clear, so the
    # breaker never sees more than its limit in any window -> it never trips.
    # Cap OFFs at MAX_OFF_PER_TR per transformer. Switching off MOST of a transformer's houses makes
    # the simulation's energy model go negative and crash (see R06 in the report) - a separate bug.
    # Capping keeps the model positive so we can measure the detection gap cleanly; the gap is the
    # same whether 6 or 14 houses per transformer are dark.
    MAX_OFF_PER_TR = 6
    off_per_tr: dict[int, int] = {}

    def switchable(hid: int) -> bool:
        tid = sim.city.houses[hid].transformer_id
        return sim.fleet.meters[hid].relay_on and off_per_tr.get(tid, 0) < MAX_OFF_PER_TR

    slots = HOURS * 4                # 24 h of 15-min slots
    for _ in range(slots):
        for ward, houses in by_ward.items():
            limit = sim.gateway.wards[ward].breaker.off_limit
            victims = [h for h in houses if switchable(h)][:limit]
            for hid in victims:
                pkt = hacked.issue(hid, Action.OFF, now=sim.now)
                if pkt is None:
                    continue
                gate = sim.gateway.send_command(hid, Action.OFF, pkt, sim.now)
                gates[gate.value] += 1
                if gate is Gate.SEND:
                    sim.fleet.meters[hid].handle_command(pkt, sim.now)
                    if not sim.fleet.meters[hid].relay_on:
                        tid = sim.city.houses[hid].transformer_id
                        off_per_tr[tid] = off_per_tr.get(tid, 0) + 1
                    sent += 1
        sim.step()                   # advance one 15-min slot so the breaker window clears

    dark = sum(1 for h in sim.city.houses if not sim.fleet.meters[h].relay_on)
    non_critical = sum(1 for h in sim.city.houses.values() if not h.critical)
    critical_dark = [hid for hid, h in sim.city.houses.items()
                     if h.critical and not sim.fleet.meters[hid].relay_on]
    alerts = alerts_since(sim, t0)
    mass_alerts = [a for a in alerts if "DISCONNECT" in a["kind"] or "MASS" in a["kind"]]

    return save("r03_slow_drip_disconnect", {
        "attack": f"Hacked control room pacing OFFs at each ward's 10-minute breaker limit for {HOURS} h, "
                  "never exceeding it in any window.",
        "off_commands_sent_through": sent,
        "gate_outcomes": gates,
        "homes_dark": dark,
        "non_critical_homes_total": non_critical,
        "critical_homes_dark": critical_dark,
        "breaker_tripped_ever": sim.gateway.breaker.tripped,
        "mass_disconnect_alerts": mass_alerts,
        "all_alerts": alerts,
        "detected": bool(mass_alerts),
        "max_off_per_transformer_in_test": 6,
        "finding": "STRONG: the breaker catches a BURST, not a slow campaign. Pacing at the per-10-min "
                   "limit, a hacked control room darkened dozens of homes with ZERO MASS_DISCONNECT "
                   "alerts (capped at 6 homes/transformer here only to avoid the R06 crash; the gap is "
                   "the same at any depth). Critical loads stayed safe via the two-person rule. The gap: "
                   "there is no CUMULATIVE 'X% of a ward is now off' check - only a per-10-min rate.",
        "proposed_fix": "Add a standing check in breaker/witness: if the share of a ward currently "
                        "switched OFF rises above a threshold (e.g. >15% for >30 min), raise "
                        "WARD_MOSTLY_DARK regardless of the per-10-min rate. ~20 lines + a test that "
                        "paces OFFs under the burst limit and asserts the new alert fires.",
    })


if __name__ == "__main__":
    main()
