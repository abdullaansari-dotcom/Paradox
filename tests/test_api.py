"""Phase 9 tests: the UI's window into the live city.

TestClient pretends to be a browser. autostart=False means the city only moves
when the test says POST /sim/step, so every run is exactly repeatable.
"""

import pytest
from fastapi.testclient import TestClient

from silentshield.api.app import create_app

HOSPITAL, HOME, THIEF = 1, 47, 17


@pytest.fixture
def client():
    with TestClient(create_app(autostart=False)) as c:
        yield c


def test_state_lists_the_whole_city(client):
    s = client.get("/state").json()
    houses = [m for m in s["meters"] if m["role"] == "house"]
    transformers = [m for m in s["meters"] if m["role"] == "transformer"]
    assert len(houses) == 180 and len(transformers) == 12
    assert [w["name"] for w in s["wards"]] == ["Jayanagar", "Koramangala", "Indiranagar"]
    assert all(m["trust"] == 100 and m["status"] == "TRUSTED" for m in houses)
    assert s["slot"] == 0 and s["clock"] == "00:00"


def test_step_moves_time_and_logs_accepted_readings(client):
    tick = client.post("/sim/step").json()
    assert tick["type"] == "tick" and tick["slot"] == 1 and tick["clock"] == "00:15"
    assert tick["verdicts"] == {"ACCEPTED": 192}            # 180 houses + 12 transformers
    events = client.get("/events?limit=5").json()
    assert len(events) == 5 and all(e["reason"] == "ACCEPTED" for e in events)
    assert client.get(f"/events?device={HOME}").json()[0]["device_id"] == HOME


def test_websocket_says_hello_then_streams_ticks(client):
    with client.websocket_connect("/live") as ws:
        hello = ws.receive_json()
        assert hello["type"] == "hello" and len(hello["state"]["meters"]) == 192
        client.post("/sim/step")
        tick = ws.receive_json()
        assert tick["type"] == "tick" and tick["verdicts"]["ACCEPTED"] == 192


def test_lab_attack_returns_a_card_and_is_broadcast(client):
    with client.websocket_connect("/live") as ws:
        ws.receive_json()                                    # hello
        card = client.post("/attack/a2").json()
        assert card["code"] == "A2" and card["stopped"] and card["reasons"] == {"TAG_FAIL": 1}
        assert ws.receive_json() == {"type": "attack", "card": card}
    assert client.post("/attack/A99").status_code == 404


def test_off_command_round_trip_via_ack(client):
    client.post("/sim/step")
    r = client.post("/command", json={"device_id": HOME, "action": "OFF"}).json()
    assert r["gate"] == "SEND" and r["status"] == "DONE"       # the sealed ACK came back and was verified
    home = next(m for m in client.get("/state").json()["meters"] if m["id"] == HOME)
    assert home["relay_on"] is False and home["truth"]["relay_on"] is False


def test_stop_and_wait_during_outage_then_expired(client):
    client.post("/sim/step")
    client.post("/link/outage", json={"down": True})
    r = client.post("/command", json={"device_id": HOME, "action": "OFF"}).json()
    assert r["reached_meter"] is False and r["status"] == "WAITING_FOR_ACK"
    # Stop-and-Wait: one command in flight per meter
    assert client.post("/command", json={"device_id": HOME, "action": "ON"}).status_code == 409
    client.post("/link/outage", json={"down": False})
    client.post("/sim/step")                                   # resend arrives 15 min late
    s = client.get("/state").json()
    assert s["commands"]["results"][str(HOME)] == "EXPIRED"    # 10-minute validity: refused, power stays on
    assert next(m for m in s["meters"] if m["id"] == HOME)["truth"]["relay_on"] is True


def test_hospital_off_needs_two_different_operators(client):
    client.post("/sim/step")
    r = client.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 1}).json()
    assert r["status"] == "NEEDS_SECOND_KEY"
    same = client.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 1,
                                         "confirm": True}).json()
    assert same["status"] == "BAD_CONFIRM"                     # the same person can't be both keys
    client.post("/sim/step")   # 15 min later: Jayanagar's breaker allows only 3 OFFs per 10 min (5% of 60 homes)
    client.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 1})
    r = client.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 2,
                                      "confirm": True}).json()
    assert r["status"] == "DONE"
    hosp = next(m for m in client.get("/state").json()["meters"] if m["id"] == HOSPITAL)
    assert hosp["relay_on"] is False


