"""Phase 5 tests: ON/OFF commands that can't be abused."""

import pytest

from silentshield.commands.issuer import ACK_TIMEOUT_MIN, MAX_TRIES, CommandIssuer, Status
from silentshield.crypto.keys import KeyStore, demo_master_key, derive_command_key
from silentshield.crypto.packet import (
    Action, CmdResult, Command, MsgClass, decode_ack, encode_command, open_message, packet_size,
    seal_message,
)
from silentshield.devices.fleet import Fleet
from silentshield.devices.meter import SmartMeter
from silentshield.gateway.breaker import Gate
from silentshield.gateway.verify import Gateway
from silentshield.grid.model import City


@pytest.fixture
def store():
    return KeyStore(demo_master_key(seed=42))


def install(store, dev=47, critical=False):
    return SmartMeter.install(dev, store.register(dev), command_key=store.command_key(dev),
                              critical=critical)


@pytest.fixture
def meter(store):
    return install(store)


@pytest.fixture
def city_hall(store):
    return CommandIssuer(store)


def ack_of(store, ack_packet):
    opened = open_message(ack_packet, store.key_for)
    assert opened.ok and opened.header.msg_class is MsgClass.ACK
    return decode_ack(opened.payload)


def run(store, meter, packet, now=0):
    """Deliver a command to the meter and read its sealed ACK."""
    ack_packet = meter.handle_command(packet, now)
    assert ack_packet is not None, "meter ignored a genuine command"
    return ack_of(store, ack_packet)


# ------------------------------------------------------------------ sizes
def test_command_and_ack_sizes():
    assert packet_size(MsgClass.COMMAND, 8) == 32          # biggest seal for the riskiest message
    assert packet_size(MsgClass.ACK, 8) == 24


# ------------------------------------------------------------------ normal use
def test_valid_off_then_on(store, meter, city_hall):
    ack = run(store, meter, city_hall.issue(47, Action.OFF, now=0), now=0)
    assert ack.result is CmdResult.DONE and not ack.relay_on and not meter.relay_on
    city_hall.on_ack(47, ack)
    ack = run(store, meter, city_hall.issue(47, Action.ON, now=5), now=5)
    assert ack.result is CmdResult.DONE and meter.relay_on


def test_switched_off_house_uses_no_energy(store, meter, city_hall):
    run(store, meter, city_hall.issue(47, Action.OFF, now=0))
    meter.add_usage(5.0)
    assert meter.total_wh == 0


# ------------------------------------------------------------------ attacks on commands
def test_replayed_old_command_is_refused(store, meter, city_hall):
    """Hacker recorded an OFF (token #1). After the city sent ON (#2), he replays #1."""
    old_off = city_hall.issue(47, Action.OFF, now=0)
    city_hall.on_ack(47, run(store, meter, old_off, 0))
    city_hall.on_ack(47, run(store, meter, city_hall.issue(47, Action.ON, now=2), 2))
    assert meter.relay_on
    assert run(store, meter, old_off, now=4).result is CmdResult.REPLAY
    assert meter.relay_on                                    # power stays ON


def test_late_command_has_expired(store, meter, city_hall):
    packet = city_hall.issue(47, Action.OFF, now=0)          # valid for 10 minutes
    ack = run(store, meter, packet, now=180)                 # stuck somewhere for 3 hours
    assert ack.result is CmdResult.EXPIRED and meter.relay_on


def test_forged_command_is_ignored_silently(store, meter):
    fake_key = derive_command_key(demo_master_key(seed=999), 47)
    cmd = encode_command(Command(Action.OFF, expires_at=100, approver=1))
    forged = seal_message(fake_key, MsgClass.COMMAND, 47, 1, cmd)
    assert meter.handle_command(forged, now=0) is None      # no ACK, no switching
    assert meter.relay_on


def test_command_for_another_meter_is_ignored(store, city_hall):
    m47, m48 = install(store, 47), install(store, 48)
    packet = city_hall.issue(48, Action.OFF, now=0)
    assert m47.handle_command(packet, 0) is None and m47.relay_on
    assert run(store, m48, packet).result is CmdResult.DONE


