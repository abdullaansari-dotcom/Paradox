"""National emergency: only 3 of 3 officials' signatures can black out the whole city."""

from silentshield.api.live import LiveCity
from silentshield.commands.emergency import OFFICIALS, EmergencyVerifier, Officials, Order


def _city() -> LiveCity:
    live = LiveCity()
    live.sim.run_hours(2)
    return live


def _sign_all(live: LiveCity, who=OFFICIALS) -> None:
    live.emergency_new()
    for o in who:
        live.emergency_sign(o)


def _dark(live: LiveCity) -> tuple[int, int, int]:
    """(ordinary homes OFF, ordinary homes, critical buildings OFF), as the gateways learned from verified ACKs."""
    off = live.gateway.switched_off
    houses = live.sim.city.houses
    ordinary = [h for h, x in houses.items() if not x.critical]
    return (sum(1 for h in ordinary if h in off), len(ordinary),
            sum(1 for h, x in houses.items() if x.critical and h in off))


def test_three_signatures_black_out_every_ward_but_hospitals_stay_on():
    live = _city()
    _sign_all(live)
    r = live.emergency_execute()
    assert r["last"]["ok"] and all(w["reason"] == "VERIFIED_3_OF_3" for w in r["last"]["wards"])
    off, ordinary, critical_off = _dark(live)
    assert off == ordinary                      # every ordinary home really switched off (verified ACKs)
    assert critical_off == 0                    # hospitals, signals, pumps stay ON
    assert all(not live.sim.fleet.meters[h].relay_on for h, x in live.sim.city.houses.items() if not x.critical)
    assert any(a[2] == "NATIONAL_EMERGENCY" for a in live.gateway.log.alerts())
    for _ in range(8):                          # the city keeps running while dark: no crash
        live.tick()


def test_two_signatures_are_refused_then_the_third_completes_it():
    live = _city()
    _sign_all(live, OFFICIALS[:2])
    r = live.emergency_execute()
    assert not r["last"]["ok"]
    assert all(w["reason"] == "MISSING_SIGNATURE:HOME_MINISTER" for w in r["last"]["wards"])
    assert _dark(live)[0] == 0
    live.emergency_sign("HOME_MINISTER")
    assert live.emergency_execute()["last"]["ok"]


def test_forged_signature_and_reused_order_are_refused():
    live = _city()
    _sign_all(live)
    r = live.emergency_execute(forge="HOME_MINISTER")       # hacked control room fakes one key
    assert not r["last"]["ok"] and r["last"]["wards"][0]["reason"] == "BAD_SIGNATURE:HOME_MINISTER"
    assert _dark(live)[0] == 0
    assert live.emergency_execute()["last"]["ok"]           # the genuine signatures still work
    live.emergency_lift()
    r = live.emergency_execute(replay=True)                 # the same order again
    assert not r["last"]["ok"] and r["last"]["wards"][0]["reason"] == "ORDER_REUSED"


def test_expired_order_is_refused():
    off = Officials()
    v = EmergencyVerifier(off.public_keys())
    order = Order(1, (1, 2, 3), issued_at=0, expires_at=5)
    sigs = {o: off.sign(o, order) for o in OFFICIALS}
    assert v.check(order, sigs, 1, now=6) == (False, "ORDER_EXPIRED")
    assert v.check(order, sigs, 1, now=4) == (True, "VERIFIED_3_OF_3")


def test_signature_cannot_be_moved_to_a_different_order():
    off = Officials()
    v = EmergencyVerifier(off.public_keys())
    a, b = Order(1, (1, 2, 3), 0, 5), Order(2, (1, 2, 3), 0, 5)
    sigs = {o: off.sign(o, a) for o in OFFICIALS}
    assert v.check(b, sigs, 1, now=1)[1].startswith("BAD_SIGNATURE")


def test_lift_brings_power_back_in_batches():
    live = _city()
    _sign_all(live)
    live.emergency_execute()
    dark_before = _dark(live)[0]
    live.emergency_lift()
    first = dark_before - _dark(live)[0]
    assert 0 < first <= sum(g.breaker.on_batch for g in live.gateway.wards.values())   # staggered, not all at once
    for _ in range(40):
        live.tick()
    assert _dark(live)[0] == 0 and live.restoring == []


