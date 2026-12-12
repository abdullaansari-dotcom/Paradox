"""Shared helpers for the red-team measurement scripts.

Scope: our OWN SilentShield simulation only, in-process. Nothing here touches
the network or the demo servers on :8000 / :5173. Each script builds a fresh
``Simulation``, warms it up, runs a known test input at a known slot, and
records what the gateway decided. Results go to docs/redteam/results/<name>.json.

Run from the repo root, e.g.:
    .venv\\Scripts\\python -m redteam.r01_cross_id_seal_guessing
"""

from __future__ import annotations

import json
import sys
from collections import Counter
from pathlib import Path
from typing import Callable, Iterable

from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "docs" / "redteam" / "results"

THIEF = 17        # house on transformer 9002 (W1-T2)
VICTIM = 47
HOSPITAL = 1
T_THIEF = 9002


def fresh(rain: bool = False, seed: int = 42) -> Simulation:
    cfg = LinkConfig.bengaluru_rain() if rain else LinkConfig.perfect()
    return Simulation(link=cfg, master_seed=seed)


def feed(sim: Simulation, before: Iterable[bytes] = (), after: Iterable[bytes] = (),
         drop: Callable[[bytes], bool] | None = None) -> list:
    """Advance one 15-minute slot. The test input may place packets on the air
    before or after the honest readings, and may remove chosen honest packets
    (``drop``) to model jamming. Returns the gateway Decisions, in order."""
    _, packets = sim.fleet.step()
    for p in packets:
        sim.link.send(p, now=sim.slot)
    honest = sim.link.deliver(now=sim.slot)
    if drop is not None:
        honest = [p for p in honest if not drop(p)]
    stream = list(before) + honest + list(after)
    sim.last_decisions = [sim.gateway.receive(p, now=sim.now) for p in stream]
    reports = sim.gateway.tick(sim.now)
    sim.reports.extend(reports)
    sim.slot += 1
    return sim.last_decisions


def device_of(packet: bytes) -> int:
    return int.from_bytes(packet[2:4], "big")


def alerts_since(sim: Simulation, t0: float) -> list[dict]:
    return [{"t": t, "min_after_start": round(t - t0, 1), "device": dev, "kind": kind, "detail": detail}
            for t, dev, kind, detail in sim.gateway.log.alerts() if t >= t0]


def reasons_for(sim: Simulation, device: int, t0: float) -> dict:
    return dict(Counter(r[3] for r in sim.gateway.log.for_device(device) if r[0] >= t0))


def status_counts(reports, tid: int | None = None, from_hour: int = 0) -> dict:
    return dict(Counter(r.status for r in reports
                        if r.hour >= from_hour and (tid is None or r.transformer_id == tid)))


def innocents_hit(sim: Simulation, guilty: set[int]) -> list[int]:
    gw = sim.gateway
    bad = {h for h, s in gw.trust.status.items() if s.value != "TRUSTED"}
    bad |= set(gw.quarantined)
    return sorted(h for h in bad if h not in guilty and h in sim.city.houses)


def save(name: str, result: dict) -> dict:
    RESULTS.mkdir(parents=True, exist_ok=True)
    (RESULTS / f"{name}.json").write_text(json.dumps(result, indent=2, default=str), encoding="utf-8")
    if sys.platform == "win32":
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    print(json.dumps(result, indent=2, default=str))
    return result
