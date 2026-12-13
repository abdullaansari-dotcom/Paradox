"""v5: the four upgrades taken from the 'Low-Power IoT Secure Telemetry Build Plan'.

1. seal before ticket (flood can't silence a real meter) + ward-wide broken-seal watch
2. key change: new key in a sealed command, old key retired only after confirmation
3. ward keys: master used once, each gateway holds only its ward's key
4. random send delay: meters don't all talk in the same second
"""

from __future__ import annotations

from silentshield.commands.issuer import CommandIssuer
from silentshield.crypto.keys import (
    CityKeys, KeyStore, demo_master_key, derive_device_key, derive_ward_key, ratchet,
)
from silentshield.crypto.packet import (
    Action, CmdResult, Command, MsgClass, Reason, decode_command, encode_command, encode_total,
    seal_message,
)
from silentshield.devices.meter import SmartMeter
from silentshield.gateway.verify import WARD_SEAL_LIMIT, Gateway, Verdict
from silentshield.sim.runner import Simulation

MASTER = demo_master_key(42)


# ---------------------------------------------------------------- 1. flood
def test_flood_on_a_real_meters_id_does_not_silence_it():
    sim = Simulation()
    sim.run_hours(2)
    wrong = derive_device_key(demo_master_key(999), 47)
    accepted = rate_limited = 0
    for slot in range(8):
        for i in range(20):
            fake = seal_message(wrong, MsgClass.READING, 47, 500 + slot * 20 + i, encode_total(1))
            assert sim.gateway.receive(fake, sim.now).verdict is Verdict.TAG_FAIL
        sim.step()
        for d in sim.last_decisions:
            if d.device_id == 47:
                accepted += d.verdict is Verdict.ACCEPTED
                rate_limited += d.verdict is Verdict.RATE_LIMIT
    assert accepted == 8 and rate_limited == 0
    kinds = {a[2] for a in sim.gateway.log.alerts()}
    assert "SEAL_GUESSING" in kinds and "WARD_SEAL_GUESSING" in kinds


def test_guesses_spread_over_many_meters_are_caught_ward_wide():
    """5 per meter would hide from the per-meter rule; the ward counter sees them together."""
    store = KeyStore(MASTER)
    ids = list(range(1, 31))
    for d in ids:
        store.register(d)
    gw = Gateway(store, roles={d: "house" for d in ids})
    wrong = demo_master_key(999)
    alerts = []
    for n, d in enumerate(ids[:WARD_SEAL_LIMIT]):          # one guess per meter only
        fake = seal_message(derive_device_key(wrong, d), MsgClass.READING, d, 1, encode_total(1))
        dec = gw.receive(fake, now=n)
        alerts.append(dec.alert)
    assert alerts[-1] == "WARD_SEAL_GUESSING"
    assert "SEAL_GUESSING" not in alerts                   # no single meter crossed 5


def test_rainy_day_raises_no_ward_alert():
    from silentshield.net.link import LinkConfig
    sim = Simulation(link=LinkConfig.bengaluru_rain())
    sim.run_days(1)
    assert not [a for a in sim.gateway.log.alerts() if a[2] == "WARD_SEAL_GUESSING"]


# ---------------------------------------------------------------- 2. key change
def _rekey(sim: Simulation, dev: int = 47):
    issuer = CommandIssuer(sim.store)
    start, new_key = sim.gateway.begin_rekey(dev, sim.now)
    packet = issuer.issue_rekey(dev, new_key, start, sim.now)
    ack = sim.fleet.meters[dev].handle_command(packet, sim.now)
    d = sim.gateway.receive(ack, sim.now)
    issuer.on_ack(dev, d.ack)
    return start, new_key, packet, d, issuer


def test_rekey_command_round_trips_the_new_key():
    cmd = Command(Action.REKEY, expires_at=100, approver=1, new_key=bytes(range(32)), start_epoch=9)
    back = decode_command(encode_command(cmd))
    assert back.action is Action.REKEY and back.new_key == bytes(range(32)) and back.start_epoch == 9


