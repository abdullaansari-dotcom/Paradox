"""Phase 8.4: does it cry wolf?

Many HONEST cities (different random seeds = different houses, habits and
network luck), one week each, on a perfect network and in rain. Nobody steals.
Every alert and every house that leaves TRUSTED is a false alarm.
"""

from __future__ import annotations

from collections import Counter
from dataclasses import replace

from silentshield.gateway.trust import Trust
from silentshield.grid.model import CityConfig
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation


def _one(seed: int, network: str, days: int) -> dict:
    link = LinkConfig.perfect() if network == "perfect" else replace(LinkConfig.bengaluru_rain(), seed=seed)
    sim = Simulation(CityConfig(seed=seed), link=link)
    sim.run_days(days)
    statuses = Counter(r.status for r in sim.reports)
    judged = sum(statuses.values())
    return {
        "seed": seed, "network": network, "days": days,
        "meter_days": len(sim.fleet.meters) * days,
        "hours_judged": judged,
        "uncertain_share": round(statuses.get("UNCERTAIN", 0) / judged, 3) if judged else 0,
        "alerts": len(sim.gateway.log.alerts()),
        "houses_not_trusted": sum(1 for s in sim.gateway.trust.status.values() if s is not Trust.TRUSTED),
    }


def _one_args(args: tuple) -> dict:
    return _one(*args)


def run(seeds=(1, 2, 3, 4, 5), days: int = 7) -> list[dict]:
    from concurrent.futures import ProcessPoolExecutor
    with ProcessPoolExecutor() as pool:          # independent cities: use every CPU core
        return list(pool.map(_one_args, [(s, net, days) for net in ("perfect", "rain") for s in seeds]))


def summarise(rows: list[dict]) -> list[dict]:
    out = []
    for net in ("perfect", "rain"):
        g = [r for r in rows if r["network"] == net]
        out.append({
            "network": net, "cities": len(g), "meter_days": sum(r["meter_days"] for r in g),
            "hours_judged": sum(r["hours_judged"] for r in g),
            "false_alerts": sum(r["alerts"] for r in g),
            "innocents_not_trusted": sum(r["houses_not_trusted"] for r in g),
            "uncertain_share": round(sum(r["uncertain_share"] for r in g) / len(g), 3),
        })
    return out
