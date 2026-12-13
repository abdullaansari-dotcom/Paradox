r"""Phase 2: the SilentShield message (lock + seal).

Every message on the air looks like this:

    | version | class | device ID | counter |  locked payload  | seal (tag) |
    |   1 B   |  1 B  |    2 B    |   4 B   |   N bytes        | 4/8/16 B   |
     \_______________ header: readable ______/
     \_______________ everything here is covered by the seal ______________/

* Header is readable (like the "FROM" on an envelope) so the gateway knows
  which key to use, but it is covered by the seal, so nobody can change it.
* Payload is locked (encrypted) so nobody can read it.
* Seal size depends on risk: readings 4 B, alarms 8 B, commands 16 B.

Lock + seal are done together by AES-CCM, a standard "authenticated
encryption" mode: one call locks and seals, one call checks and unlocks.

The "never-repeat number" (nonce) AES needs is built from
device ID + counter + class, so it never repeats and is never sent.
"""

from __future__ import annotations

import struct
from dataclasses import dataclass
from enum import Enum, IntEnum
from typing import Callable

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESCCM

VERSION = 1
HEADER = struct.Struct(">BBHI")       # version, class, device_id, counter  = 8 bytes
NONCE_BYTES = 13                      # AES-CCM allows 7..13; 13 = most room for counters
MAX_COUNTER = 0xFFFFFFFF              # 4-byte counter: ~4.29 billion messages per device


class MsgClass(IntEnum):
    """What kind of message this is. Decides how big the seal is."""
    READING = 0    # meter -> gateway, every 15 min      (low risk)
    ALARM = 1      # meter -> gateway, something wrong   (medium risk)
    COMMAND = 2    # city  -> meter,   ON/OFF            (high risk)
    ACK = 3        # meter -> gateway, "I did command #N" (medium risk: must not be faked)


TAG_BYTES = {
    MsgClass.READING: 4,     # 1 in ~4.3 billion chance to guess
    MsgClass.ALARM: 8,
    MsgClass.COMMAND: 16,    # full-size seal
    MsgClass.ACK: 8,
}


class Reason(str, Enum):
    """Why a message was accepted or rejected (shown in logs and UI)."""
    OK = "OK"
    MALFORMED = "MALFORMED"            # too short / broken
    BAD_VERSION = "BAD_VERSION"        # unknown format version
    BAD_CLASS = "BAD_CLASS"            # unknown message type
    UNKNOWN_DEVICE = "UNKNOWN_DEVICE"  # no such device installed
    EPOCH_TOO_FAR = "EPOCH_TOO_FAR"    # counter claims a key epoch absurdly far ahead
    TAG_FAIL = "TAG_FAIL"              # seal broken: tampered, noise, or wrong key
    RETIRED_KEY = "RETIRED_KEY"        # v5: sealed with a key we changed and threw away


class AlarmCode(IntEnum):
    """What an ALARM message is about."""
    COVER_OPEN = 1     # tamper switch: someone opened the meter


@dataclass(frozen=True)
class Header:
    version: int
    msg_class: MsgClass
    device_id: int
    counter: int


@dataclass(frozen=True)
class Opened:
    """Result of trying to open a message."""
    reason: Reason
    header: Header | None = None
    payload: bytes | None = None

    @property
    def ok(self) -> bool:
        return self.reason is Reason.OK


# ---------------------------------------------------------------- helpers
def make_nonce(device_id: int, counter: int, msg_class: MsgClass) -> bytes:
    """The never-repeat number: unique as long as (device, counter, class) is unique."""
    return struct.pack(">HIB", device_id, counter, msg_class) + bytes(NONCE_BYTES - 7)


def packet_size(msg_class: MsgClass, payload_bytes: int) -> int:
    return HEADER.size + payload_bytes + TAG_BYTES[msg_class]


