"""Smart hackers: attacks that know our limits and stay just under them (Proof tab).

  creeping_blackout  A hacked control room that knows "max 5% of a ward OFF per 10 minutes"
                     and sends exactly that, every 10 minutes, forever. Run twice on identical
                     fresh cities: with the OLD breaker (10-minute rule only) and the NEW one
                     (+ creeping rule + 20% cap), so the graph shows before vs after.

  clone_in_gap       A hacker who has copied a meter's key waits for rain to delay a reading,
                     then sends his OWN message with the same token number. Network duplicates
                     (exact copies) must be dropped quietly; a clone (same number, different
                     bytes, valid seal) must raise an alert and quarantine the meter.

The slow-thief demo runs on the live city instead (see api/live.py start_slow_thieves),
because its whole point is watching days go by.
"""

from __future__ import annotations

from silentshield.commands.issuer import CommandIssuer
from silentshield.crypto.packet import Action, MsgClass, encode_total, seal_message
from silentshield.gateway.breaker import Gate
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

ROUND_MIN = 10
PACES = {
    "limit": "every 10 minutes, exactly the 10-minute limit in every ward (3 homes each)",
    "slow": "every 10 minutes, just 1 home in every ward",
}


def _attack(pace: str, new_rules: bool, hours: float) -> dict:
    sim = Simulation(link=LinkConfig.perfect())
    sim.run_hours(1)
    city, gw = sim.city, sim.gateway
    if not new_rules:
        for g in gw.wards.values():
            g.breaker.slow_share = g.breaker.dark_share = 1.0
    hacked = CommandIssuer(sim.store)                     # the control room itself is hacked
    targets = {w: [h for h, house in city.houses.items() if house.ward == w and not house.critical]
               for w in gw.wards}
    total = len(city.houses)
    start = sim.now
    alerts_before = len(gw.log.alerts())
    rounds, alerts = [], []
    sent_total = through_total = 0
    for k in range(int(hours * 60 // ROUND_MIN) + 1):
        t = start + k * ROUND_MIN
        while sim.now + 15 <= t:
            sim.step()
        sent = through = 0
        for w, homes in targets.items():
            per_round = gw.wards[w].breaker.off_limit if pace == "limit" else 1
            for _ in range(per_round):
                if not homes:
                    break
                hid = homes.pop(0)
                packet = hacked.issue(hid, Action.OFF, now=t)
                if packet is None:
                    continue
                sent += 1
                if gw.send_command(hid, Action.OFF, packet, t) is Gate.SEND:
                    through += 1
                    sim.fleet.meters[hid].handle_command(packet, t)
        sent_total += sent
        through_total += through
        dark = sum(not sim.fleet.meters[h].relay_on for h in city.houses)
        rounds.append({"minute": round(t - start), "sent": sent, "let_through": through,
                       "dark": dark, "dark_share": round(dark / total, 3)})
        for a in gw.log.alerts()[alerts_before + len(alerts):]:
            alerts.append({"minute": round(a[0] - start), "kind": a[2], "detail": a[3]})
    caught = next((a["minute"] for a in alerts
                   if a["kind"] in ("CREEPING_BLACKOUT", "BLACKOUT_CAP_REACHED", "MASS_DISCONNECT_BLOCKED")), None)
    return {"rounds": rounds, "alerts": alerts, "caught_minute": caught,
            "sent": sent_total, "let_through": through_total,
            "dark_final": rounds[-1]["dark"], "dark_share_final": rounds[-1]["dark_share"],
            "hospital_on": all(sim.fleet.meters[h].relay_on for h, x in city.houses.items() if x.critical)}


def creeping_blackout(pace: str = "limit", hours: float = 4.0) -> dict:
    """Before vs after on identical cities. Shares are of all buildings in the city."""
    if pace not in PACES:
        raise KeyError(f"pace must be one of {sorted(PACES)}")
    return {"pace": pace, "pace_text": PACES[pace], "hours": hours,
            "total_buildings": len(Simulation(link=LinkConfig.perfect()).city.houses),
            "before": _attack(pace, new_rules=False, hours=hours),
            "after": _attack(pace, new_rules=True, hours=hours),
            "cap_share": 0.20}


CLONE_HOUSE = 47
VERDICT_WORDS = {
    "ACCEPTED": "Accepted",
    "DUPLICATE": "Exact copy: dropped quietly, nobody punished",
    "CLONE_DETECTED": "CLONE: same number, different message, valid seal",
    "QUARANTINED": "Refused: this meter is quarantined",
    "TAG_FAIL": "Seal broken: refused",
    "TOTAL_WENT_DOWN": "Total went down: refused",
}


def _tile(packet: bytes, token: int, total: int | None) -> dict:
    return {"token": token, "total_wh": total, "hex": packet.hex(), "fingerprint": packet[-4:].hex(),
            "bytes": len(packet)}


def clone_in_gap(order: str = "late") -> dict:
    """order="late":   the real reading is delayed by rain, the hacker's copy arrives first.
       order="second": the real reading arrives first, the hacker's copy comes after it."""
    if order not in ("late", "second"):
        raise KeyError("order must be 'late' or 'second'")
    sim = Simulation(link=LinkConfig.perfect())
    sim.run_hours(30)                                        # normal life first
    gw, meter = sim.gateway, sim.fleet.meters[CLONE_HOUSE]
    house = sim.city.houses[CLONE_HOUSE]
    alerts_before = len(gw.log.alerts())
    steps: list[dict] = []

    def deliver(actor: str, text: str, packet: bytes, token: int, total: int | None) -> str:
        v = gw.receive(packet, sim.now).verdict.name
        steps.append({"actor": actor, "text": text, "packet": _tile(packet, token, total),
                      "verdict": v, "verdict_text": VERDICT_WORDS.get(v, v),
                      "quarantined_after": CLONE_HOUSE in gw.quarantined})
        return v

    def note(actor: str, text: str, packet: bytes | None = None, token: int | None = None, total: int | None = None):
        steps.append({"actor": actor, "text": text, "packet": _tile(packet, token, total) if packet else None,
                      "verdict": None, "verdict_text": None, "quarantined_after": CLONE_HOUSE in gw.quarantined})

    # 1. a normal reading, and the rain delivers it twice: the copy must be harmless
    meter.total_wh += 40
    p = meter.report()
    t = int(meter.total_wh)
    deliver("meter", "The meter sends its normal 15-minute reading.", p, meter.counter, t)
    deliver("network", "Rain delivers the very same message a second time (a network duplicate).", p, meter.counter, t)

    # 2. the next reading; the hacker forges the same token with the stolen key
    last = t
    meter.total_wh += 50
    real = meter.report()
    c, real_total = meter.counter, int(meter.total_wh)
    key = meter._key_for(c)                                  # what the attacker copied out of the meter
    fake_total = last + 1                                    # "almost nothing used"
    fake = seal_message(key, MsgClass.READING, CLONE_HOUSE, c, encode_total(fake_total))
    if order == "late":
        note("network", f"The next reading (number {c}) is delayed by the rain.", real, c, real_total)
        deliver("hacker", f"The hacker has copied this meter's key. He sends his OWN message number {c}, "
                          "saying almost nothing was used. Its seal is valid.", fake, c, fake_total)
        deliver("network", f"The real message number {c} finally arrives.", real, c, real_total)
    else:
        deliver("meter", f"The meter's real reading number {c} arrives on time.", real, c, real_total)
        deliver("hacker", f"The hacker has copied this meter's key. He sends his OWN message number {c}, "
                          "saying almost nothing was used. Its seal is valid.", fake, c, fake_total)

    # 3. after quarantine: both the meter and the hacker are shut out
    meter.total_wh += 50
    nxt = meter.report()
    deliver("meter", "The next real reading from this meter.", nxt, meter.counter, int(meter.total_wh))
    fake2 = seal_message(meter._key_for(meter.counter + 1), MsgClass.READING, CLONE_HOUSE, meter.counter + 1,
                         encode_total(fake_total))
    deliver("hacker", "The hacker tries again with the next number.", fake2, meter.counter + 1, fake_total)

    alerts = [{"kind": a[2], "detail": a[3], "device": a[1]} for a in gw.log.alerts()[alerts_before:]]
    dup = steps[1]
    return {
        "order": order, "house": {"id": CLONE_HOUSE, "label": house.label, "kind": house.kind},
        "steps": steps, "alerts": alerts,
        "quarantined": CLONE_HOUSE in gw.quarantined, "why": gw.quarantined.get(CLONE_HOUSE),
        "duplicate_punished": dup["quarantined_after"] or dup["verdict"] != "DUPLICATE",
        "clone_caught": any(s["verdict"] == "CLONE_DETECTED" for s in steps),
        "refused_after": sum(1 for s in steps[-2:] if s["verdict"] == "QUARANTINED"),
    }



def stolen_key_lower(drop_wh: int = 5000) -> dict:
    """A hacker with a copied key tries to LOWER the meter's running total (make the bill smaller).
    Real gateway, fresh city. Expected: refused as TOTAL_WENT_DOWN + alert, because a running
    total (like a car's odometer) can never go backwards."""
    sim = Simulation(link=LinkConfig.perfect())
    sim.run_hours(30)
    gw, meter = sim.gateway, sim.fleet.meters[CLONE_HOUSE]
    house = sim.city.houses[CLONE_HOUSE]
    alerts_before = len(gw.log.alerts())
    meter.total_wh += 50
    real = meter.report()
    real_token, real_total = meter.counter, int(meter.total_wh)
    v_real = gw.receive(real, sim.now).verdict.name
    token = real_token + 1
    fake_total = real_total - drop_wh
    fake = seal_message(meter._key_for(token), MsgClass.READING, CLONE_HOUSE, token, encode_total(fake_total))
    v_fake = gw.receive(fake, sim.now + 15).verdict.name
    alerts = [{"kind": a[2], "detail": a[3]} for a in gw.log.alerts()[alerts_before:]]
    return {"house": {"id": CLONE_HOUSE, "label": house.label},
            "real": {"token": real_token, "total_wh": real_total, "verdict": v_real},
            "fake": {"token": token, "total_wh": fake_total, "verdict": v_fake,
                     "verdict_text": VERDICT_WORDS.get(v_fake, v_fake)},
            "alerts": alerts}

if __name__ == "__main__":
    for order in ("late", "second"):
        r = clone_in_gap(order)
        print(order, [s["verdict"] for s in r["steps"]], [a["kind"] for a in r["alerts"]], r["quarantined"])
    for pace in PACES:
        r = creeping_blackout(pace)
        for side in ("before", "after"):
            x = r[side]
            print(f"{pace:5} {side:6}: caught at {x['caught_minute']} min, dark {x['dark_final']} "
                  f"({x['dark_share_final']:.0%}), let through {x['let_through']}/{x['sent']}, "
                  f"alerts {[a['kind'] for a in x['alerts']]}")