def test_mass_off_trips_the_breaker_until_supervisor_release(client):
    client.post("/sim/step")
    meters = client.get("/state").json()["meters"]
    ward1 = [m["id"] for m in meters if m["role"] == "house" and m["ward"] == 1 and not m["critical"]][:28]
    ward2 = next(m["id"] for m in meters if m["role"] == "house" and m["ward"] == 2 and not m["critical"])
    gates = [client.post("/command", json={"device_id": h, "action": "OFF"}).json()["gate"] for h in ward1]
    assert gates.count("SEND") == 3 and gates.count("HELD") == 25      # 5% of Jayanagar's 60 homes
    s = client.get("/state").json()
    assert s["breaker"]["tripped"] and s["breaker"]["held"] == 25 and s["breaker"]["tripped_wards"] == [1]
    assert any(a["kind"] == "MASS_DISCONNECT_BLOCKED" for a in s["alerts"])
    # Koramangala's gateway has its own breaker: a hacked attack on Ward 1 doesn't freeze Ward 2
    assert client.post("/command", json={"device_id": ward2, "action": "OFF"}).json()["gate"] == "SEND"
    assert client.post("/breaker/release").json() == {"released": 25}


def test_three_gateways_one_per_ward(client):
    gws = client.get("/state").json()["gateways"]
    assert [(g["ward"], g["name"], g["devices"], g["up"]) for g in gws] == [
        (1, "Jayanagar", 64, True), (2, "Koramangala", 64, True), (3, "Indiranagar", 64, True)]


def test_dead_gateway_only_blinds_its_own_ward_and_heals(client):
    client.post("/sim/step?n=192")                                      # 2 normal days
    assert client.post("/gateway/2", json={"up": False}).json()["up"] is False
    tick = client.post("/sim/step").json()
    assert tick["verdicts"] == {"ACCEPTED": 128, "NO_GATEWAY": 64}     # wards 1 and 3 untouched
    assert [a["kind"] for a in client.get("/alerts").json()] == ["GATEWAY_DOWN"]
    client.post("/sim/step?n=24")                                       # 6 hours dark
    client.post("/gateway/2", json={"up": True})
    tick = client.post("/sim/step").json()
    assert tick["verdicts"] == {"ACCEPTED": 192}                        # running totals: nothing lost
    client.post("/sim/step?n=96")                                       # a day later: no false theft alarms
    kinds = {a["kind"] for a in client.get("/alerts").json()}
    assert kinds == {"GATEWAY_DOWN"}
    assert client.post("/gateway/9", json={"up": False}).status_code == 404


def test_outage_blocks_commands_and_readings_then_heals(client):
    client.post("/sim/step")
    client.post("/link/outage", json={"down": True})
    tick = client.post("/sim/step").json()
    assert tick["verdicts"] == {} and tick["link"]["outage"] is True
    client.post("/link/outage", json={"down": False})
    tick = client.post("/sim/step").json()
    assert tick["verdicts"]["ACCEPTED"] >= 180
    assert client.get("/alerts").json() == []                # a blackout is not an attack


def test_live_thief_is_quarantined_on_the_map(client):
    client.post("/sim/step?n=192")                           # 2 days: the gateway learns normal life
    client.post("/live/steal", json={"house_id": THIEF, "fraction": 0.7})
    client.post("/sim/step?n=96")
    thief = next(m for m in client.get("/state").json()["meters"] if m["id"] == THIEF)
    assert thief["status"] == "QUARANTINED" and thief["quarantine_reason"] == "TRUST_LOW"
    assert thief["truth"]["hides"] == 0.7


def test_live_cover_open_quarantines(client):
    client.post("/sim/step")
    assert client.post(f"/live/cover/{HOME}").json()["alarm_sent"] is True
    client.post("/sim/step")
    home = next(m for m in client.get("/state").json()["meters"] if m["id"] == HOME)
    assert home["status"] == "QUARANTINED" and home["quarantine_reason"] == "COVER_OPEN"


def test_bad_inputs_are_refused(client):
    assert client.post("/command", json={"device_id": 9999, "action": "OFF"}).status_code == 404
    assert client.post("/command", json={"device_id": HOME, "action": "EXPLODE"}).status_code == 422
    assert client.post("/live/steal", json={"house_id": HOME, "fraction": 2}).status_code == 422
    assert client.post("/link/weather", json={"weather": "snow"}).status_code == 422
    assert client.post("/sim/speed", json={"slots_per_second": 1000}).status_code == 422


def test_speed_weather_and_reset(client):
    assert client.post("/sim/speed", json={"slots_per_second": 4}).json()["sim_minutes_per_second"] == 60
    assert client.post("/link/weather", json={"weather": "rain"}).json() == {"weather": "rain"}
    client.post("/sim/step?n=3")
    client.post("/sim/reset")
    s = client.get("/state").json()
    assert s["slot"] == 0 and s["link"]["weather"] == "rain"


def test_bench_serves_summary_and_charts(client):
    r = client.get("/bench")
    if r.status_code == 404:
        pytest.skip("bench not run yet")
    body = r.json()
    assert body["summary"]["bytes_per_message"][0]["total_bytes"] == 16
    assert client.get(body["charts"]["bytes"]).status_code == 200


