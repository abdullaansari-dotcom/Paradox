"""Phase 5: the meter's own safety rules for ON/OFF commands.

The seal proves WHO sent a command, not that it is SENSIBLE
("authenticated is not the same as safe"). So even a perfectly sealed
command is refused if:

  * it is a REPLAY        - its token is older than one already used
  * it has EXPIRED        - it arrived after its "valid until" time
  * TOO_MANY_SWITCHES     - more than 4 real switches in the last hour
                            (rapid on/off damages appliances, and smells of an attack)
  * a critical building (hospital, signals, pump) is told OFF by one person:
    it waits for a SECOND, separate confirmation from a DIFFERENT operator
    (the two-person rule, like a bank locker that needs two keys)

Duplicates (same token again, because an ACK was lost and the city resent) are
answered with the SAME result as before and never switch twice.
"""

from __future__ import annotations

from collections import deque
from dataclasses import dataclass, field

from silentshield.crypto.packet import Action, CmdResult, Command

MAX_SWITCHES_PER_HOUR = 4
CONFIRM_WINDOW_MIN = 10        # the second key must arrive within 10 minutes of the first


@dataclass
class Pending:
    """A critical-building OFF waiting for its second key."""
    approver: int
    until: float


@dataclass
class RelaySafety:
    critical: bool = False
    last_counter: int = 0
    last_result: CmdResult | None = None
    switch_times: deque = field(default_factory=deque)
    pending_off: Pending | None = None

    def decide(self, counter: int, cmd: Command, relay_on: bool, now: float) -> tuple[CmdResult, bool | None]:
        """Return (result, new relay state or None if the relay must not move)."""
        # duplicate of the last command: same answer, never switch twice
        if counter == self.last_counter and self.last_result is not None:
            return self.last_result, None
        if counter < self.last_counter:
            return CmdResult.REPLAY, None

        result, new_state = self._judge(cmd, relay_on, now)
        self.last_counter, self.last_result = counter, result      # token is used up either way
        return result, new_state

    def _judge(self, cmd: Command, relay_on: bool, now: float) -> tuple[CmdResult, bool | None]:
        if now > cmd.expires_at:
            return CmdResult.EXPIRED, None

        if cmd.confirm:
            p = self.pending_off
            ok = (cmd.action is Action.OFF and p is not None
                  and cmd.approver != p.approver and now <= p.until)
            if not ok:
                return CmdResult.BAD_CONFIRM, None
            self.pending_off = None
        elif self.critical and cmd.action is Action.OFF and relay_on:
            self.pending_off = Pending(cmd.approver, now + CONFIRM_WINDOW_MIN)
            return CmdResult.NEEDS_SECOND_KEY, None

        want_on = cmd.action is Action.ON
        if want_on == relay_on:
            return CmdResult.DONE, None                                # already there: nothing to do

        while self.switch_times and self.switch_times[0] <= now - 60:
            self.switch_times.popleft()
        if len(self.switch_times) >= MAX_SWITCHES_PER_HOUR:
            return CmdResult.TOO_MANY_SWITCHES, None
        self.switch_times.append(now)
        return CmdResult.DONE, want_on
