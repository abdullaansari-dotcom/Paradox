"""National emergency: the ONE way to switch a whole city off at once (Samuel's team, 12 Dec).

Normally the gateway's 3 rules (breaker.py) never let more than 20% of a ward go dark,
so even a fully hacked control room can't black out the city. A real national emergency
needs a lawful way past that. Our answer: three people must agree, cryptographically.

  * Three officials (President, Prime Minister, Home Minister) each hold their OWN
    signing key (Ed25519, a standard signature algorithm; nothing homebrewed).
    In this simulation the private keys are made when the city starts. In real life
    each would live on its own hardware token (smart card) and never leave it.
  * The control room writes an ORDER: number, wards, issued-at, valid-until (5 min).
  * Each official signs the exact bytes of that order.
  * Every ward gateway holds only the three PUBLIC keys and checks all three
    signatures itself. It trusts nobody upstream, so a hacked control room can't
    fake the order: 2 signatures, a forged signature, an expired order or a reused
    order number are all refused.
  * Only then does the gateway let this one order past its 3 rules: real sealed OFF
    commands go to every home in the ward. Critical buildings (hospitals, signals,
    water pumps) stay ON.

GATE link: digital signatures (public-key crypto), multi-party authorization (3-of-3),
and anti-replay by a one-time order number, the same idea as our message tokens.
"""

from __future__ import annotations

import os
import struct
from dataclasses import dataclass, field

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

OFFICIALS = ("PRESIDENT", "PRIME_MINISTER", "HOME_MINISTER")
OFFICIAL_NAMES = {"PRESIDENT": "President", "PRIME_MINISTER": "Prime Minister", "HOME_MINISTER": "Home Minister"}
VALID_MIN = 5                          # an order is valid for 5 minutes after it is written
DOMAIN = b"silentshield-v2/national-emergency"   # fixed label: these signatures can't be reused elsewhere
_ORDER = struct.Struct(">IdB")         # order number, valid-until minute, number of wards


@dataclass(frozen=True)
class Order:
    number: int
    wards: tuple[int, ...]
    issued_at: float
    expires_at: float

    def message(self) -> bytes:
        """The exact bytes every official signs (and every gateway checks)."""
        return DOMAIN + _ORDER.pack(self.number, self.expires_at, len(self.wards)) + bytes(self.wards)

    def text(self) -> str:
        wards = ", ".join(str(w) for w in self.wards)
        return (f"ORDER #{self.number}: switch off every non-critical home in wards {wards}. Hospitals, water pumps and "
                f"traffic signals stay ON (every gateway refuses to switch them off). Valid until minute {self.expires_at:.0f}.")


@dataclass
class Officials:
    """SIMULATION ONLY: the three officials' private keys (each on its own token in real life).

    Kept as raw 32-byte keys, not key objects, so the prepared demo city can be saved (pickled)."""
    private: dict[str, bytes] = field(default_factory=lambda: {o: os.urandom(32) for o in OFFICIALS})

    def sign(self, official: str, order: Order) -> bytes:
        if official not in self.private:
            raise KeyError(f"unknown official {official}")
        return Ed25519PrivateKey.from_private_bytes(self.private[official]).sign(order.message())

    def public_keys(self) -> dict[str, bytes]:
        return {o: Ed25519PrivateKey.from_private_bytes(k).public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
                for o, k in self.private.items()}


@dataclass
class EmergencyVerifier:
    """Lives inside each ward gateway. Holds only the officials' PUBLIC keys."""
    public: dict[str, bytes]
    used_orders: set[int] = field(default_factory=set)

    def check(self, order: Order, signatures: dict[str, bytes], ward: int, now: float) -> tuple[bool, str]:
        """(ok, reason). The order number is used up only when the order is accepted."""
        if ward not in order.wards:
            return False, "NOT_THIS_WARD"
        if order.number in self.used_orders:
            return False, "ORDER_REUSED"
        if now > order.expires_at:
            return False, "ORDER_EXPIRED"
        missing = [o for o in OFFICIALS if o not in signatures]
        if missing:
            return False, "MISSING_SIGNATURE:" + ",".join(missing)
        for o in OFFICIALS:
            try:
                Ed25519PublicKey.from_public_bytes(self.public[o]).verify(signatures[o], order.message())
            except InvalidSignature:
                return False, f"BAD_SIGNATURE:{o}"
        self.used_orders.add(order.number)
        return True, "VERIFIED_3_OF_3"
