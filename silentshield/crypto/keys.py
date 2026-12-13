"""Keys: who holds which secret.

v5: the master key stays in the VAULT (in real life: a hardware security module
or an offline server). It is used once, at installation, to make one key per WARD:

    ward key  = HKDF(master,   "ward-key" + ward number)
    meter key = HKDF(ward key, "device-key" + meter ID)

Each ward gateway only ever holds ITS ward key. Steal the Ward 2 gateway and you
get Ward 2's meters, never Ward 1's or Ward 3's, and never the master.

* Meter 47 and meter 48 get completely unrelated keys.
* From a meter's key you can never work back to the ward key or the master.
* A gateway does not store 60 keys: it re-makes any of its meters' keys from the ward key.

Self-changing key (ratchet), Phase 3
-------------------------------------
Every EPOCH_LEN messages (96 readings ~ 1 day) the meter blends its key into
the next one and DELETES the old one:

    key for epoch 0 = meter key
    key for epoch 1 = ratchet(key for epoch 0)     -> epoch 0 key deleted
    key for epoch 2 = ratchet(key for epoch 1)     -> epoch 1 key deleted

epoch = counter // EPOCH_LEN, so no clock or GPS is needed and nothing extra
is sent: the counter in every message already tells which epoch it is.
A thief who steals a METER's key today cannot go backwards to unlock old recordings.
(Honest limit: the gateway can rebuild old keys from its ward key, so a stolen
GATEWAY exposes its ward's old recordings too.)

Changing a stolen key (v5)
--------------------------
`begin_rekey` makes a brand-new key for one meter. The control room sends it to the
meter inside a sealed COMMAND (locked with the command key). The new key starts at a
fixed future epoch S, so every message says by its own number which key it used:

    epoch <  S  -> old key line (still accepted until the change is confirmed)
    epoch >= S  -> new key line

The first message sealed with the NEW key confirms the change; only then is the old
key line retired, and any later message using it is refused as RETIRED_KEY. A lost
message can't leave the meter and the gateway disagreeing about the key.

Commands (city -> meter) use a separate per-meter command key (Phase 5).
"""

from __future__ import annotations

import os
import struct
from typing import TYPE_CHECKING

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

if TYPE_CHECKING:
    from silentshield.crypto.packet import Header, Reason

KEY_BYTES = 32                        # 256-bit keys (key size adds 0 bytes to messages)
SALT = b"silentshield-v2/keys"        # fixed label so our keys never clash with another system's
EPOCH_LEN = 96                        # messages per key epoch (96 x 15 min = 1 day of readings)
RESYNC_MAX_EPOCHS = 400                # an operator unblock may catch up at most ~400 days of key turns
MAX_EPOCH_AHEAD = 30                  # gateway refuses to jump more than ~30 days ahead in one go


# ---------------------------------------------------------------- building blocks
def generate_master_key() -> bytes:
    """A brand-new random master key (32 bytes from the OS's secure randomness)."""
    return os.urandom(KEY_BYTES)


def demo_master_key(seed: int) -> bytes:
    """A repeatable master key for the SIMULATION only, so demos are the same every run.

    Never use this for anything real: anyone who knows the seed knows the key.
    """
    return _hkdf(seed.to_bytes(8, "big"), b"demo-master-key")


def derive_ward_key(master: bytes, ward: int) -> bytes:
    """v5: the master makes one key per ward. Each gateway gets only its own ward's key."""
    if len(master) != KEY_BYTES:
        raise ValueError("master key must be 32 bytes")
    return _hkdf(master, b"ward-key|" + struct.pack(">H", ward))


def derive_device_key(master: bytes, device_id: int) -> bytes:
    """Blend the master key with a device ID to get that device's own key (epoch 0)."""
    _check(master, device_id)
    return _hkdf(master, b"device-key|" + struct.pack(">H", device_id))


def derive_command_key(master: bytes, device_id: int) -> bytes:
    """Separate key for city -> meter commands (does not ratchet)."""
    _check(master, device_id)
    return _hkdf(master, b"command-key|" + struct.pack(">H", device_id))


def ratchet(key: bytes) -> bytes:
    """One step of the self-changing key. One-way: you can't get the old key back."""
    return _hkdf(key, b"ratchet")


def epoch_of(counter: int) -> int:
    return counter // EPOCH_LEN


def _check(master: bytes, device_id: int) -> None:
    if len(master) != KEY_BYTES:
        raise ValueError("master key must be 32 bytes")
    if not 0 <= device_id <= 0xFFFF:
        raise ValueError("device_id must fit in 2 bytes (0-65535)")


def _hkdf(secret: bytes, info: bytes) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=KEY_BYTES, salt=SALT, info=info).derive(secret)


