"""Phase 3: the bad network (like a radio link in Bengaluru rain).

Every message handed to the link can be:
  * dropped     - lost forever
  * delayed     - arrives a few ticks late, so messages can arrive out of order
  * duplicated  - arrives twice (the network "helpfully" re-sends)
  * corrupted   - a few random bits flip (noise); the seal will catch this as TAG_FAIL

All of it is driven by a seeded random generator, so a demo is repeatable.
Turn the knobs up on stage to show the gateway still copes.
"""

from __future__ import annotations

import heapq
import random
from dataclasses import dataclass, field


@dataclass
class LinkConfig:
    drop: float = 0.0            # chance a message is lost
    duplicate: float = 0.0       # chance a message arrives twice
    corrupt: float = 0.0         # chance a message gets bit-flipped by noise
    delay: float = 0.0           # chance a message is late
    max_delay_ticks: int = 3     # how late a late message can be
    seed: int = 1

    @classmethod
    def perfect(cls) -> "LinkConfig":
        return cls()

    @classmethod
    def bengaluru_rain(cls) -> "LinkConfig":
        """A realistic bad day."""
        return cls(drop=0.03, duplicate=0.01, corrupt=0.01, delay=0.05)


@dataclass
class LinkStats:
    sent: int = 0
    dropped: int = 0
    duplicated: int = 0
    corrupted: int = 0
    delayed: int = 0
    delivered: int = 0


@dataclass
class Link:
    config: LinkConfig = field(default_factory=LinkConfig)
    down: bool = False                                    # outage switch: drop everything
    stats: LinkStats = field(default_factory=LinkStats)

    def __post_init__(self) -> None:
        self._rng = random.Random(self.config.seed)
        self._queue: list[tuple[int, int, bytes]] = []    # (arrival tick, order, packet)
        self._order = 0

    def send(self, packet: bytes, now: int) -> None:
        """Hand a message to the network at tick `now`."""
        cfg, rng = self.config, self._rng
        self.stats.sent += 1
        if self.down or rng.random() < cfg.drop:
            self.stats.dropped += 1
            return

        copies = 1
        if rng.random() < cfg.duplicate:
            copies = 2
            self.stats.duplicated += 1

        for _ in range(copies):
            data = packet
            if rng.random() < cfg.corrupt:
                data = self._flip_bits(packet)
                self.stats.corrupted += 1
            arrive = now
            if rng.random() < cfg.delay:
                arrive += rng.randint(1, cfg.max_delay_ticks)
                self.stats.delayed += 1
            heapq.heappush(self._queue, (arrive, self._order, data))
            self._order += 1

    def deliver(self, now: int) -> list[bytes]:
        """Everything that has arrived by tick `now`, in arrival order."""
        out = []
        while self._queue and self._queue[0][0] <= now:
            out.append(heapq.heappop(self._queue)[2])
        self.stats.delivered += len(out)
        return out

    def in_flight(self) -> int:
        return len(self._queue)

    def _flip_bits(self, packet: bytes) -> bytes:
        data = bytearray(packet)
        for _ in range(self._rng.randint(1, 3)):
            i = self._rng.randrange(len(data) * 8)
            data[i // 8] ^= 1 << (i % 8)
        return bytes(data)
