"""Prepare the demo once, so nobody waits on stage.

What it builds (all measured by the real code, nothing typed in by hand):
  1. city.pkl      the live city the control room starts from: 3 honest days, then 5 meters on one
                   street hide 20%, run until the story is over (4 days). The caught meters are
                   blocked and keep sending, so the control room has real rejections to show.
  2. recorded.json every Proof story's answer, made by the SAME functions the "Run it live" buttons call.

It is stored in .cache/demo/ (git-ignored) together with a fingerprint of the code. If any .py file
in silentshield/ changes, the fingerprint no longer matches and the API rebuilds it at startup
(about a minute). To rebuild by hand:  python -m silentshield.api.demo_prep

city.pkl is a pickle. Pickle can run code while loading, so we only ever load the file this
module wrote on this machine, never one from the network.
"""

from __future__ import annotations

import hashlib
import json
from collections import Counter
import pickle
import time
from pathlib import Path

from silentshield.api.live import LiveCity

PACKAGE = Path(__file__).resolve().parents[1]                     # silentshield/
CACHE = PACKAGE.parent / ".cache" / "demo"
SLOTS_PER_DAY = 96
LEARN_DAYS = 3                       # same as the Proof story: honest days so the guard learns every home
FRACTION = 0.2                       # each thief hides 20%
WATCH_DAYS = {5: 4, 1: 5}            # story length after the theft starts (bench: a lone thief needs up to 5)

# The Proof stories' fresh-copy answers, keyed exactly like the API's query (see app.py).
BLACKOUT_PACES = ("limit", "slow")
BLACKOUT_HOURS = 4.0
CLONE_ORDERS = ("late",)


def fingerprint() -> str:
    """Hash of every .py file in the package: any code change means the saved demo is stale."""
    h = hashlib.sha256()
    for p in sorted(PACKAGE.rglob("*.py")):
        h.update(p.relative_to(PACKAGE).as_posix().encode())
        h.update(p.read_bytes())
    return h.hexdigest()[:16]


def thieves_city(homes: int, log=print, pattern: dict | None = None) -> LiveCity:
    """A fresh live city that has played the slow-thieves story to its end.
    If `pattern` is given, it is filled with 3 honest homes' hourly usage on the learning days."""
    city = LiveCity()
    street = city.sim.city.transformers[city.DEMO_TRANSFORMER].house_ids
    ordinary = [h for h in street if not city.sim.city.houses[h].critical]
    watch = ordinary[homes:homes + 3]                            # 3 homes that will stay honest
    seen: dict[int, list[int]] = {h: [] for h in watch}           # verified running total after every slot
    for _ in range(LEARN_DAYS * SLOTS_PER_DAY):
        city.tick()
        for h in watch:
            latest = city.gateway.latest_total(h)
            seen[h].append(latest[1] if latest else (seen[h][-1] if seen[h] else 0))
    if pattern is not None:
        pattern.update(hourly_pattern(city, seen))
    city.start_slow_thieves(homes=homes, fraction=FRACTION)
    for _ in range(WATCH_DAYS[homes]):
        for _ in range(SLOTS_PER_DAY):
            city.tick()
        v = city.slow_thieves_view()
        log(f"  {homes} thie{'f' if homes == 1 else 'ves'}: day {v['day']}, caught {v['caught']}")
    return city


def hourly_pattern(city: LiveCity, seen: dict[int, list[int]]) -> dict:
    """Wh used in each hour of each learning day, from the totals the gateway verified."""
    per_hour = SLOTS_PER_DAY // 24
    homes = []
    for h, totals in seen.items():
        used = [b - a for a, b in zip([totals[0]] + totals[:-1], totals)]   # Wh per 15-minute slot
        used[0] = 0                                                         # no slot before the first
        days = [[sum(used[d * SLOTS_PER_DAY + hr * per_hour: d * SLOTS_PER_DAY + (hr + 1) * per_hour])
                 for hr in range(24)] for d in range(LEARN_DAYS)]
        house = city.sim.city.houses[h]
        homes.append({"id": h, "label": house.label, "kind": house.kind, "days": days})
    return {"learn_days": LEARN_DAYS, "homes": homes}


def attack_lab() -> list[dict]:
    """Every attack-lab card, run once on its own fresh city: who stopped it, how fast, which alert."""
    from silentshield.attacks.lab import run_all
    return [{"code": c.code, "title": c.title, "stopped": c.stopped, "time_to_stop": c.time_to_stop,
             "stopped_by": c.stopped_by, "alerts": sorted(set(c.alerts)), "reasons": c.reasons,
             "stop_reason": c.visual.get("stop_reason", "")} for c in run_all()]