# ---------------------------------------------------------------- gateway side
REKEY_FALLBACK = True     # while a key change is unconfirmed, a message at epoch >= S that fails
                          # the NEW key is tried once with the OLD line (the meter may never have
                          # received the change). Doubles the guessing chance for that one meter
                          # only during that short window: 1 in ~2.1 billion instead of ~4.3 billion.


class KeyStore:
    """One gateway's key cupboard, built from ONE secret (in v5: its ward key).

    `key_for(header)` returns the right key for a message, or a Reason if there
    is none (unknown device, an epoch absurdly far ahead, or a retired key).

    Speed trick: for each device we remember a "checkpoint" (latest epoch whose
    message was verified, and its key) and step forward from there. The
    checkpoint only moves after a message is VERIFIED (`mark_verified`), so a
    hacker can't push it forward with a fake header.
    """

    def __init__(self, secret: bytes):
        self._master = secret                                  # the ward key (or a test master)
        self._known: set[int] = set()
        self._base: dict[int, tuple[int, bytes]] = {}          # current key line: (start epoch, key)
        self._checkpoint: dict[int, tuple[int, bytes]] = {}
        self._pending: dict[int, tuple[int, bytes]] = {}       # key change sent, not yet confirmed
        self._generation: dict[int, int] = {}                  # how many times each key was changed

    # provisioning (installing a meter)
    def register(self, device_id: int) -> bytes:
        """Mark a device as installed and return its starting key (to load into the meter)."""
        self._known.add(device_id)
        base = derive_device_key(self._master, device_id)
        self._base[device_id] = (0, base)
        self._checkpoint[device_id] = (0, base)
        return base

    def command_key(self, device_id: int) -> bytes | None:
        if device_id not in self._known:
            return None
        return derive_command_key(self._master, device_id)

    def __contains__(self, device_id: int) -> bool:
        return device_id in self._known

    # verification
    def key_for(self, header: "Header") -> "bytes | Reason":
        from silentshield.crypto.packet import MsgClass, Reason

        if header.device_id not in self._known:
            return Reason.UNKNOWN_DEVICE
        if header.msg_class is MsgClass.COMMAND:
            return derive_command_key(self._master, header.device_id)
        epoch = epoch_of(header.counter)
        if epoch < self._base[header.device_id][0]:
            return Reason.RETIRED_KEY                    # sealed with a key we threw away
        key = self.epoch_key(header.device_id, epoch)
        return key if key is not None else Reason.EPOCH_TOO_FAR

    def epoch_key(self, device_id: int, epoch: int) -> bytes | None:
        pending = self._pending.get(device_id)
        if pending is not None and epoch >= pending[0]:
            return _walk(pending[1], epoch - pending[0])
        cp_epoch, cp_key = self._checkpoint[device_id]
        if epoch >= cp_epoch:
            start_epoch, key = cp_epoch, cp_key
        else:
            # a late message from an older epoch: rebuild it from the start of the current key line
            start_epoch, key = self._base[device_id]
            if epoch < start_epoch:
                return None
        return _walk(key, epoch - start_epoch)

    def old_line_key(self, header: "Header") -> bytes | None:
        """During an unconfirmed key change: the OLD line's key for this epoch (fallback try)."""
        if not REKEY_FALLBACK or header.device_id not in self._pending:
            return None
        cp_epoch, cp_key = self._checkpoint[header.device_id]
        epoch = epoch_of(header.counter)
        return _walk(cp_key, epoch - cp_epoch) if epoch >= cp_epoch else None

    def mark_verified(self, header: "Header") -> bool:
        """Call after a message's seal checked out: move the checkpoint forward.

        Returns True when this message CONFIRMS a key change (first message under the new key):
        the old key line is retired right here."""
        from silentshield.crypto.packet import MsgClass

        if header.msg_class is MsgClass.COMMAND:
            return False
        dev = header.device_id
        epoch = epoch_of(header.counter)
        pending = self._pending.get(dev)
        if pending is not None and epoch >= pending[0]:
            start, new_key = self._pending.pop(dev)
            self._base[dev] = (start, new_key)                 # everything before `start` is retired
            self._checkpoint[dev] = (start, new_key)
            self._advance(dev, epoch)
            return True
        self._advance(dev, epoch)
        return False

    def resync(self, device_id: int, epoch: int, opens) -> bool:
        """After a long operator block: the gateway refused the meter's messages for days, so its
        key copy stayed behind while the meter turned its key forward every day. Walk the current
        key line forward to `epoch`, and keep it ONLY if `opens(key)` is True (the meter's own
        sealed message opens with it). A fake header can't move us: its seal won't open."""
        if device_id not in self._known or device_id in self._pending:
            return False
        cp_epoch, cp_key = self._checkpoint[device_id]
        steps = epoch - cp_epoch
        if steps <= MAX_EPOCH_AHEAD or steps > RESYNC_MAX_EPOCHS:
            return False                                       # nothing to do, or absurdly far
        key = cp_key
        for _ in range(steps):
            key = ratchet(key)
        if not opens(key):
            return False
        self._checkpoint[device_id] = (epoch, key)
        return True

    def _advance(self, dev: int, epoch: int) -> None:
        cp_epoch, _ = self._checkpoint[dev]
        if epoch > cp_epoch:
            key = self.epoch_key(dev, epoch)
            if key is not None:
                self._checkpoint[dev] = (epoch, key)

    # changing a key (v5)
    def begin_rekey(self, device_id: int, start_epoch: int) -> bytes:
        """Make a brand-new key for one meter, valid from `start_epoch`. Not active until confirmed."""
        if device_id not in self._known:
            raise KeyError(f"device {device_id} is not installed")
        gen = self._generation.get(device_id, 0) + 1
        self._generation[device_id] = gen
        new_key = _hkdf(self._master, b"rekey|" + struct.pack(">HI", device_id, gen))
        self._pending[device_id] = (start_epoch, new_key)
        return new_key

    def cancel_rekey(self, device_id: int) -> bool:
        return self._pending.pop(device_id, None) is not None

    def rekey_state(self, device_id: int) -> dict:
        pending = self._pending.get(device_id)
        return {"changes": self._generation.get(device_id, 0),
                "pending_from_epoch": pending[0] if pending else None,
                "current_line_from_epoch": self._base[device_id][0] if device_id in self._base else None}