def test_wiped_meter_ignores_commands(store, meter, city_hall):
    meter.open_cover()
    assert meter.handle_command(city_hall.issue(47, Action.OFF, 0), 0) is None


def test_too_many_switches_in_an_hour(store, meter, city_hall):
    results = []
    for i in range(6):
        action = Action.OFF if i % 2 == 0 else Action.ON
        ack = run(store, meter, city_hall.issue(47, action, now=i * 5), now=i * 5)
        city_hall.on_ack(47, ack)
        results.append(ack.result)
    assert results[:4] == [CmdResult.DONE] * 4
    assert results[4] is CmdResult.TOO_MANY_SWITCHES
    later = run(store, meter, city_hall.issue(47, Action.OFF, now=80), now=80)   # an hour later: fine
    assert later.result is CmdResult.DONE


# ------------------------------------------------------------------ two-person rule
def test_hospital_off_needs_a_second_operator(store, city_hall):
    hospital = install(store, 1, critical=True)
    ack = run(store, hospital, city_hall.issue(1, Action.OFF, now=0, approver=7), 0)
    city_hall.on_ack(1, ack)
    assert ack.result is CmdResult.NEEDS_SECOND_KEY and hospital.relay_on

    same_person = city_hall.issue(1, Action.OFF, now=1, approver=7, confirm=True)
    ack = run(store, hospital, same_person, 1)
    city_hall.on_ack(1, ack)
    assert ack.result is CmdResult.BAD_CONFIRM and hospital.relay_on

    city_hall.on_ack(1, run(store, hospital, city_hall.issue(1, Action.OFF, now=2, approver=7), 2))
    second_person = city_hall.issue(1, Action.OFF, now=3, approver=9, confirm=True)
    ack = run(store, hospital, second_person, 3)
    assert ack.result is CmdResult.DONE and not hospital.relay_on


def test_second_key_too_late_is_refused(store, city_hall):
    hospital = install(store, 1, critical=True)
    city_hall.on_ack(1, run(store, hospital, city_hall.issue(1, Action.OFF, now=0, approver=7), 0))
    late = city_hall.issue(1, Action.OFF, now=30, approver=9, confirm=True)
    assert run(store, hospital, late, 30).result is CmdResult.BAD_CONFIRM
    assert hospital.relay_on


def test_hospital_on_needs_no_second_key(store, city_hall):
    hospital = install(store, 1, critical=True)
    hospital.relay_on = False
    assert run(store, hospital, city_hall.issue(1, Action.ON, now=0)).result is CmdResult.DONE
    assert hospital.relay_on


# ------------------------------------------------------------------ Stop-and-Wait
def test_lost_ack_resend_never_switches_twice(store, meter, city_hall):
    packet = city_hall.issue(47, Action.OFF, now=0)
    run(store, meter, packet, 0)                             # meter switched OFF, but the ACK is lost
    assert city_hall.resends(now=0.5) == []                  # still waiting
    ((dev, again),) = city_hall.resends(now=ACK_TIMEOUT_MIN)
    assert dev == 47 and again == packet                     # exact same bytes, same token
    switches_before = len(meter.safety.switch_times)
    ack = run(store, meter, again, 1)
    assert ack.result is CmdResult.DONE and not meter.relay_on
    assert len(meter.safety.switch_times) == switches_before   # no second switch
    assert city_hall.on_ack(47, ack)
    assert city_hall.results[47] is CmdResult.DONE


def test_issuer_gives_up_after_max_tries(city_hall, store, meter):
    city_hall.issue(47, Action.OFF, now=0)
    sent = 1
    for t in range(1, 10):
        sent += len(city_hall.resends(now=t * ACK_TIMEOUT_MIN))
    assert sent == MAX_TRIES
    assert city_hall.results[47] is Status.GAVE_UP


