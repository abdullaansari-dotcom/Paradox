"""Run every Phase 8 benchmark: CSVs + charts + summary.json in bench/out/.

    python -m silentshield.bench           # full run (~3 min)
    python -m silentshield.bench --quick   # one city, short runs (~30 s)
"""

from __future__ import annotations

import json
import os
import sys
import time

from silentshield.attacks.smart import creeping_blackout
from silentshield.bench import charts, false_alarms, sizes, speed, thieves
from silentshield.bench import steps as st
from silentshield.bench.common import out_dir, write_csv


def main(quick: bool = False) -> dict:
    t0 = time.perf_counter()
    seeds = (1,) if quick else (1, 2, 3)
    out = out_dir()

    st.start("bytes")
    msg_rows, cmp_rows = sizes.measured(), sizes.compare_reading()
    write_csv("bytes_per_message.csv", msg_rows)
    write_csv("bytes_vs_other_designs.csv", cmp_rows)
    charts.bytes_chart(cmp_rows, out / "bytes.png")
    reading = next(r for r in cmp_rows if r["vs_ours"] == 1.0)
    st.done("bytes", f"one reading = {reading['bytes_per_reading']} bytes; JSON over HTTPS = "
                     f"{max(r['bytes_per_reading'] for r in cmp_rows)} bytes")

    st.start("speed")
    sp = speed.run(repeats=1 if quick else 3)
    write_csv("gateway_speed.csv", [sp])
    st.done("speed", f"{sp['messages_per_second']:,} messages per second on one core "
                     f"({sp['headroom_x']:,}x what a 5,000-meter area needs)")

    st.start("big_thieves")
    col_runs = thieves.collusion(seeds=seeds)
    col = thieves.summarise(col_runs, "thieves")
    write_csv("thieves_collusion_runs.csv", col_runs)
    write_csv("thieves_collusion.csv", col)
    charts.collusion_chart(col, out / "collusion.png")
    st.done("big_thieves", "named within 5 days: " + ", ".join(
        f"{r['thieves']} thieves {r['share_named_5d']:.0%}" for r in col)
        + f"; innocents blamed {sum(r['innocents_hit'] for r in col)}")

    st.start("small_thieves")
    small_runs = thieves.collusion(seeds=seeds, counts=(1, 2, 5), fraction=0.2)   # Phase 6b: small thieves
    small = thieves.summarise(small_runs, "thieves")
    write_csv("thieves_small_collusion_runs.csv", small_runs)
    write_csv("thieves_small_collusion.csv", small)
    st.done("small_thieves", "named within 5 days: " + ", ".join(
        f"{r['thieves']} x 20% {r['share_named_5d']:.0%}" for r in small)
        + f"; innocents blamed {sum(r['innocents_hit'] for r in small)}")

    st.start("theft_size")
    size_runs = thieves.theft_size(seeds=seeds)
    size = thieves.summarise(size_runs, "theft_fraction")
    write_csv("theft_size_runs.csv", size_runs)
    write_csv("theft_size.csv", size)
    charts.theft_size_chart(size, out / "theft_size.png")
    smallest = next((r for r in size if r["share_named_5d"] >= 1.0), None)
    st.done("theft_size", (f"always named within 5 days from {smallest['theft_fraction']:.0%} hidden"
                           if smallest else "no size always named within 5 days")
            + f"; innocents blamed {sum(r['innocents_hit'] for r in size)}")

    st.start("false_alarms")
    fa_runs = false_alarms.run(seeds=(1, 2) if quick else (1, 2, 3, 4, 5), days=2 if quick else 7)
    fa = false_alarms.summarise(fa_runs)
    write_csv("false_alarms_runs.csv", fa_runs)
    write_csv("false_alarms.csv", fa)
    st.done("false_alarms", f"{sum(r['false_alerts'] for r in fa)} false alarms, "
                            f"{sum(r['innocents_not_trusted'] for r in fa)} innocents blamed in "
                            f"{sum(r['meter_days'] for r in fa):,} honest meter-days")

    st.start("blackout")
    blackout = {pace: creeping_blackout(pace) for pace in ("limit", "slow")}
    b = blackout["limit"]
    st.done("blackout", f"3 every 10 min: old fuse {b['before']['dark_share_final']:.0%} of the city dark, no alert; "
                        f"new rules caught it at {b['after']['caught_minute']} min, "
                        f"{b['after']['dark_share_final']:.0%} dark")

    st.start("save")

    summary = {"bytes_per_message": msg_rows, "bytes_vs_other_designs": cmp_rows, "gateway_speed": sp,
               "collusion": col, "small_collusion": small, "theft_size": size, "false_alarms": fa,
               "creeping_blackout": blackout,
               "watch_hours": thieves.WATCH_HOURS, "phase": "after-6b",
               "quick": quick, "seconds": round(time.perf_counter() - t0, 1)}
    (out / "summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    st.done("save", f"saved to bench/out/ in {summary['seconds']} s")
    _print(summary)
    return summary


def _print(s: dict) -> None:
    print(f"\n=== SilentShield proof numbers  (bench/out/, {s['seconds']} s) ===")
    print("\nBytes per reading (1 crore meters x 96/day):")
    for r in s["bytes_vs_other_designs"]:
        print(f"  {r['design']:<32}{r['bytes_per_reading']:>5} B {r['gb_per_day_1crore']:>9} GB/day  x{r['vs_ours']}")
    g = s["gateway_speed"]
    print(f"\nGateway: {g['messages_per_second']:,} msg/s on one laptop core "
          f"({g['microseconds_per_message']} us each, seal check {g['seal_check_microseconds']} us). "
          f"A {g['area_meters']:,}-meter area needs {g['area_needs_messages_per_second']}/s "
          f"-> {g['headroom_x']:,}x headroom, {g['area_replay_memory_mb']} MB replay memory.")
    print("\nThieves on one transformer (70% each; named within 24 h / 3 days / 5 days):")
    for r in s["collusion"]:
        print(f"  {r['thieves']:>2} thieves: named {r['share_named']:.0%} / {r['share_named_3d']:.0%} / "
              f"{r['share_named_5d']:.0%}, flagged {r['share_flagged']:.0%}, "
              f"first named {r['avg_hours_first_named'] or '-'} h, flagged {r['avg_hours_flagged'] or '-'} h, "
              f"innocents hit {r['innocents_hit']}")
    print("\nOne thief, theft size (named within 24 h / 3 days / 5 days):")
    for r in s["theft_size"]:
        print(f"  hides {r['theft_fraction']:.0%}: named {r['share_named']:.0%} / {r['share_named_3d']:.0%} / "
              f"{r['share_named_5d']:.0%}, flagged {r['share_flagged']:.0%}, "
              f"first named {r['avg_hours_first_named'] or '-'} h, innocents hit {r['innocents_hit']}")
    print("\nSmall thieves on one transformer (20% each; named within 24 h / 3 days / 5 days):")
    for r in s["small_collusion"]:
        print(f"  {r['thieves']:>2} thieves: named {r['share_named']:.0%} / {r['share_named_3d']:.0%} / "
              f"{r['share_named_5d']:.0%}, innocents hit {r['innocents_hit']}")
    print("\nFalse alarms (honest cities):")
    for r in s["false_alarms"]:
        print(f"  {r['network']:<8}{r['cities']} cities, {r['meter_days']:,} meter-days, {r['hours_judged']:,} "
              f"transformer-hours: {r['false_alerts']} false alerts, {r['innocents_not_trusted']} innocents "
              f"blamed, {r['uncertain_share']:.0%} hours UNCERTAIN")


if __name__ == "__main__":
    if os.name == "nt":
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    main(quick="--quick" in sys.argv)
