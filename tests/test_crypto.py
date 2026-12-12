"""Phase 2 tests: we play the hacker and try to break the lock and seal."""

import pytest

from silentshield.crypto.keys import (
    EPOCH_LEN, MAX_EPOCH_AHEAD, KeyStore, demo_master_key, derive_device_key,
    epoch_of, generate_master_key, ratchet,
)
from silentshield.crypto.packet import (
    HEADER, Header, MsgClass, Reason, decode_total, encode_total, make_nonce,
    open_message, packet_size, seal_message,
)


@pytest.fixture
def store():
    s = KeyStore(demo_master_key(seed=42))
    for dev in (47, 48):
        s.register(dev)
    return s


def key(store, device=47, counter=1):
    return store.epoch_key(device, epoch_of(counter))


def reading_packet(store, total_wh=12_345, device=47, counter=580):
    return seal_message(key(store, device, counter), MsgClass.READING, device, counter,
                        encode_total(total_wh))


# ------------------------------------------------------------------ keys
def test_each_meter_gets_a_different_key():
    master = generate_master_key()
    keys = {derive_device_key(master, d) for d in range(1, 181)}
    assert len(keys) == 180


def test_same_master_and_id_always_give_same_key():
    master = generate_master_key()
    assert derive_device_key(master, 47) == derive_device_key(master, 47)


def test_different_master_gives_different_keys():
    assert derive_device_key(generate_master_key(), 47) != derive_device_key(generate_master_key(), 47)


def test_keys_are_256_bit():
    assert len(derive_device_key(generate_master_key(), 1)) == 32


def test_unregistered_device_has_no_key(store):
    header = Header(1, MsgClass.READING, 999, 1)
    assert store.key_for(header) is Reason.UNKNOWN_DEVICE


def test_ratchet_changes_key_every_epoch(store):
    k0, k1, k2 = (store.epoch_key(47, e) for e in range(3))
    assert len({k0, k1, k2}) == 3
    assert ratchet(k0) == k1 and ratchet(k1) == k2


def test_counter_decides_epoch():
    assert epoch_of(1) == 0
    assert epoch_of(EPOCH_LEN - 1) == 0
    assert epoch_of(EPOCH_LEN) == 1


def test_gateway_refuses_absurd_future_epoch(store):
    """A fake header claiming year 3000 must not make the gateway grind millions of steps."""
    far = Header(1, MsgClass.READING, 47, (MAX_EPOCH_AHEAD + 1) * EPOCH_LEN)
    assert store.key_for(far) is Reason.EPOCH_TOO_FAR


# ------------------------------------------------------------------ normal use
def test_round_trip_reading(store):
    opened = open_message(reading_packet(store, 12_345), store.key_for)
    assert opened.ok
    assert decode_total(opened.payload) == 12_345
    assert opened.header.device_id == 47
    assert opened.header.counter == 580


@pytest.mark.parametrize("cls", [MsgClass.READING, MsgClass.ALARM])
def test_round_trip_meter_classes(store, cls):
    packet = seal_message(key(store), cls, 47, 1, b"\x01\x02\x03\x04")
    assert open_message(packet, store.key_for).payload == b"\x01\x02\x03\x04"


def test_round_trip_command(store):
    packet = seal_message(store.command_key(47), MsgClass.COMMAND, 47, 1, b"\x01\x02\x03\x04")
    assert open_message(packet, store.key_for).payload == b"\x01\x02\x03\x04"


def test_reading_is_only_16_bytes(store):
    assert len(reading_packet(store)) == 16
    assert packet_size(MsgClass.READING, 4) == 16
    assert packet_size(MsgClass.ALARM, 4) == 20
    assert packet_size(MsgClass.COMMAND, 4) == 28


def test_reading_is_not_visible_on_air(store):
    """Eavesdropper: the plain total bytes must not appear in the packet."""
    assert encode_total(12_345) not in reading_packet(store, 12_345)


