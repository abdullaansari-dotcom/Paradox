"""Phase 8.3: where does the witness break?

Two sweeps, each over several different random cities (seeds):

  * COLLUSION: 1, 2, 5, 10, 15 thieves on the SAME transformer (15 = every house)
  * THEFT SIZE: one thief hiding 10% ... 90% of his usage

For each run we watch 5 days after the theft starts (Phase 6b needs days) and measure:
  named          - thieves whose trust fell to SUSPECT or QUARANTINED (inspector sent),
                   reported within 24 h (same yardstick as before 6b), 3 days and 5 days
  flagged        - the transformer itself raised an alarm (UNMETERED_LOAD) OR a house on it was named
  hours_*        - how long until the first thief was named / the area was flagged
  innocents_hit  - honest houses anywhere that left TRUSTED  (must be 0)
"""

from __future__ import annotations

from concurrent.futures import ProcessPoolExecutor

from silentshield.gateway.trust import Trust
from silentshield.grid.model import CityConfig
from silentshield.sim.runner import Simulation

TARGET = 9002                  # transformer W1-T2 (no hospital/signal/pump on it)
LEARN_DAYS = 2
WATCH_HOURS = 120              # 5 days (before Phase 6b this was 24 h)


def _one(seed: int, n_thieves: int, fraction: float) -> dict:
    sim = Simulation(CityConfig(seed=seed))
    houses = sim.city.transformers[TARGET].house_ids
    thieves = [h for h in houses if not sim.city.houses[h].critical][:n_thieves]
    sim.run_days(LEARN_DAYS)
    start = sim.now
    for h in thieves:
        sim.steal(h, fraction)

    named_at: dict[int, int] = {}
    flagged_at = None
    for hour in range(1, WATCH_HOURS + 1):
        sim.run_hours(1)
        st = sim.gateway.trust.status
        for h in thieves:
            if h not in named_at and st[h] is not Trust.TRUSTED:
                named_at[h] = hour
        if flagged_at is None and (named_at or any(
                dev == TARGET and kind == "UNMETERED_LOAD" and t >= start
                for t, dev, kind, _ in sim.gateway.log.alerts())):
            flagged_at = hour

    innocents = [h for h, s in sim.gateway.trust.status.items()
                 if h not in thieves and s is not Trust.TRUSTED]
    return {
        "seed": seed, "thieves": n_thieves, "theft_fraction": fraction,
        "named": sum(1 for h in named_at.values() if h <= 24),          # same yardstick as before 6b
        "named_3d": sum(1 for h in named_at.values() if h <= 72),
        "named_5d": len(named_at),
        "hours_first_named": min(named_at.values()) if named_at else "",
        "flagged": int(flagged_at is not None),
        "hours_flagged": flagged_at if flagged_at is not None else "",
        "innocents_hit": len(innocents),
    }


def _one_args(args: tuple) -> dict:
    return _one(*args)


def _parallel(jobs: list[tuple]) -> list[dict]:
    """Each city is independent, so run them on all CPU cores (same results, less waiting)."""
    with ProcessPoolExecutor() as pool:
        return list(pool.map(_one_args, jobs))


def collusion(seeds=(1, 2, 3), counts=(1, 2, 5, 10, 15), fraction: float = 0.7) -> list[dict]:
    return _parallel([(s, n, fraction) for n in counts for s in seeds])


def theft_size(seeds=(1, 2, 3), fractions=(0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)) -> list[dict]:
    return _parallel([(s, 1, f) for f in fractions for s in seeds])


def summarise(rows: list[dict], key: str) -> list[dict]:
    """Average the seeds for each value of `key`."""
    out = []
    for value in sorted({r[key] for r in rows}):
        group = [r for r in rows if r[key] == value]
        named_h = [r["hours_first_named"] for r in group if r["hours_first_named"] != ""]
        flag_h = [r["hours_flagged"] for r in group if r["hours_flagged"] != ""]
        out.append({
            key: value,
            "runs": len(group),
            "share_named": round(sum(r["named"] for r in group) / sum(r["thieves"] for r in group), 3),
            "share_named_3d": round(sum(r["named_3d"] for r in group) / sum(r["thieves"] for r in group), 3),
            "share_named_5d": round(sum(r["named_5d"] for r in group) / sum(r["thieves"] for r in group), 3),
            "share_flagged": round(sum(r["flagged"] for r in group) / len(group), 3),
            "avg_hours_first_named": round(sum(named_h) / len(named_h), 1) if named_h else "",
            "avg_hours_flagged": round(sum(flag_h) / len(flag_h), 1) if flag_h else "",
            "innocents_hit": sum(r["innocents_hit"] for r in group),
        })
    return out