def test_rekey_confirms_and_retires_the_stolen_key():
    sim = Simulation()
    sim.run_hours(3)
    meter = sim.fleet.meters[47]
    stolen_key, stolen_epoch = meter.flash.key, meter.flash.key_epoch
    start, _, _, d, _ = _rekey(sim)
    assert d.accepted and d.ack.result is CmdResult.DONE
    assert meter.current_epoch == start
    assert sim.store.rekey_state(47)["pending_from_epoch"] is None          # confirmed by the ACK
    # the thief's copy: old epoch -> retired; ratcheted into the new epoch -> wrong key
    old = seal_message(stolen_key, MsgClass.READING, 47, stolen_epoch * 96 + 60, encode_total(1))
    assert sim.gateway.receive(old, sim.now).verdict is Verdict.RETIRED_KEY
    k = stolen_key
    for _ in range(start - stolen_epoch):
        k = ratchet(k)
    new = seal_message(k, MsgClass.READING, 47, meter.counter + 1, encode_total(1))
    assert sim.gateway.receive(new, sim.now).verdict is Verdict.TAG_FAIL
    # the real meter keeps working with its new key
    sim.run_hours(2)
    assert all(x.accepted for x in sim.last_decisions if x.device_id == 47)


def test_rekey_lifts_a_clone_block():
    sim = Simulation()
    sim.run_hours(3)
    sim.gateway.quarantine(47, "CLONE_DETECTED", sim.now)
    _rekey(sim)
    assert 47 not in sim.gateway.quarantined


def test_rekey_does_not_lift_a_theft_block():
    sim = Simulation()
    sim.run_hours(3)
    sim.gateway.quarantine(47, "TRUST_LOW", sim.now)
    _rekey(sim)
    assert sim.gateway.quarantined.get(47) == "TRUST_LOW"


def test_resent_rekey_is_applied_once_and_old_one_is_a_replay():
    sim = Simulation()
    sim.run_hours(3)
    meter = sim.fleet.meters[47]
    start, _, packet, _, _ = _rekey(sim)
    counter_after = meter.counter
    again = meter.handle_command(packet, sim.now)              # network resends the same bytes
    assert sim.gateway.receive(again, sim.now).ack.result is CmdResult.DONE
    assert meter.current_epoch == start and meter.counter == counter_after + 1   # only the ACK used a number


def test_lost_rekey_falls_back_to_the_old_key_and_cancels():
    """The meter never got the change: its old-key messages still pass, the change is cancelled."""
    sim = Simulation()
    sim.run_hours(3)
    start, _ = sim.gateway.begin_rekey(47, sim.now)          # sent, but lost on the way
    meter = sim.fleet.meters[47]
    meter.counter = start * 96 - 1                            # the meter reaches epoch S on its own
    sim.step()
    mine = [d for d in sim.last_decisions if d.device_id == 47]
    assert mine and all(d.accepted for d in mine)
    assert sim.store.rekey_state(47)["pending_from_epoch"] is None


def test_meter_refuses_a_rekey_it_is_already_past():
    sim = Simulation()
    sim.run_hours(3)
    issuer = CommandIssuer(sim.store)
    start, new_key = sim.gateway.begin_rekey(47, sim.now)
    sim.fleet.meters[47].counter = start * 96 + 5            # meter already in epoch S
    packet = issuer.issue_rekey(47, new_key, start, sim.now)
    ack = sim.fleet.meters[47].handle_command(packet, sim.now)
    d = sim.gateway.receive(ack, sim.now)
    issuer.on_ack(47, d.ack)
    assert d.ack.result is CmdResult.REKEY_TOO_LATE
    assert sim.store.rekey_state(47)["pending_from_epoch"] is None


# ---------------------------------------------------------------- 3. ward keys
def test_each_ward_gateway_holds_only_its_ward_key():
    sim = Simulation()
    w1 = sim.gateway.wards[1].store
    ward2_meter = next(h for h, x in sim.city.houses.items() if x.ward == 2)
    assert ward2_meter not in w1                              # Ward 1 can't make Ward 2's keys
    assert w1._master == derive_ward_key(MASTER, 1)
    assert w1._master != MASTER
    assert not any(v == MASTER for v in vars(sim.store).values())   # the master isn't kept


