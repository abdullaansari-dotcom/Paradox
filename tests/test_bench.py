"""Phase 8 tests: the proof numbers stay true (small, fast versions of each benchmark)."""

from silentshield.bench import charts, false_alarms, sizes, speed, thieves


def test_message_sizes_are_exact():
    got = {r["message"]: r["total_bytes"] for r in sizes.measured()}
    assert got == {"READING": 16, "ALARM": 20, "COMMAND": 32, "ACK": 24}


def test_ours_is_the_smallest_design():
    rows = sizes.compare_reading()
    assert rows[0]["design"].startswith("SilentShield")
    assert all(r["bytes_per_reading"] > rows[0]["bytes_per_reading"] for r in rows[1:])
    assert rows[0]["gb_per_day_1crore"] == 15.36          # 16 B x 1 crore x 96


def test_gateway_keeps_up_with_an_area_many_times_over():
    s = speed.run(repeats=1)
    assert s["messages_per_second"] > 1_000
    assert s["headroom_x"] > 100


def test_single_thief_named_with_no_innocents():
    r = thieves._one(seed=1, n_thieves=1, fraction=0.7)
    assert r["named"] == 1 and r["flagged"] == 1 and r["innocents_hit"] == 0


def test_whole_transformer_stealing_is_still_flagged():
    r = thieves._one(seed=1, n_thieves=15, fraction=0.7)
    assert r["flagged"] == 1 and r["innocents_hit"] == 0


def test_rainy_honest_city_has_no_false_alarms():
    r = false_alarms._one(seed=2, network="rain", days=2)
    assert r["alerts"] == 0 and r["houses_not_trusted"] == 0


def test_charts_render(tmp_path):
    charts.bytes_chart(sizes.compare_reading(), tmp_path / "b.png")
    row = {"thieves": 1, "theft_fraction": 0.5, "runs": 1, "share_named": 1.0, "share_flagged": 1.0,
           "innocents_hit": 0}
    charts.collusion_chart([row], tmp_path / "c.png")
    charts.theft_size_chart([row], tmp_path / "t.png")
    assert all((tmp_path / n).stat().st_size > 10_000 for n in ("b.png", "c.png", "t.png"))
