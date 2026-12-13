"""The whole system running together, one 15-minute slot at a time.

    city (real usage) -> meters (seal totals) -> lossy network -> 3 ward gateways (7 checks)
                                                                -> witness every hour

Used by the tests, the attack lab (Phase 7), the benchmarks (Phase 8) and the
live API (Phase 9). Theft knobs:

    sim.steal(house_id, 0.7)        # house hides 70% of its usage (hacked meter / bypass)
    sim.hook(transformer_id, 1.5)   # someone with no meter draws 1.5 kW from the line

v5:
  * keys: the master makes 3 ward keys at installation and is then dropped (CityKeys);
    each ward gateway holds only its own ward key.
  * random send delay: each meter waits 0-59 s (random) before sending, so 192 meters
    don't all hit the radio in the same second. `send_spread` reports the busiest second.
"""

from __future__ import annotations

import random
from collections import Counter

from silentshield.crypto.keys import CityKeys, demo_master_key
from silentshield.devices.fleet import Fleet
from silentshield.gateway.verify import SLOT_MINUTES, Decision
from silentshield.gateway.wards import CityGateways
from silentshield.gateway.witness import HourReport
from silentshield.grid.model import City, CityConfig
from silentshield.net.link import Link, LinkConfig


JITTER_S = 60.0          # v5: max random send delay per meter, seconds (well inside a 15-min slot)


class Simulation:
    def __init__(self, config: CityConfig | None = None, link: LinkConfig | None = None,
                 master_seed: int = 42):
        self.city = City(config)
        ward_of = {hid: h.ward for hid, h in self.city.houses.items()}
        ward_of.update({tid: t.ward for tid, t in self.city.transformers.items()})
        self.store = CityKeys(demo_master_key(master_seed), ward_of)      # master used once, then gone
        self.fleet = Fleet(self.city, self.store)
        self.gateways = CityGateways.for_city(self.store, self.city)   # one gateway per ward
        self.link = Link(link or LinkConfig.perfect())
        self.slot = 0
        self.reports: list[HourReport] = []
        self.last_decisions: list[Decision] = []      # what the gateway decided in the latest step (live API)
        self.jitter_s = JITTER_S
        self._rng = random.Random(master_seed * 7919 + 1)
        self._offset: dict[bytes, float] = {}          # packet -> its send delay in seconds
        self.send_spread = {"meters": 0, "busiest_second": 0, "busiest_second_without_delay": 0}

    @property
    def gateway(self) -> CityGateways:
        """The 3 ward gateways behind one front door (same methods as a single Gateway)."""
        return self.gateways

    @property
    def now(self) -> float:
        return self.slot * SLOT_MINUTES

    # ------------------------------------------------------------ theft knobs
    def steal(self, house_id: int, fraction: float) -> None:
        self.fleet.meters[house_id].under_report = fraction

    def hook(self, transformer_id: int, kw: float) -> None:
        self.fleet.hooks[transformer_id] = kw

    # ------------------------------------------------------------ running
    def step(self) -> list[HourReport]:
        _, packets = self.fleet.step()
        # v5: every meter waits a random 0..jitter_s seconds, so they don't all talk at once
        delays = [(self._rng.uniform(0, self.jitter_s), p) for p in packets]
        delays.sort(key=lambda d: d[0])
        for delay, p in delays:
            self._offset[p] = delay
            self.link.send(p, now=self.slot)
        per_second = Counter(int(d) for d, _ in delays)
        self.send_spread = {"meters": len(packets),
                            "busiest_second": max(per_second.values(), default=0),
                            "busiest_second_without_delay": len(packets)}
        self.last_decisions = [self.gateway.receive(p, now=self.now + self._offset.get(p, 0.0) / 60)
                               for p in self.link.deliver(now=self.slot)]
        if len(self._offset) > 4000:                   # forget delays of long-delivered packets
            for p in list(self._offset)[:-1000]:
                del self._offset[p]
        reports = self.gateway.tick(self.now)
        self.reports.extend(reports)
        self.slot += 1
        return reports

    def run_hours(self, hours: float) -> list[HourReport]:
        out: list[HourReport] = []
        for _ in range(int(hours * 60 / SLOT_MINUTES)):
            out.extend(self.step())
        return out

    def run_days(self, days: float) -> list[HourReport]:
        return self.run_hours(days * 24)