def test_ward_keys_differ_and_meter_keys_come_from_them():
    keys = CityKeys(MASTER, {47: 1, 147: 2})
    k47, k147 = keys.register(47), keys.register(147)
    assert k47 == derive_device_key(derive_ward_key(MASTER, 1), 47)
    assert k147 == derive_device_key(derive_ward_key(MASTER, 2), 147)
    assert k47 != derive_device_key(MASTER, 47)


def test_unknown_device_has_no_key_in_city_keys():
    from silentshield.crypto.packet import Header
    keys = CityKeys(MASTER, {47: 1})
    assert keys.key_for(Header(1, MsgClass.READING, 999, 1)) is Reason.UNKNOWN_DEVICE


# ---------------------------------------------------------------- 4. send delay
def test_meters_no_longer_send_in_the_same_second():
    sim = Simulation()
    sim.run_hours(1)
    spread = sim.send_spread
    assert spread["busiest_second_without_delay"] == spread["meters"] == 192
    assert spread["busiest_second"] <= 15


def test_meter_install_from_city_keys_matches_gateway():
    sim = Simulation()
    m = SmartMeter.install(47, derive_device_key(derive_ward_key(MASTER, 1), 47))
    assert m.flash.key == sim.fleet.meters[47].flash.key


# ---------------------------------------------------------------- API (live city)
def test_live_change_key_unblocks_a_clone_and_kills_the_copied_key():
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(2)
    r = live.clone_live()
    live.tick()
    hid = r["house"]
    assert live.gateway.quarantined.get(hid) == "CLONE_DETECTED"
    ch = live.change_key(hid)
    assert ch["confirmed"] and ch["unblocked"] and ch["old_key"] != ch["new_key"]
    assert hid not in live.gateway.quarantined
    again = live.clone_retry(hid)
    assert again["verdict"] == "TAG_FAIL" and again["old_epoch_verdict"] == "RETIRED_KEY"
    live.tick()
    st = live.state()
    assert st["version"] == "v5" and not st["keys"]["master_on_gateways"]
    assert next(m for m in st["meters"] if m["id"] == hid)["key_changes"] == 1


def test_change_key_refused_for_a_meter_with_open_cover():
    import pytest
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(1)
    live.sim.fleet.meters[47].tampered = True
    with pytest.raises(PermissionError):
        live.change_key(47)


def test_unblock_after_a_long_block_catches_the_key_up():
    """Bug found live: a meter blocked for > 30 days was refused forever (EPOCH_TOO_FAR) after unblock,
    because the gateway's key copy stood still while the meter kept turning its key every day."""
    from silentshield.api.live import LiveCity
    live = LiveCity()
    live.sim.run_hours(2)
    hid = next(h for h, x in live.sim.city.houses.items() if x.ward == 1 and not x.critical)
    live.block(hid)
    live.sim.run_hours(24 * 35)                                # 35 days blocked: > 30-day look-ahead
    live.unblock(hid)
    seen = []
    for _ in range(8):                                          # 2 hours of 15-minute slots
        live.tick()
        seen += [d.verdict.value for d in live.sim.last_decisions if d.device_id == hid]
    assert seen and all(v == "ACCEPTED" for v in seen), set(seen)


def test_fake_header_cannot_drag_the_key_forward_on_unblock():
    from silentshield.crypto.keys import KeyStore
    store = KeyStore(MASTER)
    store.register(5)
    assert store.resync(5, 40, lambda key: False) is False       # seal didn't open: no move
    assert store._checkpoint[5][0] == 0


def test_unblock_clears_the_blocked_status_shown_on_screen():
    """Bug found live: after Unblock the house still showed QUARANTINED (trust verdict kept), so the
    button kept saying Unblock although its readings were accepted."""
    from silentshield.api.live import LiveCity, _house_status
    live = LiveCity()
    live.sim.run_hours(2)
    hid = next(h for h, x in live.sim.city.houses.items() if x.ward == 1 and not x.critical)
    gw = live.gateway.gateway_for(hid)
    live.block(hid)
    gw.trust.status[hid] = __import__("silentshield.gateway.trust", fromlist=["Trust"]).Trust.QUARANTINED
    assert _house_status(gw, hid) == "QUARANTINED"
    live.unblock(hid)
    assert _house_status(gw, hid) == "TRUSTED"
    live.tick()
    assert all(d.verdict.value == "ACCEPTED" for d in live.sim.last_decisions if d.device_id == hid)
