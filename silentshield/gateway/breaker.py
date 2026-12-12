"""Phase 5: the mass-blackout blocker (and staggered switch-on) at the gateway.

A single meter can't see the big picture; the gateway can. Every command for
its area passes through here before going on the air:

  OFF: if more than OFF_LIMIT (5%) of the area's meters were told OFF in the
       last 10 minutes -> HOLD every further OFF and alert. A supervisor must
       release them. So even a fully hacked control server, sending perfectly
       sealed commands, can only darken a small slice of the ward.

  A smart attacker knows rule 1 and sends exactly the limit every 10 minutes
  (Samuel, 12 Dec). Rule 1 alone would let him darken the whole ward in ~3.5 h.
  Two more rules close that:

  CREEPING: more than SLOW_LIMIT (10%) of the area told OFF within SLOW_WINDOW_MIN
       (60 min) -> HOLD + top-priority alert. Catches "3 every 10 minutes" at the
       third round (20 minutes in).
  DARK CAP: never more than DARK_CAP (20%) of the area switched OFF by remote
       command at the same time -> HOLD + top-priority alert. Catches even slower
       pacing (1 every 10 minutes passes the creeping rule, hits the cap in 2 h).
       Every ward is capped, so the whole city can never be more than 20% dark.

  ON:  after an outage, switching everyone on at once causes a huge surge
       (every fridge and AC starts together). ONs are let through in batches
       of 10% of the area every 5 minutes; the rest wait in a queue.
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field
from enum import Enum

from silentshield.crypto.packet import Action

OFF_LIMIT = 0.05               # max share of the area told OFF ...
OFF_WINDOW_MIN = 10            # ... within this many minutes
SLOW_LIMIT = 0.10              # max share of the area told OFF ...
SLOW_WINDOW_MIN = 60           # ... within an hour (creeping blackout)
DARK_CAP = 0.20                # max share of the area kept OFF by remote command at once
ON_BATCH = 0.10                # max share switched ON ...
ON_BATCH_EVERY_MIN = 5         # ... per this many minutes


class Gate(str, Enum):
    SEND = "SEND"              # goes on the air now
    HELD = "HELD"              # OFF blocked: needs a supervisor
    QUEUED = "QUEUED"          # ON delayed: will go out in a later batch
    REFUSED = "REFUSED"        # never allowed (an emergency OFF aimed at a hospital, pump or signal)


@dataclass
class CircuitBreaker:
    area_size: int
    _offs: deque = field(default_factory=deque)
    _ons: deque = field(default_factory=deque)
    held: list[tuple[int, bytes]] = field(default_factory=list)
    queued: deque = field(default_factory=deque)
    tripped: bool = False
    trip_reason: str | None = None                       # BURST | CREEPING | DARK_CAP
    slow_share: float = SLOW_LIMIT                       # set to 1.0 to switch the creeping rule off
    dark_share: float = DARK_CAP                         # set to 1.0 to switch the cap off (demo "before")
    _offs_hour: deque = field(default_factory=deque)
    off_now: set = field(default_factory=set)            # homes we told OFF and not ON again

    @property
    def off_limit(self) -> int:
        return max(1, math.floor(self.area_size * OFF_LIMIT))

    @property
    def slow_limit(self) -> int:
        return max(1, math.floor(self.area_size * self.slow_share))

    @property
    def dark_cap(self) -> int:
        return max(1, math.floor(self.area_size * self.dark_share))

    @property
    def on_batch(self) -> int:
        return max(1, math.floor(self.area_size * ON_BATCH))

    def submit(self, device_id: int, action: Action, packet: bytes, now: float) -> Gate:
        if action is Action.OFF:
            _prune(self._offs, now - OFF_WINDOW_MIN)
            _prune(self._offs_hour, now - SLOW_WINDOW_MIN)
            reason = (None if self.tripped else
                      "BURST" if len(self._offs) >= self.off_limit else
                      "CREEPING" if len(self._offs_hour) >= self.slow_limit else
                      "DARK_CAP" if len(self.off_now | {device_id}) > self.dark_cap else None)
            if not self.tripped and reason is None:
                self._offs.append(now)
                self._offs_hour.append(now)
                self.off_now.add(device_id)
                return Gate.SEND
            if not self.tripped:
                self.tripped, self.trip_reason = True, reason
            self.held.append((device_id, packet))
            return Gate.HELD

        self.off_now.discard(device_id)

        _prune(self._ons, now - ON_BATCH_EVERY_MIN)
        if not self.queued and len(self._ons) < self.on_batch:
            self._ons.append(now)
            return Gate.SEND
        self.queued.append((device_id, packet))
        return Gate.QUEUED

    def emergency_off(self, device_id: int) -> None:
        """A national-emergency OFF that the gateway has verified (3 of 3 signatures, see
        commands/emergency.py). It skips the 3 rules, but still counts as switched off, so
        normal OFFs stay capped afterwards and the switch-on is still staggered."""
        self.off_now.add(device_id)

    def on_room(self, now: float) -> int:
        """How many ONs may go out right now without breaking the staggered switch-on."""
        _prune(self._ons, now - ON_BATCH_EVERY_MIN)
        return 0 if self.queued else max(0, self.on_batch - len(self._ons))

    def room(self, now: float) -> int:
        """How many more OFFs may go out right now without breaking any of the 3 rules."""
        if self.tripped:
            return 0
        _prune(self._offs, now - OFF_WINDOW_MIN)
        _prune(self._offs_hour, now - SLOW_WINDOW_MIN)
        return max(0, min(self.off_limit - len(self._offs), self.slow_limit - len(self._offs_hour),
                          self.dark_cap - len(self.off_now)))

    def free_again_at(self) -> float | None:
        """City minute when a full window empties again (None: no time rule is full)."""
        times = []
        if len(self._offs) >= self.off_limit:
            times.append(self._offs[0] + OFF_WINDOW_MIN)
        if len(self._offs_hour) >= self.slow_limit:
            times.append(self._offs_hour[0] + SLOW_WINDOW_MIN)
        return max(times) if times else None

    def release_due(self, now: float) -> list[tuple[int, bytes]]:
        """Queued ONs whose batch slot has come."""
        _prune(self._ons, now - ON_BATCH_EVERY_MIN)
        out = []
        while self.queued and len(self._ons) < self.on_batch:
            out.append(self.queued.popleft())
            self._ons.append(now)
        return out

    def supervisor_release(self) -> list[tuple[int, bytes]]:
        """A human checked the situation and approves the held OFFs."""
        out, self.held = self.held, []
        self.tripped, self.trip_reason = False, None
        self._offs.clear()
        self._offs_hour.clear()
        self.off_now.update(dev for dev, _ in out)
        return out


def _prune(times: deque, older_than: float) -> None:
    while times and times[0] <= older_than:
        times.popleft()