# ---------------------------------------------------------------- seal / open
def seal_message(key: bytes, msg_class: MsgClass, device_id: int, counter: int,
                 payload: bytes) -> bytes:
    """Lock + seal a payload. Returns the bytes that go on the air."""
    if not 0 <= counter <= MAX_COUNTER:
        raise ValueError("counter out of range: device must get a new key before it wraps")
    header = HEADER.pack(VERSION, msg_class, device_id, counter)
    ccm = AESCCM(key, tag_length=TAG_BYTES[msg_class])
    # encrypt() locks the payload AND seals payload + header (header passed as "associated data")
    locked_and_sealed = ccm.encrypt(make_nonce(device_id, counter, msg_class), payload, header)
    return header + locked_and_sealed


def peek_header(packet: bytes) -> Header | Reason:
    """Read the readable header WITHOUT trusting it yet (the seal is checked later)."""
    if len(packet) < HEADER.size:
        return Reason.MALFORMED
    version, cls, device_id, counter = HEADER.unpack_from(packet)
    if version != VERSION:
        return Reason.BAD_VERSION
    try:
        msg_class = MsgClass(cls)
    except ValueError:
        return Reason.BAD_CLASS
    if len(packet) < HEADER.size + TAG_BYTES[msg_class]:
        return Reason.MALFORMED
    return Header(version, msg_class, device_id, counter)


def open_message(packet: bytes, key_for: Callable[[Header], "bytes | Reason"]) -> Opened:
    """Check the seal and unlock. Never returns a payload unless the seal matches.

    key_for(header) must return the right key for this message, or a Reason
    saying why there is none (e.g. UNKNOWN_DEVICE). KeyStore.key_for does this.
    """
    header = peek_header(packet)
    if isinstance(header, Reason):
        return Opened(header)

    key = key_for(header)
    if isinstance(key, Reason):
        return Opened(key, header)

    ccm = AESCCM(key, tag_length=TAG_BYTES[header.msg_class])
    nonce = make_nonce(header.device_id, header.counter, header.msg_class)
    try:
        # decrypt() recalculates the seal over header + locked payload and compares.
        # Any change anywhere -> InvalidTag. Only a perfect match unlocks.
        payload = ccm.decrypt(nonce, packet[HEADER.size:], packet[:HEADER.size])
    except InvalidTag:
        return Opened(Reason.TAG_FAIL, header)
    return Opened(Reason.OK, header, payload)


# ---------------------------------------------------------------- payloads
def encode_total(total_wh: int) -> bytes:
    """A meter's RUNNING TOTAL (like a car odometer) in watt-hours, as 4 bytes.

    Sending the total instead of "used in the last 15 min" means a lost message
    loses nothing: the next total covers the gap. 4 bytes holds up to
    4.29 million kWh, far more than any home uses in its lifetime.
    """
    if not 0 <= total_wh <= 0xFFFFFFFF:
        raise ValueError("total out of range")
    return struct.pack(">I", total_wh)


def decode_total(payload: bytes) -> int:
    (wh,) = struct.unpack(">I", payload)
    return wh


class Action(IntEnum):
    OFF = 0
    ON = 1
    REKEY = 2        # v5: "here is your new key" (never moves the relay)


CONFIRM_FLAG = 0x01          # this command is the SECOND key for a critical-building OFF

COMMAND_BODY = struct.Struct(">BBHI")     # action, flags, approver id, valid-until minute = 8 bytes
REKEY_BODY = struct.Struct(">I32s")       # v5: new key's first epoch + the new 32-byte key = 36 bytes


@dataclass(frozen=True)
class Command:
    action: Action
    expires_at: int          # simulation minute after which the meter must refuse it
    approver: int            # which operator approved it (two-person rule for hospitals etc.)
    confirm: bool = False
    new_key: bytes | None = None     # REKEY only: travels LOCKED inside the sealed command
    start_epoch: int = 0             # REKEY only: first epoch that uses the new key


