"""Phase 1: the fake city.

Builds a small Bengaluru-style electricity network and produces realistic
numbers every 15 minutes:

    ward -> transformer (grey box on the pole) -> ~15 houses

For every time step we get:
  * how many units (kWh) each house really used
  * how many units each transformer really sent out
    (= sum of its houses + a little "line loss", the energy wasted as heat in wires)

Everything is driven by one seed, so the same seed always builds the exact same
city and the exact same day. That keeps the demo repeatable.

Run `python -m silentshield.grid.model` to print one simulated day.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, field

# ---------------------------------------------------------------------------
# Daily usage shapes. One number per hour (00:00 .. 23:00) = average kilowatts
# (kW) used in that hour, before we scale it for each house. 1 kW for 1 hour
# = 1 unit (kWh) on the electricity bill.
# ---------------------------------------------------------------------------
PROFILES: dict[str, list[float]] = {
    # Normal homes: low at night, morning rush, quiet afternoon, big evening peak.
    "home": [0.20, 0.18, 0.17, 0.17, 0.18, 0.30, 0.60, 0.70, 0.55, 0.35, 0.30, 0.30,
             0.32, 0.30, 0.28, 0.30, 0.40, 0.60, 0.85, 1.00, 1.00, 0.90, 0.60, 0.35],
    # Shops: dead at night, open 9 am to 9 pm.
    "shop": [0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.05, 0.20, 0.60, 1.00, 1.00, 1.00,
             1.00, 1.00, 1.00, 1.00, 1.00, 1.00, 1.10, 1.10, 1.00, 0.60, 0.10, 0.05],
    # Hospital: always busy, a bit more during the day.
    "hospital": [0.80, 0.80, 0.80, 0.80, 0.80, 0.85, 0.90, 1.00, 1.00, 1.00, 1.00, 1.00,
                 1.00, 1.00, 1.00, 1.00, 1.00, 0.95, 0.95, 0.95, 0.90, 0.90, 0.85, 0.80],
    # Traffic signals: same all day.
    "signal": [1.0] * 24,
    # Water pump: runs hard early morning and evening to fill tanks.
    "pump": [0.10, 0.10, 0.10, 0.10, 0.10, 1.00, 1.00, 1.00, 0.10, 0.10, 0.10, 0.10,
             0.10, 0.10, 0.10, 0.10, 0.10, 1.00, 1.00, 0.10, 0.10, 0.10, 0.10, 0.10],
}

# For each kind of building: which shape it follows and how big it is
# (a random size between low and high, picked once per building).
KINDS: dict[str, tuple[str, float, float]] = {
    "flat":        ("home", 0.45, 0.75),   # small flat, ~5-8 units/day
    "house":       ("home", 0.80, 1.30),   # normal house
    "large_house": ("home", 1.60, 2.60),   # big house with ACs
    "shop":        ("shop", 0.80, 1.60),
    "hospital":    ("hospital", 9.0, 11.0),
    "signal":      ("signal", 1.0, 1.4),
    "pump":        ("pump", 6.0, 8.0),
}

# Critical buildings: must never be switched off by mistake (used in Phase 5).
CRITICAL_KINDS = {"hospital", "signal", "pump"}

# One critical building per ward: (ward number, transformer number, kind, name)
CRITICAL_SITES = [
    (1, 1, "hospital", "Jayanagar General Hospital"),
    (2, 1, "signal", "Silk Board Junction Signals"),
    (3, 1, "pump", "Ward 3 Water Pumping Station"),
]

WARD_NAMES = {1: "Jayanagar", 2: "Koramangala", 3: "Indiranagar"}

TRANSFORMER_ID_BASE = 9000  # transformer meter IDs are 9001, 9002, ...


@dataclass
class House:
    """One building with a smart meter."""
    device_id: int          # number the meter uses to identify itself (fits in 2 bytes)
    label: str              # human name like "W1-T2-H07"
    ward: int
    transformer_id: int
    kind: str
    scale: float            # how big this building's usage is
    name: str = ""          # only set for critical buildings

    @property
    def critical(self) -> bool:
        return self.kind in CRITICAL_KINDS


@dataclass
class Transformer:
    """The grey box on the pole. Has its own meter measuring the total it sends out."""
    device_id: int
    label: str
    ward: int
    house_ids: list[int] = field(default_factory=list)


@dataclass
class Snapshot:
    """Everything that really happened in one 15-minute slot."""
    minute: int                                  # minutes since the simulation started
    house_kwh: dict[int, float]                  # house device_id -> units really used
    transformer_kwh: dict[int, float]            # transformer device_id -> units really sent out
    loss_fraction: dict[int, float]              # transformer device_id -> share lost in wires

    @property
    def clock(self) -> str:
        """Time of day as HH:MM."""
        m = self.minute % (24 * 60)
        return f"{m // 60:02d}:{m % 60:02d}"


@dataclass
class CityConfig:
    seed: int = 42
    wards: int = 3
    transformers_per_ward: int = 4
    houses_per_transformer: int = 15
    interval_minutes: int = 15
    noise: float = 0.12              # how wobbly each reading is (12%)
    spike_chance: float = 0.03       # chance a house switches on something big (geyser, iron)
    base_loss: float = 0.025         # 2.5% lost in wires even when lightly loaded
    extra_loss_at_full_load: float = 0.025   # up to +2.5% more when wires are busy


class City:
    """The fake city. Call `step()` to move forward 15 minutes."""

    def __init__(self, config: CityConfig | None = None):
        self.config = config or CityConfig()
        self.rng = random.Random(self.config.seed)
        self.houses: dict[int, House] = {}
        self.transformers: dict[int, Transformer] = {}
        self.minute = 0
        self._build()

    # ---------------------------------------------------------------- building
    def _build(self) -> None:
        cfg = self.config
        critical = {(w, t): (kind, name) for w, t, kind, name in CRITICAL_SITES}
        next_house_id = 1

        for w in range(1, cfg.wards + 1):
            for t in range(1, cfg.transformers_per_ward + 1):
                tid = TRANSFORMER_ID_BASE + (w - 1) * cfg.transformers_per_ward + t
                tr = Transformer(device_id=tid, label=f"W{w}-T{t}", ward=w)
                self.transformers[tid] = tr

                for h in range(1, cfg.houses_per_transformer + 1):
                    if h == 1 and (w, t) in critical:
                        kind, name = critical[(w, t)]
                    else:
                        kind, name = self._random_kind(), ""
                    _, low, high = KINDS[kind]
                    house = House(
                        device_id=next_house_id,
                        label=f"W{w}-T{t}-H{h:02d}",
                        ward=w,
                        transformer_id=tid,
                        kind=kind,
                        scale=round(self.rng.uniform(low, high), 3),
                        name=name,
                    )
                    self.houses[house.device_id] = house
                    tr.house_ids.append(house.device_id)
                    next_house_id += 1

    def _random_kind(self) -> str:
        # Bengaluru-ish mix: mostly flats and houses, a few big houses and shops.
        return self.rng.choices(
            ["flat", "house", "large_house", "shop"], weights=[45, 35, 10, 10]
        )[0]

    # ---------------------------------------------------------------- physics
    @staticmethod
    def _shape_at(profile: list[float], hour: float) -> float:
        """Smoothly blend between two hours so 7:30 pm sits between 7 pm and 8 pm."""
        i = int(hour) % 24
        j = (i + 1) % 24
        frac = hour - int(hour)
        return profile[i] * (1 - frac) + profile[j] * frac

    def _house_kw(self, house: House, hour: float) -> float:
        """Average kilowatts this house uses right now."""
        profile_name = KINDS[house.kind][0]
        kw = self._shape_at(PROFILES[profile_name], hour) * house.scale
        kw *= self.rng.gauss(1.0, self.config.noise)               # everyday wobble
        if not house.critical and self.rng.random() < self.config.spike_chance:
            kw += self.rng.uniform(0.3, 1.5)                       # geyser / iron / motor
        return max(kw, 0.0)

    def step(self) -> Snapshot:
        """Move the city forward one time slot and return what really happened."""
        cfg = self.config
        hours = cfg.interval_minutes / 60
        # use the middle of the slot, e.g. 19:07:30 for the 19:00-19:15 slot
        hour_of_day = ((self.minute + cfg.interval_minutes / 2) / 60) % 24

        house_kwh: dict[int, float] = {}
        transformer_kwh: dict[int, float] = {}
        loss_fraction: dict[int, float] = {}

        for tid, tr in self.transformers.items():
            delivered = 0.0
            capacity_kw = 0.0
            for hid in tr.house_ids:
                house = self.houses[hid]
                kwh = self._house_kw(house, hour_of_day) * hours
                house_kwh[hid] = round(kwh, 4)
                delivered += kwh
                capacity_kw += max(PROFILES[KINDS[house.kind][0]]) * house.scale

            # Line loss: wires heat up more when they carry more, so busy = more loss.
            load = min(1.0, (delivered / hours) / capacity_kw) if capacity_kw else 0.0
            loss = cfg.base_loss + cfg.extra_loss_at_full_load * load
            sent = delivered / (1 - loss)                      # transformer sends extra to cover the loss
            sent *= self.rng.gauss(1.0, 0.003)                 # transformer meter's own tiny error
            transformer_kwh[tid] = round(sent, 4)
            loss_fraction[tid] = round(loss, 4)

        snap = Snapshot(self.minute, house_kwh, transformer_kwh, loss_fraction)
        self.minute += cfg.interval_minutes
        return snap

    def run(self, slots: int) -> list[Snapshot]:
        return [self.step() for _ in range(slots)]

    def slots_per_day(self) -> int:
        return (24 * 60) // self.config.interval_minutes

    # ---------------------------------------------------------------- helpers
    def critical_houses(self) -> list[House]:
        return [h for h in self.houses.values() if h.critical]


def _print_day(seed: int = 42) -> None:
    """Show one simulated day for the first transformer, hour by hour."""
    city = City(CityConfig(seed=seed))
    # pick a transformer with only homes/shops so the daily curve is easy to see
    tr = next(t for t in city.transformers.values()
              if not any(city.houses[h].critical for h in t.house_ids))
    print(f"City: {len(city.houses)} buildings, {len(city.transformers)} transformers, seed={seed}")
    print("Critical:", ", ".join(f"{h.name} ({h.label})" for h in city.critical_houses()))
    print(f"\nTransformer {tr.label} feeds {len(tr.house_ids)} buildings\n")
    print(f"{'time':>5} | {'houses total':>12} | {'transformer':>11} | {'gap':>6} | {'gap %':>5}")
    print("-" * 52)

    day = city.run(city.slots_per_day())
    for snap in day[::4]:  # every 4th slot = once per hour
        houses = sum(snap.house_kwh[h] for h in tr.house_ids)
        sent = snap.transformer_kwh[tr.device_id]
        gap = sent - houses
        print(f"{snap.clock:>5} | {houses:12.2f} | {sent:11.2f} | {gap:6.2f} | {gap / sent * 100:4.1f}%")

    total_houses = sum(s.house_kwh[h] for s in day for h in tr.house_ids)
    total_sent = sum(s.transformer_kwh[tr.device_id] for s in day)
    print("-" * 52)
    print(f"Whole day: houses used {total_houses:.1f} units, transformer sent {total_sent:.1f} units, "
          f"lost {total_sent - total_houses:.1f} ({(total_sent - total_houses) / total_sent * 100:.1f}%)")


if __name__ == "__main__":
    _print_day()
