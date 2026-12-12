"""Phase 3 tests: the meters."""

import pytest

from silentshield.crypto.keys import EPOCH_LEN, KeyStore, demo_master_key, derive_device_key
from silentshield.crypto.packet import (
    AlarmCode, MsgClass, Reason, decode_alarm, decode_total, open_message,
)
from silentshield.devices.fleet import Fleet
from silentshield.devices.meter import SAVE_EVERY, SmartMeter
from silentshield.grid.model import City


@pytest.fixture
def store():
    return KeyStore(demo_master_key(seed=42))


@pytest.fixture
def meter(store):
    return SmartMeter.install(47, store.register(47))


def gateway_open(store, packet):
    opened = open_message(packet, store.key_for)
    if opened.ok:
        store.mark_verified(opened.header)
    return opened


# ------------------------------------------------------------------ running total
def test_meter_reports_its_running_total(store, meter):
    meter.add_usage(0.42)
    meter.add_usage(0.30)
    opened = gateway_open(store, meter.report())
    assert opened.ok
    assert decode_total(opened.payload) == 720          # 0.72 kWh = 720 Wh


def test_total_never_goes_down(store, meter):
    totals = []
    for kwh in [0.1, 0.0, 0.5, 0.2, 0.0, 1.3]:
        meter.add_usage(kwh)
        totals.append(decode_total(gateway_open(store, meter.report()).payload))
    assert totals == sorted(totals)


def test_negative_usage_is_impossible(meter):
    with pytest.raises(ValueError):
        meter.add_usage(-1)


# ------------------------------------------------------------------ counter safety
def test_counter_goes_up_by_one(store, meter):
    counters = [gateway_open(store, meter.report()).header.counter for _ in range(5)]
    assert counters == [1, 2, 3, 4, 5]


def test_reboot_never_repeats_a_counter(store, meter):
    """Power cuts at awkward moments: every counter ever used must be unique and rising."""
    used = []
    for i in range(1, 400):
        used.append(gateway_open(store, meter.report()).header.counter)
        if i % 37 == 0:                                   # power cut every 37 messages
            meter.reboot()
    assert len(used) == len(set(used))
    assert used == sorted(used)


def test_reboot_jumps_ahead_of_last_save(meter):
    for _ in range(SAVE_EVERY + 7):                       # saved at 50, real counter 57
        meter.report()
    meter.reboot()
    assert meter.counter == SAVE_EVERY + SAVE_EVERY       # restarts at 100 > 57


# ------------------------------------------------------------------ self-changing key
def test_key_changes_after_each_epoch(store, meter):
    start_key = meter.flash.key
    for _ in range(EPOCH_LEN):
        assert gateway_open(store, meter.report()).ok
    assert meter.current_epoch == 1
    assert meter.flash.key != start_key


def test_meter_keeps_only_todays_key(store, meter):
    """Forward secrecy: after 3 epochs the meter holds no copy of the old keys."""
    epoch0 = meter.flash.key
    for _ in range(3 * EPOCH_LEN):
        meter.report()
    held = [v for v in vars(meter.flash).values() if isinstance(v, bytes)]
    assert held == [meter.flash.key]
    assert epoch0 not in held


def test_gateway_follows_the_meter_across_many_days(store, meter):
    for _ in range(5 * EPOCH_LEN):
        meter.add_usage(0.1)
        assert gateway_open(store, meter.report()).ok


def test_late_message_from_yesterday_still_opens(store, meter):
    """Network delay across midnight: yesterday's message arrives after today's."""
    for _ in range(EPOCH_LEN - 1):
        gateway_open(store, meter.report())
    late = meter.report()                                  # last message of epoch 0
    for _ in range(5):
        gateway_open(store, meter.report())                # epoch 1 messages arrive first
    assert gateway_open(store, late).ok


def test_stolen_todays_key_cannot_read_yesterday(store, meter):
    """Thief steals the meter on day 2 and tries to unlock a day-1 recording."""
    recorded = meter.report()                              # day 1 (epoch 0)
    for _ in range(EPOCH_LEN):
        meter.report()
    stolen_key = meter.flash.key                           # day 2 key
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESCCM
    from silentshield.crypto.packet import HEADER, make_nonce
    with pytest.raises(InvalidTag):
        AESCCM(stolen_key, tag_length=4).decrypt(
            make_nonce(47, 1, MsgClass.READING), recorded[HEADER.size:], recorded[:HEADER.size])


# ------------------------------------------------------------------ tamper switch
def test_opening_cover_sends_alarm_then_goes_silent(store, meter):
    meter.report()
    alarm = meter.open_cover()
    opened = gateway_open(store, alarm)
    assert opened.ok
    assert opened.header.msg_class is MsgClass.ALARM
    assert decode_alarm(opened.payload) is AlarmCode.COVER_OPEN
    assert meter.flash.key is None                         # key wiped
    assert meter.report() is None                          # nothing more to say
    assert meter.open_cover() is None


# ------------------------------------------------------------------ whole fleet
def test_fleet_runs_a_full_day_on_a_perfect_network(store):
    city = City()
    fleet = Fleet(city, store)
    assert len(fleet.meters) == 180 + 12
    ok = 0
    for _ in range(city.slots_per_day()):
        _, packets = fleet.step()
        for p in packets:
            ok += gateway_open(store, p).ok
    assert ok == 192 * 96


def test_fleet_totals_match_what_the_city_really_used(store):
    city = City()
    fleet = Fleet(city, store)
    true_total = {mid: 0.0 for mid in fleet.meters}
    last_reported = {}
    for _ in range(20):
        snap, packets = fleet.step()
        for hid, kwh in {**snap.house_kwh, **snap.transformer_kwh}.items():
            true_total[hid] += kwh
        for p in packets:
            opened = gateway_open(store, p)
            last_reported[opened.header.device_id] = decode_total(opened.payload)
    for mid, wh in last_reported.items():
        assert abs(wh - true_total[mid] * 1000) < 1.0      # only rounding to whole Wh


def test_fake_meter_with_its_own_key_is_rejected(store):
    store.register(47)
    impostor = SmartMeter.install(47, derive_device_key(bytes(32), 47))
    impostor.add_usage(0.01)
    assert gateway_open(store, impostor.report()).reason is Reason.TAG_FAIL