def encode_command(cmd: Command) -> bytes:
    body = COMMAND_BODY.pack(cmd.action, CONFIRM_FLAG if cmd.confirm else 0, cmd.approver, cmd.expires_at)
    if cmd.action is Action.REKEY:
        if cmd.new_key is None or len(cmd.new_key) != 32:
            raise ValueError("a REKEY command needs a 32-byte new key")
        body += REKEY_BODY.pack(cmd.start_epoch, cmd.new_key)
    return body


def decode_command(payload: bytes) -> Command:
    action, flags, approver, expires_at = COMMAND_BODY.unpack_from(payload)
    if Action(action) is Action.REKEY:
        start_epoch, new_key = REKEY_BODY.unpack_from(payload, COMMAND_BODY.size)
        return Command(Action.REKEY, expires_at, approver, False, new_key, start_epoch)
    return Command(Action(action), expires_at, approver, bool(flags & CONFIRM_FLAG))


class CmdResult(IntEnum):
    """What the meter did with a command (sent back in the sealed ACK)."""
    DONE = 0                 # switched (or was already in that state)
    EXPIRED = 1              # arrived after its valid-until time
    REPLAY = 2               # older token than one already used
    TOO_MANY_SWITCHES = 3    # more than the hourly limit
    NEEDS_SECOND_KEY = 4     # critical building: waiting for a second operator
    BAD_CONFIRM = 5          # second key missing, same operator, or too late
    REKEY_TOO_LATE = 6       # v5: meter already passed the new key's start: send a fresh change


ACK_BODY = struct.Struct(">IBB2x")        # command token, result, relay is on (1/0) = 8 bytes


@dataclass(frozen=True)
class Ack:
    command_counter: int
    result: CmdResult
    relay_on: bool


def encode_ack(ack: Ack) -> bytes:
    return ACK_BODY.pack(ack.command_counter, ack.result, int(ack.relay_on))


def decode_ack(payload: bytes) -> Ack:
    counter, result, on = ACK_BODY.unpack(payload)
    return Ack(counter, CmdResult(result), bool(on))


def encode_alarm(code: AlarmCode) -> bytes:
    return struct.pack(">I", code)


def decode_alarm(payload: bytes) -> AlarmCode:
    (code,) = struct.unpack(">I", payload)
    return AlarmCode(code)


# ---------------------------------------------------------------- demo
def _demo() -> None:
    from silentshield.crypto.keys import KeyStore, demo_master_key

    from silentshield.crypto.keys import epoch_of

    store = KeyStore(demo_master_key(seed=42))
    store.register(47)
    key = store.epoch_key(47, epoch_of(580))
    assert key is not None

    packet = seal_message(key, MsgClass.READING, 47, counter=580, payload=encode_total(12_345_670))
    print(f"Meter 47 sends total 12345.67 kWh, token #580 -> {len(packet)} bytes on air")
    print("  header (readable):", packet[:8].hex(" "))
    print("  locked total     :", packet[8:12].hex(" "))
    print("  seal (4 bytes)   :", packet[12:].hex(" "))

    result = open_message(packet, store.key_for)
    assert result.payload is not None
    print("Gateway opens it   ->", result.reason.value, decode_total(result.payload) / 1000, "kWh")

    tampered = bytearray(packet)
    tampered[9] ^= 0x01                       # flip ONE bit of the locked reading
    print("Hacker flips 1 bit ->", open_message(bytes(tampered), store.key_for).reason.value)

    changed_id = bytearray(packet)
    changed_id[3] = 48                        # pretend it came from meter 48
    store.register(48)
    print("Hacker changes ID  ->", open_message(bytes(changed_id), store.key_for).reason.value)

    print("Unknown meter 999  ->", open_message(
        seal_message(key, MsgClass.READING, 999, 1, encode_total(1000)), store.key_for).reason.value)

    for cls in MsgClass:
        print(f"Size of a {cls.name:<7} message with 4-byte payload: {packet_size(cls, 4)} bytes")


if __name__ == "__main__":
    # Run the demo from the normally-imported module. Running this file directly
    # makes a second copy of `Reason`, and the isinstance() checks would then fail.
    from silentshield.crypto.packet import _demo as _real_demo
    _real_demo()
