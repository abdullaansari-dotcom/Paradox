"""Phase 6: trust scores (like a CIBIL score for meters) and line-hook watch.

Every house meter starts at 100.
  * blamed by the witness for an hour  -> drops fast  (10 + 10 x its share of the gap)
  * judged and NOT blamed               -> recovers slowly (+1 per hour, max 100)

  score >= 40  TRUSTED
  score <  40  SUSPECT      -> send an inspector
  score <  20  QUARANTINED  -> readings refused at the gateway (check 3);
                              no key is revoked or re-issued

Lose trust fast, earn it back slowly: one unlucky hour never quarantines an
honest home, but a meter that lies every hour sinks within ~5 hours.

Transformers get a separate watch: energy vanishing with NO meter explaining it
for 3 of the last 6 judged hours -> UNMETERED_LOAD alert (illegal hook on the line).
"""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass, field
from enum import Enum

START = 100.0
BLAME_BASE = 10.0
BLAME_PER_SHARE = 10.0
RECOVER_PER_HOUR = 1.0
SUSPECT_BELOW = 40.0
QUARANTINE_BELOW = 20.0

HOOK_HOURS = 3                 # unexplained hours ...
HOOK_LOOKBACK = 6              # ... out of the last this-many judged hours


class Trust(str, Enum):
    TRUSTED = "TRUSTED"
    SUSPECT = "SUSPECT"
    QUARANTINED = "QUARANTINED"


# Named (not lambda) defaults, so the prepared demo city can be saved with pickle (api/demo_prep.py).
def _start_score() -> float:
    return START


def _trusted() -> Trust:
    return Trust.TRUSTED


def _hook_history() -> deque:
    return deque(maxlen=HOOK_LOOKBACK)


@dataclass
class TrustBook:
    scores: dict[int, float] = field(default_factory=lambda: defaultdict(_start_score))
    status: dict[int, Trust] = field(default_factory=lambda: defaultdict(_trusted))
    blames: dict[int, int] = field(default_factory=lambda: defaultdict(int))

    def blame(self, device_id: int, share: float) -> Trust | None:
        self.blames[device_id] += 1
        self.scores[device_id] = max(0.0, self.scores[device_id] - (BLAME_BASE + BLAME_PER_SHARE * share))
        return self._update(device_id)

    def name_suspect(self, device_id: int) -> Trust | None:
        """Phase 6b: multi-day evidence named this home. Trust drops into SUSPECT."""
        self.scores[device_id] = min(self.scores[device_id], SUSPECT_BELOW - 1)
        return self._update(device_id)

    def reward(self, device_id: int) -> Trust | None:
        self.scores[device_id] = min(START, self.scores[device_id] + RECOVER_PER_HOUR)
        return self._update(device_id)

    def _update(self, device_id: int) -> Trust | None:
        """Returns the new status if it got WORSE (quarantine is never undone automatically)."""
        old = self.status[device_id]
        if old is Trust.QUARANTINED:
            return None
        s = self.scores[device_id]
        new = (Trust.QUARANTINED if s < QUARANTINE_BELOW
               else Trust.SUSPECT if s < SUSPECT_BELOW else Trust.TRUSTED)
        self.status[device_id] = new
        if new is not old and new is not Trust.TRUSTED:
            return new
        return None


@dataclass
class LineWatch:
    history: dict[int, deque] = field(default_factory=lambda: defaultdict(_hook_history))
    flagged: set[int] = field(default_factory=set)

    def observe(self, transformer_id: int, unexplained: bool) -> bool:
        """True the first time this transformer crosses the hook threshold."""
        h = self.history[transformer_id]
        h.append(unexplained)
        if sum(h) >= HOOK_HOURS and transformer_id not in self.flagged:
            self.flagged.add(transformer_id)
            return True
        return False
