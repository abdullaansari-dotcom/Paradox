"""Phase 4: the anti-replay window (one per meter).

Remembers, for each meter:
  * `highest`  - the highest token number accepted so far
  * `bitmap`   - 64 tick boxes for tokens highest-63 .. highest (bit 0 = highest)
  * `prints`   - a 4-byte fingerprint of each accepted message in the window

This is NOT an in-order delivery window (like TCP / Selective Repeat ARQ).
It never waits for missing tokens: readings are never resent, so waiting would
freeze the meter forever. A missing token's box simply stays empty; if the
message shows up late it is accepted, if not, nothing is lost (running totals).

Fingerprint = the message's own seal (last 4 bytes). Free: no extra hashing.
  same token + same fingerprint       -> network duplicate (drop quietly)
  same token + different fingerprint  -> maybe a CLONE (decided after the seal check)

Boxes are ticked ONLY via `mark()`, which the gateway calls after the seal is
verified, so a fake message can never claim a token number.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

WINDOW = 64
FINGERPRINT_BYTES = 4


class Seen(Enum):
    NEW = "NEW"                        # never seen, inside or ahead of the window
    SAME = "SAME"                      # seen before, identical bytes -> duplicate
    DIFFERENT = "DIFFERENT"            # seen before, different bytes -> check for clone
    TOO_OLD = "TOO_OLD"                # older than the window -> can't tell, refuse


def fingerprint(packet: bytes) -> bytes:
    return packet[-FINGERPRINT_BYTES:]


@dataclass
class ReplayWindow:
    highest: int = 0                                     # 0 = nothing accepted yet (tokens start at 1)
    bitmap: int = 0
    prints: dict[int, bytes] = field(default_factory=dict)

    def check(self, counter: int, packet: bytes) -> Seen:
        """Look only. Never changes anything."""
        if counter > self.highest:
            return Seen.NEW
        age = self.highest - counter
        if age >= WINDOW:
            return Seen.TOO_OLD
        if not (self.bitmap >> age) & 1:
            return Seen.NEW                              # a late message filling a gap
        return Seen.SAME if self.prints.get(counter) == fingerprint(packet) else Seen.DIFFERENT

    def mark(self, counter: int, packet: bytes) -> None:
        """Tick the box for a VERIFIED message and slide the window if needed."""
        if counter > self.highest:
            shift = counter - self.highest
            self.bitmap = ((self.bitmap << shift) | 1) & ((1 << WINDOW) - 1)
            self.highest = counter
            oldest = self.highest - WINDOW + 1
            for old in [c for c in self.prints if c < oldest]:
                del self.prints[old]
        else:
            self.bitmap |= 1 << (self.highest - counter)
        self.prints[counter] = fingerprint(packet)

    def memory_bytes(self) -> int:
        """Rough memory cost: 4 (highest) + 8 (bitmap) + 4 bytes per fingerprint."""
        return 4 + WINDOW // 8 + FINGERPRINT_BYTES * len(self.prints)