def _walk(key: bytes, steps: int) -> bytes | None:
    """Ratchet `steps` times forward; refuse to do millions of steps for a fake header."""
    if steps < 0 or steps > MAX_EPOCH_AHEAD:
        return None
    for _ in range(steps):
        key = ratchet(key)
    return key


class CityKeys:
    """v5: all the ward cupboards behind one front door (same methods as KeyStore).

    Built at INSTALLATION from the master key; the master is used to make the ward
    keys and is then dropped (it goes back to the vault). Each ward gateway gets only
    `ward_store(w)`. The factory/control room side (installing meters, issuing
    commands) talks to this object and is routed to the right ward.
    """

    def __init__(self, master: bytes, ward_of: dict[int, int]):
        self.ward_of = dict(ward_of)
        self._stores = {w: KeyStore(derive_ward_key(master, w)) for w in sorted(set(ward_of.values()))}
        # the master is NOT kept: nothing below can reach it again

    def ward_store(self, ward: int) -> KeyStore:
        return self._stores[ward]

    @property
    def wards(self) -> list[int]:
        return list(self._stores)

    def _store(self, device_id: int) -> KeyStore | None:
        w = self.ward_of.get(device_id)
        return self._stores.get(w) if w is not None else None

    def register(self, device_id: int) -> bytes:
        store = self._store(device_id)
        if store is None:
            raise KeyError(f"device {device_id} belongs to no ward")
        return store.register(device_id)

    def command_key(self, device_id: int) -> bytes | None:
        store = self._store(device_id)
        return store.command_key(device_id) if store else None

    def __contains__(self, device_id: int) -> bool:
        store = self._store(device_id)
        return store is not None and device_id in store

    def key_for(self, header: "Header") -> "bytes | Reason":
        from silentshield.crypto.packet import Reason

        store = self._store(header.device_id)
        return store.key_for(header) if store else Reason.UNKNOWN_DEVICE

    def epoch_key(self, device_id: int, epoch: int) -> bytes | None:
        store = self._store(device_id)
        return store.epoch_key(device_id, epoch) if store else None

    def mark_verified(self, header: "Header") -> bool:
        store = self._store(header.device_id)
        return store.mark_verified(header) if store else False

    def begin_rekey(self, device_id: int, start_epoch: int) -> bytes:
        store = self._store(device_id)
        if store is None:
            raise KeyError(f"device {device_id} belongs to no ward")
        return store.begin_rekey(device_id, start_epoch)

    def resync(self, device_id: int, epoch: int, opens) -> bool:
        store = self._store(device_id)
        return store.resync(device_id, epoch, opens) if store else False

    def cancel_rekey(self, device_id: int) -> bool:
        store = self._store(device_id)
        return store.cancel_rekey(device_id) if store else False

    def rekey_state(self, device_id: int) -> dict:
        store = self._store(device_id)
        return store.rekey_state(device_id) if store else {}