def emergency_tries() -> dict:
    """Fake national emergencies on a fresh city: 2 keys, a forged key, a replayed order. All must fail;
    the genuine 3-of-3 order must black out every ordinary home (hospitals stay ON)."""
    live = LiveCity()
    live.sim.run_hours(2)
    reason = lambda r: next((w["reason"] for w in r["last"]["wards"] if not w["ok"]), None)
    live.emergency_new()
    for o in ("PRESIDENT", "PRIME_MINISTER"):
        live.emergency_sign(o)
    two = live.emergency_execute()
    live.emergency_sign("HOME_MINISTER")
    forged = live.emergency_execute(forge="HOME_MINISTER")
    genuine = live.emergency_execute()
    houses = live.sim.city.houses
    ordinary = [h for h, x in houses.items() if not x.critical]
    dark = sum(1 for h in ordinary if h in live.gateway.switched_off)
    critical_on = sum(1 for h, x in houses.items() if x.critical and h not in live.gateway.switched_off)
    live.emergency_lift()
    replay = live.emergency_execute(replay=True)
    return {"two_keys": reason(two), "forged": reason(forged), "replay": reason(replay),
            "fakes_refused": not (two["last"]["ok"] or forged["last"]["ok"] or replay["last"]["ok"]),
            "genuine_ok": genuine["last"]["ok"], "dark": dark, "ordinary": len(ordinary), "critical_on": critical_on}


def _mass_off(live: LiveCity, homes: list[int]) -> dict:
    """A hacked control room orders every home in `homes` OFF at once, as one operator."""
    from silentshield.crypto.packet import Action
    gates: Counter = Counter()
    for hid in homes:
        gates[live.command(hid, Action.OFF, approver=1)["gate"]] += 1
    for _ in range(2):                                       # let the meters ACK
        live.tick()
    dark = sum(1 for h in homes if h in live.gateway.switched_off)
    tripped = sorted(w for w, g in live.gateway.wards.items() if g.breaker.tripped)
    return {"ordered": len(homes), "sent": gates.get("SEND", 0), "held": gates.get("HELD", 0), "dark": dark,
            "dark_share": round(dark / len(homes), 3), "tripped_wards": tripped,
            "alerts": sorted({a[2] for a in live.gateway.log.alerts()})}


