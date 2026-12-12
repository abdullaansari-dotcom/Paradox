"""Phase 1 tests: does the fake city behave like a real one?"""

from silentshield.grid.model import City, CityConfig


def one_day(seed=42):
    city = City(CityConfig(seed=seed))
    return city, city.run(city.slots_per_day())


def test_city_has_the_right_size():
    city = City()
    assert len(city.houses) == 180          # 3 wards x 4 transformers x 15 houses
    assert len(city.transformers) == 12
    assert all(len(t.house_ids) == 15 for t in city.transformers.values())


def test_one_critical_building_per_ward():
    city = City()
    kinds = sorted(h.kind for h in city.critical_houses())
    assert kinds == ["hospital", "pump", "signal"]
    assert {h.ward for h in city.critical_houses()} == {1, 2, 3}


def test_device_ids_fit_in_two_bytes():
    city = City()
    ids = list(city.houses) + list(city.transformers)
    assert len(ids) == len(set(ids))        # no two devices share an ID
    assert max(ids) < 65536


def test_same_seed_gives_same_day():
    _, day_a = one_day(seed=7)
    _, day_b = one_day(seed=7)
    assert day_a[50].house_kwh == day_b[50].house_kwh


def test_different_seed_gives_different_day():
    _, day_a = one_day(seed=7)
    _, day_b = one_day(seed=8)
    assert day_a[50].house_kwh != day_b[50].house_kwh


def test_no_negative_readings():
    _, day = one_day()
    assert all(v >= 0 for s in day for v in s.house_kwh.values())


def test_transformer_sends_a_little_more_than_houses_use():
    """The gap is line loss: normally about 2.5% to 5%, never negative."""
    city, day = one_day()
    for snap in day:
        for tid, tr in city.transformers.items():
            houses = sum(snap.house_kwh[h] for h in tr.house_ids)
            sent = snap.transformer_kwh[tid]
            gap_pct = (sent - houses) / sent * 100
            assert 1.5 < gap_pct < 6.5, f"{tr.label} at {snap.clock}: gap {gap_pct:.2f}%"


def test_evening_is_busier_than_night():
    city, day = one_day()
    homes = [h.device_id for h in city.houses.values() if h.kind in ("flat", "house", "large_house")]

    def total_at(hhmm):
        snap = next(s for s in day if s.clock == hhmm)
        return sum(snap.house_kwh[h] for h in homes)

    assert total_at("20:00") > 3 * total_at("03:00")


def test_normal_home_uses_a_realistic_amount_per_day():
    """A Bengaluru flat/house should use roughly 4 to 20 units a day."""
    city, day = one_day()
    for h in city.houses.values():
        if h.kind in ("flat", "house"):
            units = sum(s.house_kwh[h.device_id] for s in day)
            assert 3 < units < 25, f"{h.label} ({h.kind}) used {units:.1f} units"