def test_stop_and_wait_one_command_at_a_time(city_hall, store, meter):
    assert city_hall.issue(47, Action.OFF, now=0) is not None
    assert city_hall.issue(47, Action.ON, now=0) is None        # busy until ACK or give-up


def test_stale_ack_is_ignored(city_hall, store, meter):
    first = city_hall.issue(47, Action.OFF, now=0)
    ack1 = run(store, meter, first, 0)
    city_hall.on_ack(47, ack1)
    city_hall.issue(47, Action.ON, now=1)
    assert city_hall.on_ack(47, ack1) is False                  # old ACK can't close the new command


# ------------------------------------------------------------------ gateway: ACKs and the breaker
def test_gateway_accepts_genuine_ack(store, meter, city_hall):
    gw = Gateway(store, roles={47: "house"})
    d = gw.receive(meter.handle_command(city_hall.issue(47, Action.OFF, 0), 0), now=0)
    assert d.accepted and d.ack.result is CmdResult.DONE


def test_gateway_rejects_a_command_sent_upwards(store, city_hall):
    gw = Gateway(store, roles={47: "house"})
    store.register(47)
    assert gw.receive(city_hall.issue(47, Action.OFF, 0), 0).verdict.value == "BAD_CLASS"


def test_hacked_control_server_cannot_black_out_the_ward(store):
    """Every house gets a perfectly sealed OFF. Only 5% may actually go dark."""
    city = City()
    fleet = Fleet(city, store)
    gw = Gateway(store, Gateway.roles_from_city(city))
    hacked = CommandIssuer(store)
    gates = []
    for hid, house in city.houses.items():
        packet = hacked.issue(hid, Action.OFF, now=0)
        gate = gw.send_command(hid, Action.OFF, packet, now=0)
        gates.append(gate)
        if gate is Gate.SEND:
            fleet.meters[hid].handle_command(packet, 0)
    dark = sum(not fleet.meters[h].relay_on for h in city.houses)
    assert gw.breaker.off_limit == 9                           # 5% of 180 houses
    assert gates.count(Gate.SEND) == 9 and gates.count(Gate.HELD) == 171
    assert dark == 8                                           # the hospital was among the 9 and refused
    assert fleet.meters[1].relay_on                            # (one operator's OFF isn't enough for it)
    assert any(kind == "MASS_DISCONNECT_BLOCKED" for _, _, kind, _ in gw.log.alerts())


def test_supervisor_can_release_held_offs(store):
    gw = Gateway(store, roles={h: "house" for h in range(1, 101)})
    for h in range(1, 101):
        gw.send_command(h, Action.OFF, b"cmd", now=0)
    assert len(gw.breaker.held) == 95
    assert len(gw.breaker.supervisor_release()) == 95
    assert not gw.breaker.tripped


def test_mass_switch_on_goes_out_in_batches(store):
    gw = Gateway(store, roles={h: "house" for h in range(1, 101)})
    gates = [gw.send_command(h, Action.ON, b"cmd", now=0) for h in range(1, 101)]
    assert gates.count(Gate.SEND) == 10 and gates.count(Gate.QUEUED) == 90
    assert gw.breaker.release_due(now=1) == []                  # same batch period: wait
    assert len(gw.breaker.release_due(now=5)) == 10             # next batch
    released = sum(len(gw.breaker.release_due(now=5 * k)) for k in range(2, 20))
    assert released == 80


def test_switched_off_houses_keep_transformer_balanced(store):
    """If 1 house is OFF, the transformer must send less too (no false theft later)."""
    city = City()
    fleet = Fleet(city, store)
    fleet.meters[2].relay_on = False
    snap, _ = fleet.step()
    tid = city.houses[2].transformer_id
    houses = sum(snap.house_kwh[h] for h in city.transformers[tid].house_ids)
    gap = (snap.transformer_kwh[tid] - houses) / snap.transformer_kwh[tid]
    assert snap.house_kwh[2] == 0
    assert 0.015 < gap < 0.065