# ------------------------------------------------------------------ attacks
def test_flipping_any_single_bit_is_caught(store):
    """Tamper: flip every one of the 128 bits, one at a time. None may get through."""
    packet = reading_packet(store)
    for bit in range(len(packet) * 8):
        bad = bytearray(packet)
        bad[bit // 8] ^= 1 << (bit % 8)
        assert not open_message(bytes(bad), store.key_for).ok, f"bit {bit} slipped through"


def test_changing_the_reading_is_caught(store):
    packet = bytearray(reading_packet(store))
    packet[HEADER.size + 3] ^= 0xFF
    assert open_message(bytes(packet), store.key_for).reason is Reason.TAG_FAIL


def test_changing_the_device_id_is_caught(store):
    """Pretend a meter-47 message came from meter 48: different key -> seal fails."""
    packet = bytearray(reading_packet(store, device=47))
    packet[3] = 48
    assert open_message(bytes(packet), store.key_for).reason is Reason.TAG_FAIL


def test_changing_the_counter_is_caught(store):
    """Hacker can't renumber an old message to make it look new."""
    packet = bytearray(reading_packet(store, counter=580))
    packet[7] ^= 0x01
    assert open_message(bytes(packet), store.key_for).reason is Reason.TAG_FAIL


def test_upgrading_class_is_caught(store):
    """Hacker can't relabel a reading as a command."""
    packet = bytearray(reading_packet(store))
    packet[1] = MsgClass.COMMAND
    assert not open_message(bytes(packet), store.key_for).ok


def test_wrong_key_is_caught(store):
    """Spoof: a fake meter that made up its own key."""
    fake_key = derive_device_key(generate_master_key(), 47)
    packet = seal_message(fake_key, MsgClass.READING, 47, 1, encode_total(9_999))
    assert open_message(packet, store.key_for).reason is Reason.TAG_FAIL


def test_stolen_key_of_one_meter_cannot_fake_another(store):
    """Captured meter 47: its key must be useless for pretending to be meter 48."""
    packet = seal_message(key(store, 47), MsgClass.READING, 48, 1, encode_total(10))
    assert open_message(packet, store.key_for).reason is Reason.TAG_FAIL


def test_old_epoch_key_cannot_seal_new_epoch(store):
    """A key from yesterday's epoch doesn't work for today's counters."""
    packet = seal_message(key(store, 47, counter=1), MsgClass.READING, 47, EPOCH_LEN + 1,
                          encode_total(10))
    assert open_message(packet, store.key_for).reason is Reason.TAG_FAIL


def test_unknown_device_is_rejected(store):
    packet = seal_message(key(store), MsgClass.READING, 999, 1, encode_total(1))
    assert open_message(packet, store.key_for).reason is Reason.UNKNOWN_DEVICE


@pytest.mark.parametrize("packet,reason", [
    (b"", Reason.MALFORMED),
    (b"\x01\x00\x00", Reason.MALFORMED),
    (b"\x09\x00\x00\x2f\x00\x00\x00\x01" + bytes(8), Reason.BAD_VERSION),
    (b"\x01\x07\x00\x2f\x00\x00\x00\x01" + bytes(8), Reason.BAD_CLASS),
    (b"\x01\x00\x00\x2f\x00\x00\x00\x01", Reason.MALFORMED),   # header only, no seal
])
def test_garbage_is_rejected_with_a_reason(store, packet, reason):
    assert open_message(packet, store.key_for).reason is reason


# ------------------------------------------------------------------ never-repeat number
def test_nonce_differs_for_every_device_counter_class():
    nonces = {make_nonce(d, c, cls) for d in (1, 2) for c in (1, 2) for cls in MsgClass}
    assert len(nonces) == 2 * 2 * len(MsgClass)
    assert all(len(n) == 13 for n in nonces)


def test_counter_overflow_is_refused(store):
    with pytest.raises(ValueError):
        seal_message(key(store), MsgClass.READING, 47, 2**32, encode_total(1))
