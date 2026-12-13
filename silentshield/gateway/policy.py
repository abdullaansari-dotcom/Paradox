"""Phase 4: the gateway's rules (no crypto here, just common sense).

* RateLimiter  - a token bucket per meter: normal meters talk once per 15 min,
                 so a burst of hundreds of messages is a flood or seal-guessing.
* TotalTracker - "does the number make sense?" Running totals never go down,
                 and can't jump more than the building could physically use.
                 Compared in TOKEN order, not arrival order, so a late message
                 with a smaller total is not mistaken for "going down".
* AlertRules   - reject every bad message, but only wake a human for PATTERNS
                 (one TAG_FAIL is rain; five in an hour is someone guessing).
"""

from __future__ import annotations

import bisect
from collections import defaultdict, deque
from dataclasses import dataclass, field

# Max energy per 15-minute slot before a reading is physically impossible.
MAX_WH_PER_SLOT = {
    "house": 10_000,          # 10 kWh in 15 min = 40 kW, far beyond any home
    "transformer": 250_000,   # 250 kWh in 15 min = 1 MW
}
SLOT_MINUTES = 15


# ---------------------------------------------------------------- rate limit
@dataclass
class RateLimiter:
    """Token bucket: each meter holds up to `capacity` tickets, refilled slowly.

    v5: only a message whose seal PROVED it came from this meter spends a ticket
    (checked right AFTER the seal). No ticket -> RATE_LIMIT, which now means the
    meter itself (or a copy with its key) is sending too fast.
    v4 spent the ticket before the seal, so a flood of fakes using a real meter's
    ID silenced that meter (red team R02). Fakes can't spend tickets any more.
    """
    capacity: float = 8
    refill_per_minute: float = 1 / 5          # one ticket every 5 minutes
    _tickets: dict[int, float] = field(default_factory=dict)
    _last: dict[int, float] = field(default_factory=dict)

    def allow(self, device_id: int, now: float) -> bool:
        tickets = self._tickets.get(device_id, self.capacity)
        last = self._last.get(device_id, now)
        tickets = min(self.capacity, tickets + (now - last) * self.refill_per_minute)
        self._last[device_id] = now
        if tickets < 1:
            self._tickets[device_id] = tickets
            return False
        self._tickets[device_id] = tickets - 1
        return True


# ---------------------------------------------------------------- sanity
@dataclass
class TotalTracker:
    """Recent accepted totals per meter, kept sorted by token number."""
    keep: int = 64
    _counters: dict[int, list[int]] = field(default_factory=lambda: defaultdict(list))
    _totals: dict[int, dict[int, int]] = field(default_factory=lambda: defaultdict(dict))

    def check(self, device_id: int, counter: int, total_wh: int, max_wh_per_token: int) -> str | None:
        """Return a problem name, or None if the total fits between its neighbours."""
        counters = self._counters[device_id]
        totals = self._totals[device_id]
        i = bisect.bisect_left(counters, counter)
        if i > 0:                                         # an earlier token we accepted
            before = counters[i - 1]
            if total_wh < totals[before]:
                return "TOTAL_WENT_DOWN"
            if total_wh - totals[before] > max_wh_per_token * (counter - before):
                return "IMPOSSIBLE_JUMP"
        if i < len(counters):                             # a later token already accepted (we're late)
            after = counters[i]
            if total_wh > totals[after]:
                return "TOTAL_WENT_DOWN"                  # the later one would then be going down
        return None

    def record(self, device_id: int, counter: int, total_wh: int) -> None:
        counters = self._counters[device_id]
        bisect.insort(counters, counter)
        self._totals[device_id][counter] = total_wh
        while len(counters) > self.keep:
            del self._totals[device_id][counters.pop(0)]

    def latest(self, device_id: int) -> tuple[int, int] | None:
        """(token, total) of the newest accepted reading."""
        counters = self._counters.get(device_id)
        if not counters:
            return None
        return counters[-1], self._totals[device_id][counters[-1]]


# ---------------------------------------------------------------- alerts
PATTERN_RULES = {
    # reason seen at the gateway : (how many, within how many minutes, alert name)
    "TAG_FAIL": (5, 60, "SEAL_GUESSING"),
    "TOO_OLD": (3, 60, "REPLAY_ATTACK"),
    "RATE_LIMIT": (10, 60, "FLOOD"),           # v5: a PROVEN meter (or its clone) sending too fast
}
ALERT_COOLDOWN_MIN = 60          # don't repeat the same alert for the same meter within an hour


@dataclass
class AlertRules:
    _history: dict[tuple[int, str], deque] = field(default_factory=lambda: defaultdict(deque))
    _last_alert: dict[tuple[int, str], float] = field(default_factory=dict)

    def observe(self, device_id: int, reason: str, now: float) -> str | None:
        """Feed every rejection in; returns an alert name when a pattern appears."""
        rule = PATTERN_RULES.get(reason)
        if rule is None:
            return None
        count, minutes, alert = rule
        times = self._history[(device_id, reason)]
        times.append(now)
        while times and times[0] < now - minutes:
            times.popleft()
        if len(times) >= count and self.may_alert(device_id, alert, now):
            return alert
        return None

    def may_alert(self, device_id: int, alert: str, now: float) -> bool:
        last = self._last_alert.get((device_id, alert))
        if last is not None and now - last < ALERT_COOLDOWN_MIN:
            return False
        self._last_alert[(device_id, alert)] = now
        return True
