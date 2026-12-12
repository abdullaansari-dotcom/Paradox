"""The whole system running together, one 15-minute slot at a time.

    city (real usage) -> meters (seal totals) -> lossy network -> 3 ward gateways (7 checks)
                                                                -> witness every hour

Used by the tests, the attack lab (Phase 7), the benchmarks (Phase 8) and the
live API (Phase 9). Theft knobs:

    sim.steal(house_id, 0.7)        # house hides 70% of its usage (hacked meter / bypass)
    sim.hook(transformer_id, 1.5)   # someone with no meter draws 1.5 kW from the line
"""

from __future__ import annotations

from silentshield.crypto.keys import KeyStore, demo_master_key
from silentshield.devices.fleet import Fleet
from silentshield.gateway.verify import SLOT_MINUTES, Decision
from silentshield.gateway.wards import CityGateways
from silentshield.gateway.witness import HourReport
from silentshield.grid.model import City, CityConfig
from silentshield.net.link import Link, LinkConfig


class Simulation:
    def __init__(self, config: CityConfig | None = None, link: LinkConfig | None = None,
                 master_seed: int = 42):
        self.city = City(config)
        self.store = KeyStore(demo_master_key(master_seed))
        self.fleet = Fleet(self.city, self.store)
        self.gateways = CityGateways.for_city(self.store, self.city)   # one gateway per ward
        self.link = Link(link or LinkConfig.perfect())
        self.slot = 0
        self.reports: list[HourReport] = []
        self.last_decisions: list[Decision] = []      # what the gateway decided in the latest step (live API)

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
        for p in packets:
            self.link.send(p, now=self.slot)
        self.last_decisions = [self.gateway.receive(p, now=self.now)
                               for p in self.link.deliver(now=self.slot)]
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
