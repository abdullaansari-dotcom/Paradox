"""Phase 8.2: how fast is the gateway? (Python, one CPU core, our laptop)

1. Record one rainy day of real traffic (drops, duplicates, corruption, late).
2. Replay it through a FRESH gateway, timing all 7 checks + the hourly witness.
3. Separately time the AES-CCM seal check alone (the expensive part).

Then: one area gateway with 5,000 meters gets 5,000 messages per 900 s, about
6 per second. We report how many times faster than that the gateway is. (A real
gateway runs out of RADIO capacity long before CPU, so we don't claim more.)
"""

from __future__ import annotations

import time

from silentshield.crypto.keys import KeyStore, demo_master_key
from silentshield.crypto.packet import open_message
from silentshield.devices.fleet import Fleet
from silentshield.gateway.verify import SLOT_MINUTES, Gateway
from silentshield.grid.model import City
from silentshield.net.link import Link, LinkConfig

AREA_METERS = 5_000          # a realistic area gateway (data concentrator)


def _record_day(seed: int = 42) -> tuple[City, KeyStore, list[tuple[int, bytes]]]:
    city = City()
    store = KeyStore(demo_master_key(seed))
    fleet = Fleet(city, store)
    link = Link(LinkConfig.bengaluru_rain())
    traffic: list[tuple[int, bytes]] = []
    for slot in range(city.slots_per_day()):
        _, packets = fleet.step()
        for p in packets:
            link.send(p, now=slot)
        traffic += [(slot, p) for p in link.deliver(now=slot)]
    return city, store, traffic


def run(repeats: int = 3) -> dict:
    city, store, traffic = _record_day()
    best = float("inf")
    gw = None
    for _ in range(repeats):
        # identical starting state each time: fresh keystore view + fresh gateway
        fresh_store = KeyStore(demo_master_key(42))
        for dev in list(city.houses) + list(city.transformers):
            fresh_store.register(dev)
        gw = Gateway.for_city(fresh_store, city)
        t0 = time.perf_counter()
        last = -1
        for slot, p in traffic:
            if slot != last:
                if last >= 0:
                    gw.tick(last * SLOT_MINUTES)          # the hourly witness is timed too
                last = slot
            gw.receive(p, now=slot * SLOT_MINUTES)
        best = min(best, time.perf_counter() - t0)
    assert gw is not None

    sample = [p for _, p in traffic[:2000]]
    t0 = time.perf_counter()
    for p in sample:
        open_message(p, store.key_for)
    crypto_us = (time.perf_counter() - t0) / len(sample) * 1e6

    rate = len(traffic) / best
    return {
        "messages_in_day": len(traffic),
        "meters": len(city.houses) + len(city.transformers),
        "seconds_for_whole_day": round(best, 3),
        "messages_per_second": round(rate),
        "microseconds_per_message": round(best / len(traffic) * 1e6, 1),
        "seal_check_microseconds": round(crypto_us, 1),
        "area_meters": AREA_METERS,
        "area_needs_messages_per_second": round(AREA_METERS / 900, 1),
        "headroom_x": round(rate / (AREA_METERS / 900)),
        "replay_window_bytes_per_meter": round(gw.memory_bytes() / max(len(gw.windows), 1)),
        "area_replay_memory_mb": round(gw.memory_bytes() / max(len(gw.windows), 1) * AREA_METERS / 1e6, 2),
    }