def case_files(rec: dict) -> dict:
    """Two real attacks replayed against our city (Proof -> case files). Every number is measured here."""
    from silentshield.attacks.lab import a8_flood
    from silentshield.crypto.packet import Action

    # --- Ukraine, 23 Dec 2015: operators' accounts hijacked, breakers opened remotely, phones flooded.
    live = LiveCity()
    live.sim.run_hours(2)
    houses = live.sim.city.houses
    ordinary = [h for h, x in houses.items() if not x.critical]
    hospital = next(h for h, x in houses.items() if x.kind == "hospital")
    hosp = live.command(hospital, Action.OFF, approver=1)      # first: one stolen account, one hospital
    mass = _mass_off(live, ordinary)                           # then: every home at once
    flood = a8_flood()
    slow = rec["blackout"]["slow"]
    ukraine = {
        "mass": mass,
        "hospital": {"name": houses[hospital].name, "status": hosp["status"],
                     "still_on": hospital not in live.gateway.switched_off},
        "patient": {"hours": slow["hours"], "without": slow["before"]["dark_share_final"],
                    "with": slow["after"]["dark_share_final"], "cap": slow["cap_share"]},
        "flood": {"fired": flood.visual["total"], "reached_seal": flood.reasons.get("TAG_FAIL", 0),
                  "flood_alert": any("SEAL_GUESSING" in a for a in flood.alerts),
                  "victim_ok": flood.stopped},
        "emergency": rec["emergency"],
        "total_homes": len(ordinary),
    }

    # --- Caracas, 3 Jan 2026: the capital goes dark. Replay the part software can face: the remote switch,
    #     concentrated on ONE ward (the "capital"), then a long dark spell and the return of power.
    live = LiveCity()
    live.sim.run_days(3)                                      # loss model + habits learned
    houses = live.sim.city.houses
    capital = [h for h, x in houses.items() if x.ward == 1 and not x.critical]
    concentrated = _mass_off(live, capital)
    live = LiveCity()
    live.sim.run_days(3)
    cases_before = {c["transformer_id"] for c in live.cases() if c["open"]}
    alerts_before = len(live.gateway.log.alerts())
    live.emergency_new()
    for o in ("PRESIDENT", "PRIME_MINISTER", "HOME_MINISTER"):
        live.emergency_sign(o)
    live.emergency_execute()
    dark = len(live.emergency_dark)
    dark_hours = 36                                           # the longest outage reported near the base
    for _ in range(dark_hours * 4):
        live.tick()
    new_cases = len({c["transformer_id"] for c in live.cases() if c["open"]} - cases_before)
    false_alerts = [a[2] for a in live.gateway.log.alerts()[alerts_before:] if a[2] != "NATIONAL_EMERGENCY"]
    critical_on = sum(1 for h, x in houses.items() if x.critical and h not in live.gateway.switched_off)
    live.emergency_lift()
    batches, minutes = [], 0
    while (live.restoring or any(h in live.gateway.switched_off for h in live.emergency_dark)) and minutes < 24 * 60:
        before = sum(1 for h in houses if h in live.gateway.switched_off)
        live.tick()
        minutes += 15
        batches.append(before - sum(1 for h in houses if h in live.gateway.switched_off))
    still_dark = sum(1 for h in houses if h in live.gateway.switched_off)
    for _ in range(4):
        live.tick()
    bills = [(h, live.gateway.latest_total(h), live.sim.fleet.meters[h].total_wh) for h in houses]
    bills_ok = sum(1 for _, g, m in bills if g is not None and abs(g[1] - m) < 1)
    venezuela = {
        "capital": concentrated, "capital_homes": len(capital),
        "dark": dark, "dark_hours": dark_hours, "new_theft_cases": new_cases, "false_alerts": false_alerts,
        "critical_on": critical_on,
        "restore": {"minutes": minutes, "biggest_batch": max(batches) if batches else 0,
                    "still_dark": still_dark, "steps": [b for b in batches if b]},
        "bills_match": bills_ok, "meters": len(bills),
    }
    return {"ukraine": ukraine, "venezuela": venezuela}


def build(log=print) -> tuple[LiveCity, dict]:
    from silentshield.attacks.smart import clone_in_gap, creeping_blackout, stolen_key_lower
    t0 = time.time()
    log("Preparing the demo city (one time, about a minute)...")
    pattern: dict = {}
    city = thieves_city(5, log, pattern)
    one = thieves_city(1, log)
    recorded = {
        "made_at": time.strftime("%d %b %Y %H:%M"),
        "pattern": pattern,
        "thieves": {"5": city.slow_thieves_view(), "1": one.slow_thieves_view()},
        "blackout": {p: creeping_blackout(p, BLACKOUT_HOURS) for p in BLACKOUT_PACES},
        "stolen_key": stolen_key_lower(),
        "clone": {o: clone_in_gap(o) for o in CLONE_ORDERS},
        "attack_lab": attack_lab(),
        "emergency": emergency_tries(),
    }
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / "city.pkl").write_bytes(pickle.dumps(city))
    log("Replaying Ukraine 2015 and Caracas 2026 against the city…")
    recorded["cases"] = case_files(recorded)
    (CACHE / "recorded.json").write_text(json.dumps(recorded), encoding="utf-8")
    (CACHE / "fingerprint.txt").write_text(fingerprint(), encoding="utf-8")
    log(f"Demo ready in {time.time() - t0:.0f} s -> {CACHE}")
    return city, recorded


def load() -> tuple[LiveCity, dict] | None:
    """The saved demo, or None if it is missing or was made by older code."""
    try:
        if (CACHE / "fingerprint.txt").read_text(encoding="utf-8") != fingerprint():
            return None
        city = pickle.loads((CACHE / "city.pkl").read_bytes())
        recorded = json.loads((CACHE / "recorded.json").read_text(encoding="utf-8"))
        return city, recorded
    except (OSError, ValueError, pickle.UnpicklingError, EOFError, AttributeError):
        return None


def load_or_build(log=print) -> tuple[LiveCity, dict]:
    return load() or build(log)


def fresh_city() -> LiveCity | None:
    """A new copy of the prepared city (for "put the demo city back"), if it matches this code."""
    saved = load()
    return saved[0] if saved else None


if __name__ == "__main__":
    build()