def test_emergency_endpoints():
    from fastapi.testclient import TestClient
    from silentshield.api.app import create_app
    with TestClient(create_app(autostart=False)) as c:
        assert c.post("/emergency/execute").status_code == 404           # no order yet
        c.post("/emergency/order")
        assert c.post("/emergency/sign/NOBODY").status_code == 404
        for o in OFFICIALS[:2]:
            c.post(f"/emergency/sign/{o}")
        assert c.post("/emergency/execute").json()["last"]["ok"] is False
        c.post("/emergency/sign/HOME_MINISTER")
        r = c.post("/emergency/execute").json()
        assert r["last"]["ok"] is True and r["dark_by_order"] > 0
        assert c.post("/emergency/lift").json()["restoring"] >= 0
        assert "emergency" in c.get("/state").json()


def test_blackout_opens_no_false_theft_case_or_alert():
    """After a national emergency the streets are almost empty (only hospitals, pumps, signals):
    the witness must not invent missing energy there."""
    live = LiveCity()
    live.sim.run_days(4)                                      # the loss model and habits have learned
    cases_before = {c["transformer_id"] for c in live.cases() if c["open"]}
    alerts_before = len(live.gateway.log.alerts())
    _sign_all(live)
    live.emergency_execute()
    for _ in range(4 * 96):                                   # 4 dark days
        live.tick()
    new_cases = {c["transformer_id"] for c in live.cases() if c["open"]} - cases_before
    new_alerts = [a[2] for a in live.gateway.log.alerts()[alerts_before:]]
    assert new_cases == set()
    assert new_alerts == ["NATIONAL_EMERGENCY"]


def test_valid_emergency_order_can_never_switch_off_a_critical_building():
    """Executive rule: hospitals, water pumps and signals stay ON. The GATEWAY enforces it, so even a
    hacked control room holding a genuine 3-of-3 order can't darken them."""
    live = _city()
    _sign_all(live)
    r = live.emergency_execute(sneak_critical=True)
    assert r["last"]["ok"]                                        # the genuine order still blacks out homes
    critical = [h for h, x in live.sim.city.houses.items() if x.critical]
    refused = [n for w in r["last"]["wards"] for n in w["critical_refused"]]
    assert len(refused) == len(critical)                          # every attempt refused at its gateway
    for _ in range(4):
        live.tick()
    assert all(h not in live.gateway.switched_off for h in critical)
    assert all(live.sim.fleet.meters[h].relay_on for h in critical)
    assert sum(a[2] == "EMERGENCY_CRITICAL_REFUSED" for a in live.gateway.log.alerts()) == len(critical)


def test_gateway_refuses_emergency_off_to_critical_even_when_called_directly():
    from silentshield.gateway.breaker import Gate
    live = _city()
    hospital = next(h for h, x in live.sim.city.houses.items() if x.kind == "hospital")
    g = live.gateway.gateway_for(hospital)
    assert g.send_emergency_off(hospital, b"x" * 32, live.sim.now) is Gate.REFUSED
    assert any(e["device_id"] == hospital and e["reason"] == "CMD_REFUSED" for e in g.log.events_since(0, 10_000))


def test_verified_counter_stops_growing_from_dark_homes():
    """During a blackout the switched-off meters still send sealed 'still off' readings; they are
    counted apart, so 'Verified' only grows with the critical buildings that are still ON."""
    live = _city()
    _sign_all(live)
    live.emergency_execute()
    for _ in range(3):
        live.tick()                                            # let every OFF be confirmed by its ACK
    critical = sum(1 for x in live.sim.city.houses.values() if x.critical)
    msg = live.tick()
    feeders = len(live.sim.city.transformers)                  # transformer meters: still live (they feed the hospital)
    assert msg["verdicts"].get("ACCEPTED", 0) <= critical + feeders + 3   # was ~192 per slot before the fix
    assert msg["verdicts"].get("OFF_REPORT", 0) >= 150         # the dark homes, counted apart
    rc = live.state()["reason_counts"]
    assert rc["OFF_REPORT"] == live.off_reports and rc["ACCEPTED"] > 0