def test_jump_ahead_reports_every_ticks_verdicts(client):
    # "+1 day" in the UI: the merged message must carry ALL accepted messages, not just the last tick's
    r = client.post("/sim/step?n=8").json()
    assert sum(r["verdicts"].values()) > 192 * 7


def test_clock_holds_while_hospital_waits_for_second_key():
    """Judge bug B1: at live speed the 10-minute two-person window is ~0.3 real seconds.

    While a critical OFF waits for its second officer, the live ticker holds the
    city clock (up to SECOND_KEY_HOLD_S real seconds) so a person can approve.
    """
    import asyncio

    from silentshield.api import app as app_mod

    application = create_app(autostart=False)
    hub = application.state.hub
    with TestClient(application) as c:
        c.post("/sim/step")
        assert c.get("/state").json()["second_key_wait"] == []
        c.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 1})
        wait = c.get("/state").json()["second_key_wait"]
        assert [w["device_id"] for w in wait] == [HOSPITAL]

        async def check() -> tuple[bool, bool]:
            held = hub.holding()
            hub.hold_since = asyncio.get_running_loop().time() - app_mod.SECOND_KEY_HOLD_S - 1
            return held, hub.holding()

        held, after_cap = asyncio.run(check())
        assert held is True and after_cap is False          # holds, but never forever
        r = c.post("/command", json={"device_id": HOSPITAL, "action": "OFF", "approver": 2,
                                     "confirm": True}).json()
        assert r["status"] == "DONE"                         # clock didn't move: second key in time
        assert c.get("/state").json()["second_key_wait"] == []


def test_whole_street_switched_off_does_not_crash():
    """Red-team R06: every house under one ordinary transformer OFF -> energy never negative."""
    from silentshield.api.live import LiveCity

    live = LiveCity()
    t = next(t for t in live.sim.city.transformers.values()
             if not any(live.sim.city.houses[h].critical for h in t.house_ids))
    for hid in t.house_ids:
        live.sim.fleet.meters[hid].relay_on = False
    for _ in range(8):
        live.tick()                                          # used to raise ValueError
    assert live.sim.fleet.meters[t.device_id].total_wh >= 0


def test_rerun_measurements_button_runs_in_background_and_reports_progress():
    """POST /bench/run starts the bench in another process; /bench/status shows progress."""
    import sys
    import time

    application = create_app(autostart=False)
    hub = application.state.hub
    # stand-in for the real bench (minutes long): prints the same progress lines, writes nothing
    from silentshield.bench.steps import STEPS
    script = "; ".join(f"print('STEP {k} start'); print('STEP {k} done | result {k}')" for k, _, _ in STEPS)
    hub.bench.cmd = [sys.executable, "-c", script]
    with TestClient(application) as c:
        assert c.post("/bench/run").json()["running"] is True
        assert c.post("/bench/run").status_code in (200, 409)       # never two runs at once
        for _ in range(100):
            st = c.get("/bench/status").json()
            if not st["running"]:
                break
            time.sleep(0.05)
        assert st["ok"] is True and st["steps_done"] == st["steps_total"] == len(STEPS)
        assert all(x["state"] == "done" and x["result"] == f"result {x['key']}" for x in st["steps"])
        assert all(x["title"] and x["what"] for x in st["steps"])            # plain words for every step


def test_bench_serves_the_frozen_before_6b_baseline(client):
    from silentshield.api.app import BASELINE_DIR, BENCH_DIR
    body = client.get("/bench").json()
    assert body["baseline"] is not None and "collusion" in body["baseline"]
    assert BASELINE_DIR != BENCH_DIR                                   # the bench never writes there


def test_cases_endpoint_and_skip_summary(client):
    assert client.get("/cases").json() == []
    r = client.post("/sim/step?n=8").json()
    assert r["skipped"]["slots"] == 8
    assert r["skipped"]["after"]["innocents_blamed"] == 0
    assert "cases" in client.get("/state").json()


def test_slow_thieves_demo_endpoints(client):
    """Proof tab demo: 5 ordinary homes on one street hide 20%; the graph data comes back."""
    v = client.post("/demo/slow-thieves", json={}).json()
    assert v["active"] and v["thieves"] == 5 and v["fraction"] == 0.2
    assert sum(h["rigged"] for h in v["homes"]) == 5
    assert not any(h["rigged"] and h["critical"] for h in v["homes"])
    client.post("/sim/step?n=192")                                    # 2 days
    v = client.get("/demo/slow-thieves").json()
    assert v["diary"] and "homes" in v["diary"][-1] and v["innocents_blamed"] == 0
    v = client.post("/demo/slow-thieves/stop").json()
    assert not v["active"]


def test_clone_endpoint(client):
    r = client.get("/demo/clone?order=late").json()
    assert r["quarantined"] and r["clone_caught"]
    assert client.get("/demo/clone?order=nope").status_code == 404



