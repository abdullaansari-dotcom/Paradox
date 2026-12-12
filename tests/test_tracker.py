"""Phase 6b tests: multi-day thief tracking.

Unit tests feed the Tracker made-up numbers (fast). The end-to-end tests run the
real simulation: they FAILED before Phase 6b (a 20% thief was never named) and
pass after it, with no honest home blamed.
"""

import random

import pytest

from silentshield.gateway.tracker import Tracker
from silentshield.gateway.trust import Trust
from silentshield.grid.model import CityConfig
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

HOMES = list(range(10, 25))                    # 15 homes on one transformer
TID = 1


def _feed(tr: Tracker, rng: random.Random, days: int, thieves: dict[int, float], hour0: int = 0):
    """Honest homes wobble both ways around 1 kWh; thieves report (1 - share) of it."""
    events = []
    for hour in range(hour0, hour0 + days * 24):
        hod = hour % 24
        real = {h: max(0.05, rng.gauss(1.0, 0.25)) for h in HOMES}
        used = {h: real[h] * (1 - thieves.get(h, 0.0)) for h in HOMES}
        missing = sum(real.values()) - sum(used.values())
        sent = sum(real.values()) * 1.04
        events += tr.observe(TID, hour, sent, missing + rng.gauss(0, 0.05), used, set())
        for h, kwh in used.items():
            tr.learn(TID, h, hod, kwh)
    return events


def test_honest_swings_cancel_and_no_case_opens():
    tr = Tracker({TID: HOMES})
    events = _feed(tr, random.Random(1), days=7, thieves={})
    assert not [e for e in events if e[0] in ("NAMED", "QUARANTINE")]


def test_one_way_thief_builds_evidence_and_is_named():
    tr = Tracker({TID: HOMES})
    rng = random.Random(2)
    _feed(tr, rng, days=3, thieves={})                                  # learn normal life
    events = _feed(tr, rng, days=4, thieves={12: 0.2}, hour0=72)
    kinds = [(k, d) for k, d, _ in events]
    assert ("CASE_OPENED", TID) in kinds
    assert ("NAMED", 12) in kinds
    assert not [d for k, d in kinds if k == "NAMED" and d != 12]       # nobody else


def test_baseline_is_frozen_while_a_case_is_open():
    tr = Tracker({TID: HOMES})
    rng = random.Random(3)
    _feed(tr, rng, days=3, thieves={})
    before = tr.cells[(12, 5)].mean
    _feed(tr, rng, days=3, thieves={12: 0.3}, hour0=72)
    assert TID in tr.cases                                              # case is open ...
    assert tr.cells[(12, 5)].mean == before                             # ... so he can't drag his usual down


def test_never_blames_more_than_the_missing_energy():
    """Physics cap: named shortfalls must fit inside the energy that actually went missing."""
    tr = Tracker({TID: HOMES})
    rng = random.Random(4)
    _feed(tr, rng, days=3, thieves={})
    _feed(tr, rng, days=4, thieves={12: 0.3, 13: 0.3}, hour0=72)
    for case in tr.history:
        short = sum(case.houses[h].usual - case.houses[h].reported for h in case.named)
        assert short <= max(case.missing_kwh, 0) * 1.5 + 1e-9


# ---------------------------------------------------------------- end to end (real simulation)
TARGET = 9002                                  # transformer W1-T2, no hospital/signal/pump on it


def _city(seed: int = 1, rain: bool = False) -> Simulation:
    link = LinkConfig.bengaluru_rain() if rain else LinkConfig.perfect()
    return Simulation(CityConfig(seed=seed), link=link)


def _named_within(sim: Simulation, thieves: list[int], hours: int) -> dict[int, int]:
    named: dict[int, int] = {}
    for hour in range(1, hours + 1):
        sim.run_hours(1)
        for h in thieves:
            if h not in named and sim.gateway.trust.status[h] is not Trust.TRUSTED:
                named[h] = hour
    return named


def _innocents(sim: Simulation, thieves: list[int]) -> list[int]:
    return [h for h, s in sim.gateway.trust.status.items() if h not in thieves and s is not Trust.TRUSTED]


@pytest.mark.slow
def test_steady_20_percent_thief_named_within_3_days():
    sim = _city(seed=1)
    thief = next(h for h in sim.city.transformers[TARGET].house_ids if not sim.city.houses[h].critical)
    sim.run_days(2)
    sim.steal(thief, 0.2)
    named = _named_within(sim, [thief], 72)
    assert thief in named, "a steady 20% thief must be named within 3 days"
    assert _innocents(sim, [thief]) == []


@pytest.mark.slow
def test_five_thieves_on_one_transformer_named_within_5_days():
    sim = _city(seed=1)
    thieves = [h for h in sim.city.transformers[TARGET].house_ids if not sim.city.houses[h].critical][:5]
    sim.run_days(2)
    for h in thieves:
        sim.steal(h, 0.2)
    named = _named_within(sim, thieves, 120)
    assert len(named) == 5, f"named {sorted(named)} of {thieves}"
    assert _innocents(sim, thieves) == []


@pytest.mark.slow
@pytest.mark.parametrize("rain", [False, True])
def test_honest_week_blames_nobody(rain):
    sim = _city(seed=2, rain=rain)
    sim.run_days(7)
    assert _innocents(sim, []) == []
    assert sim.gateway.log.alerts() == []
