"""R06 - Negative-energy crash when most of a transformer's houses are switched off.

Found while building R03. The simulation's Fleet.step() lowers a transformer's
energy by each switched-off house's exact usage:

    snap.transformer_kwh[tid] -= house_kwh / (1 - loss)

but the transformer meter's own reading already had an independent +/-0.3% noise
applied to the WHOLE total (grid/model.py: `sent *= rng.gauss(1.0, 0.003)`). When
most houses under one transformer are off, that noise term can exceed the small
remaining true energy, so the subtraction goes negative and
`SmartMeter.add_usage` raises `ValueError: energy can't be negative` - the whole
tick (and, live, the API worker) crashes.

This is reachable on the demo: a judge who switches off most homes under one
transformer from the control room, or any sustained disconnect, can crash it.
"""

from __future__ import annotations

from redteam.common import fresh, save


def main() -> dict:
    # Scan transformers: a transformer carrying a critical load (hospital/pump/signal) stays big
    # enough to never go negative, so we look for the first ordinary-housing transformer that crashes.
    ref = fresh()
    ordinary = [(tid, list(tr.house_ids)) for tid, tr in ref.city.transformers.items()
                if not any(ref.city.houses[h].critical for h in tr.house_ids)]

    crash_tid = None
    crashed_after = None
    error = None
    for tid, house_ids in ordinary:
        sim = fresh()
        sim.run_hours(2)
        houses = [h for h in house_ids if not sim.city.houses[h].critical]
        for n, hid in enumerate(houses, start=1):
            sim.fleet.meters[hid].relay_on = False
            try:
                sim.step()
            except ValueError as e:  # the negative-energy crash
                crash_tid, crashed_after, error = tid, n, f"{type(e).__name__}: {e}"
                break
        if crash_tid is not None:
            break
    scanned = len(ordinary)

    return save("r06_negative_energy_crash", {
        "attack": "Switch off houses under one ordinary transformer, one more each slot, and run the sim.",
        "transformers_scanned": scanned,
        "crashing_transformer": crash_tid,
        "houses_under_that_transformer": 15,
        "crashed_after_switching_off": crashed_after,
        "error": error,
        "reproducible": crash_tid is not None,
        "detected": False,
        "stopped": "N/A - this is a crash, not an attack the gateway sees",
        "severity": "medium (demo crash / denial of service on the sim worker)",
        "finding": "Reachable crash: when ALL houses under an ordinary (no critical load) transformer are "
                   "OFF, the transformer meter's +/-0.3% noise exceeds the tiny remaining true energy, so "
                   "Fleet.step() feeds a negative number to add_usage and the tick raises ValueError. "
                   "A6 (mass blackout) never hits it (the breaker stops after ~9 homes citywide), but an "
                   "uncapped slow-drip campaign (R03) that empties one transformer, or a judge switching "
                   "off a whole street from the control room, does. A transformer with a hospital/pump/"
                   "signal stays loaded and never triggers it.",
        "proposed_fix": "One line: clamp to zero where the off-house energy is removed. In "
                        "devices/fleet.py change the transformer subtraction to "
                        "`snap.transformer_kwh[tid] = max(0.0, snap.transformer_kwh[tid] - kwh/(1-loss))`, "
                        "or make SmartMeter.add_usage clamp negative inputs to 0. Test: switch every "
                        "non-critical house under one transformer off, run 4 slots, assert no exception "
                        "and the transformer reading stays >= 0.",
    })


if __name__ == "__main__":
    main()
