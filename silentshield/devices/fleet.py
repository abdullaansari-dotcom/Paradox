"""Phase 3: all the meters in the city, installed and running together.

`Fleet` installs one SmartMeter per house and one per transformer, loading
each with its keys from the gateway's KeyStore (like a technician fitting
meters). Each `step()` feeds the city's real usage into the meters and
returns every sealed message they send.

If a house's relay is switched OFF (Phase 5), no energy flows to it, so the
transformer also sends that much less (plus the line loss it would have had).
"""

from __future__ import annotations

from silentshield.crypto.keys import KeyStore
from silentshield.devices.meter import SmartMeter
from silentshield.grid.model import City, Snapshot


class Fleet:
    def __init__(self, city: City, store: KeyStore):
        self.city = city
        self.meters: dict[int, SmartMeter] = {}
        self.hooks: dict[int, float] = {}       # THEFT knob: transformer id -> kW drawn by an unmetered hook
        for hid, house in city.houses.items():
            self.meters[hid] = SmartMeter.install(
                hid, store.register(hid), role="house",
                command_key=store.command_key(hid), critical=house.critical)
        for tid in city.transformers:
            self.meters[tid] = SmartMeter.install(tid, store.register(tid), role="transformer")

    def step(self) -> tuple[Snapshot, list[bytes]]:
        """Advance the city 15 minutes; every working meter reports its running total."""
        snap = self.city.step()
        for hid, kwh in snap.house_kwh.items():
            meter = self.meters[hid]
            if not meter.relay_on:
                # switched off: the house draws nothing, so the transformer sends less too
                tid = self.city.houses[hid].transformer_id
                snap.transformer_kwh[tid] -= kwh / (1 - snap.loss_fraction[tid])
                snap.house_kwh[hid] = 0.0
            meter.add_usage(snap.house_kwh[hid])
        hours = self.city.config.interval_minutes / 60
        for tid, kw in self.hooks.items():
            # an illegal wire on the line: the transformer sends this energy, but no meter sees it
            snap.transformer_kwh[tid] += kw * hours / (1 - snap.loss_fraction[tid])
        for tid, kwh in snap.transformer_kwh.items():
            # a whole street switched off can leave a tiny negative rounding error: clamp at 0
            snap.transformer_kwh[tid] = max(0.0, kwh)
            self.meters[tid].add_usage(snap.transformer_kwh[tid])

        packets = [p for m in self.meters.values() if (p := m.report()) is not None]
        return snap, packets
