"""Keys: who holds which secret.

One secret MASTER key lives only on the gateway (never inside a meter).
Each meter gets its OWN key, made from the master with HKDF, a standard
one-way "key blender" built on SHA-256:

    meter key = HKDF(master, "device-key" + meter ID)

* Meter 47 and meter 48 get completely unrelated keys.
* From a meter's key you can never work back to the master, so a stolen
  meter key only affects that one meter.
* The gateway does not store 180 keys: it re-makes any key from the master.

Self-changing key (ratchet), Phase 3
-------------------------------------
Every EPOCH_LEN messages (96 readings ~ 1 day) the meter blends its key into
the next one and DELETES the old one:

    key for epoch 0 = meter key
    key for epoch 1 = ratchet(key for epoch 0)     -> epoch 0 key deleted
    key for epoch 2 = ratchet(key for epoch 1)     -> epoch 1 key deleted

epoch = counter // EPOCH_LEN, so no clock or GPS is needed and nothing extra
is sent: the counter in every message already tells which epoch it is.
A thief who steals today's key cannot go backwards to unlock old recordings.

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
class KeyStore:
    """Gateway-side key cupboard.

    `key_for(header)` returns the right key for a message, or a Reason if there
    is none (unknown device, or an epoch absurdly far in the future).

    Speed trick: for each device we remember a "checkpoint" (latest epoch whose
    message was verified, and its key) and step forward from there. The
    checkpoint only moves after a message is VERIFIED (`mark_verified`), so a
    hacker can't push it forward with a fake header.
    """

    def __init__(self, master: bytes):
        self._master = master
        self._known: set[int] = set()
        self._checkpoint: dict[int, tuple[int, bytes]] = {}

    # provisioning (installing a meter)
    def register(self, device_id: int) -> bytes:
        """Mark a device as installed and return its starting key (to load into the meter)."""
        self._known.add(device_id)
        base = derive_device_key(self._master, device_id)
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
        key = self.epoch_key(header.device_id, epoch_of(header.counter))
        return key if key is not None else Reason.EPOCH_TOO_FAR

    def epoch_key(self, device_id: int, epoch: int) -> bytes | None:
        cp_epoch, cp_key = self._checkpoint[device_id]
        if epoch >= cp_epoch:
            if epoch - cp_epoch > MAX_EPOCH_AHEAD:
                return None                      # refuse to do millions of steps for a fake header
            start_epoch, key = cp_epoch, cp_key
        else:
            # a late message from an older epoch: gateway has the master, so it may rebuild it
            start_epoch, key = 0, derive_device_key(self._master, device_id)
        for _ in range(epoch - start_epoch):
            key = ratchet(key)
        return key

    def mark_verified(self, header: "Header") -> None:
        """Call after a message's seal checked out: move the checkpoint forward."""
        from silentshield.crypto.packet import MsgClass

        if header.msg_class is MsgClass.COMMAND:
            return
        epoch = epoch_of(header.counter)
        cp_epoch, _ = self._checkpoint[header.device_id]
        if epoch > cp_epoch:
            key = self.epoch_key(header.device_id, epoch)
            if key is not None:
                self._checkpoint[header.device_id] = (epoch, key)