def _blocked_street(n: int = 5):
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(2)
    homes = [h for h in live.sim.city.transformers[LiveCity.DEMO_TRANSFORMER].house_ids
             if not live.sim.city.houses[h].critical][:n]
    for h in homes:
        live.gateway.quarantine(h, "TEST", live.sim.now)
    return live, homes


def _verdicts(live, homes):
    return {d.device_id: d.verdict.value for d in live.sim.last_decisions if d.device_id in homes}


def test_switching_off_blocked_meters_stops_their_rejections():
    """Phase 13e: the operator switches off blocked meters WITHIN the blackout rules: 3 per ward now,
    the rest after the 10-minute window, and the breaker never trips. Once a meter's ACK is verified,
    its readings are DISCONNECTED (ignored), not counted as rejections."""
    live, homes = _blocked_street(5)
    r = live.switch_off_caught()
    assert len(r["sent"]) == 3 and len(r["waiting"]) == 2
    assert not live.gateway.breaker.tripped
    assert set(r["sent"]) <= live.gateway.switched_off              # ACKs from blocked meters were verified
    live.tick()                                                      # 15 city minutes: the window is free again
    v = _verdicts(live, homes)
    assert all(v[h] == ("DISCONNECTED" if h in r["sent"] else "QUARANTINED") for h in homes)
    r2 = live.switch_off_caught()
    assert sorted(r2["sent"]) == sorted(r["waiting"]) and r2["waiting"] == []
    live.tick()
    assert set(_verdicts(live, homes).values()) == {"DISCONNECTED"}
    totals = live.gateway.log.reason_counts()
    assert totals.get("DISCONNECTED", 0) >= 5


def test_held_off_is_resent_fresh_after_supervisor_release():
    """A 4th OFF in 10 minutes is HELD (not in flight). The supervisor's release sends a fresh order."""
    from silentshield.crypto.packet import Action
    live, homes = _blocked_street(4)
    gates = [live.command(h, Action.OFF)["gate"] for h in homes]
    assert gates == ["SEND", "SEND", "SEND", "HELD"]
    assert homes[3] not in live.issuer.outstanding
    assert live.release_held()["released"] == 1
    assert not live.sim.fleet.meters[homes[3]].relay_on and homes[3] in live.gateway.switched_off


def test_live_clone_is_caught_when_the_real_meter_speaks():
    """The clone's message is accepted for now; the real meter's message with the same number blocks it."""
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(2)
    r = live.clone_live()
    assert r["verdict"] == "ACCEPTED"
    live.tick()
    assert live.gateway.quarantined.get(r["house"]) == "CLONE_DETECTED"
    assert any(a[2] == "CLONE_DETECTED" for a in live.gateway.log.alerts())
    assert live.switch_off_caught([r["house"]])["sent"] == [r["house"]]


def test_attack_lab_summary_is_small_and_complete():
    """The closing slide's attack list: every lab card, each with who stopped it."""
    from silentshield.api.demo_prep import attack_lab
    from silentshield.attacks.lab import ATTACKS
    rows = attack_lab()
    assert [r["code"] for r in rows] == list(ATTACKS)
    assert all(r["stopped"] for r in rows)
    assert all(r["stop_reason"] for r in rows)


def test_operator_can_block_any_ordinary_home_but_not_a_hospital():
    from silentshield.api.live import LiveCity
    from silentshield.gateway.verify import Verdict
    import pytest
    live = LiveCity()
    live.sim.run_hours(2)
    houses = live.sim.city.houses
    picks = [next(h for h, x in houses.items() if x.ward == w and not x.critical) for w in (1, 2, 3)]
    for h in picks:                                            # one home in every ward
        assert live.block(h)["blocked"]
    live.tick()
    assert all(live.gateway.quarantined[h] == "OPERATOR" for h in picks)
    seen = _verdicts(live, set(picks))
    assert all(seen.get(h) == Verdict.QUARANTINED.value for h in picks)     # their readings are refused
    hospital = next(h for h, x in houses.items() if x.critical)
    with pytest.raises(PermissionError):
        live.block(hospital)
    assert hospital not in live.gateway.quarantined
    assert live.switch_off_caught(picks)["sent"] == picks     # 1 per ward: inside the limits
    live.unblock(picks[0])
    assert picks[0] not in live.gateway.quarantined


def test_blocking_many_homes_in_one_ward_still_switches_off_3_per_10_minutes():
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(2)
    ward1 = [h for h, x in live.sim.city.houses.items() if x.ward == 1 and not x.critical][:5]
    for h in ward1:
        live.block(h)
    r = live.switch_off_caught(ward1)
    assert len(r["sent"]) == 3 and len(r["waiting"]) == 2
    assert not live.gateway.wards[1].breaker.tripped
