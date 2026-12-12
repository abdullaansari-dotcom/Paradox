"""Phase 6: the transformer witness. Physics catches the liar that crypto can't.

Every hour, for every transformer:

    gap    = energy the transformer sent - energy all its houses reported
    excess = gap - the gap we EXPECT from normal line loss

Energy can't vanish, so a big excess means energy is being used without being
reported. Then: who?

  * Each house has HABITS: its usual energy for each hour of the day
    (learned only in clean hours, so a thief can't teach us his lie).
  * drop = usual - reported. A house whose drop EXPLAINS the excess is blamed
    (leave-one-out: "put this house's usual number back - does the gap close?").
  * Excess that no house explains = energy taken by someone with NO meter
    (an illegal hook on the line) -> flag the transformer, blame nobody.

The expected loss is LEARNED per transformer (`LossModel`): wires lose more
when busy, so it fits  loss% = a + b * energy_sent  from clean hours. Until it
has enough data it uses the engineering estimate (2.5-5%) with a wider margin.

Costs nothing on the meter: this is a few additions per hour at the gateway.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from silentshield.gateway.readings import ReadingBook
from silentshield.gateway.tracker import Tracker

SLOTS_PER_HOUR = 4
GRACE_SLOTS = 3                # wait for late messages (the link delays up to 3 slots)
GIVE_UP_SLOTS = 12             # still missing 3 hours later -> skip this hour

PRIOR_LOSS = 0.0375            # engineering estimate: 2.5% idle .. 5% busy
PRIOR_TOLERANCE = 0.016        # wide margin while we haven't learned this transformer yet
LEARNED_TOLERANCE = 0.008      # once learned, 0.8% of sent is "normal wobble"
MIN_FIT_HOURS = 24             # one day of clean hours before trusting the fit
MAX_NORMAL_LOSS = 0.065        # never accept a gap above this as "normal" (stops a day-one thief
                               # from teaching us that his theft is just line loss)
NOISE_FLOOR_KWH = 0.12         # tiny gaps are never worth judging
MAX_ERROR_FRACTION = 0.02      # filled-in readings worth more than 2% of the hour -> UNCERTAIN
MOSTLY_OFF = 0.5               # we switched off half the street or more (national emergency): the
                               # loss model was learned on a normal street, so don't judge, don't learn

HABIT_ALPHA = 0.3              # how fast a house's habits adapt (per day, per hour-of-day)
SUSPICIOUS_DROP_SPREADS = 2.5  # a drop must be this many "usual wobbles" to count


# ---------------------------------------------------------------- normal line loss
@dataclass
class LossModel:
    """Online least-squares fit of  loss_fraction = a + b * sent_kwh  (5 running sums)."""
    n: int = 0
    sx: float = 0.0
    sy: float = 0.0
    sxx: float = 0.0
    sxy: float = 0.0

    def learn(self, sent_kwh: float, loss_fraction: float) -> None:
        if loss_fraction > MAX_NORMAL_LOSS or loss_fraction < 0:
            return
        self.n += 1
        self.sx += sent_kwh
        self.sy += loss_fraction
        self.sxx += sent_kwh * sent_kwh
        self.sxy += sent_kwh * loss_fraction

    @property
    def learned(self) -> bool:
        return self.n >= MIN_FIT_HOURS

    def expected(self, sent_kwh: float) -> float:
        if not self.learned:
            return PRIOR_LOSS
        denom = self.n * self.sxx - self.sx * self.sx
        if denom <= 1e-9:
            return min(self.sy / self.n, MAX_NORMAL_LOSS)
        b = (self.n * self.sxy - self.sx * self.sy) / denom
        a = (self.sy - b * self.sx) / self.n
        return min(max(a + b * sent_kwh, 0.0), MAX_NORMAL_LOSS)

    def tolerance(self) -> float:
        return LEARNED_TOLERANCE if self.learned else PRIOR_TOLERANCE


# ---------------------------------------------------------------- house habits
@dataclass
class Habit:
    mean: float = 0.0
    spread: float = 0.0        # average distance from the mean (how wobbly this house is)
    n: int = 0


class Habits:
    """Each house's usual energy for each hour of the day (24 numbers + wobble)."""

    def __init__(self) -> None:
        self._h: dict[tuple[int, int], Habit] = {}

    def learn(self, device_id: int, hour_of_day: int, kwh: float) -> None:
        h = self._h.setdefault((device_id, hour_of_day), Habit())
        if h.n == 0:
            h.mean, h.spread = kwh, 0.25 * kwh
        else:
            h.spread += HABIT_ALPHA * (abs(kwh - h.mean) - h.spread)
            h.mean += HABIT_ALPHA * (kwh - h.mean)
        h.n += 1

    def usual(self, device_id: int, hour_of_day: int) -> Habit | None:
        h = self._h.get((device_id, hour_of_day))
        return h if h and h.n else None

    @staticmethod
    def wobble(h: Habit) -> float:
        return max(h.spread, 0.15 * h.mean, 0.04)


# ---------------------------------------------------------------- one hour's verdict
@dataclass
class HourReport:
    transformer_id: int
    hour: int                                  # hours since the simulation started
    status: str                                # CLEAN / THEFT / UNMETERED / MIXED / UNCERTAIN / INCOMPLETE
    sent_kwh: float = 0.0
    houses_kwh: float = 0.0
    expected_loss_kwh: float = 0.0
    excess_kwh: float = 0.0
    unexplained_kwh: float = 0.0
    blamed: list[tuple[int, float]] = field(default_factory=list)   # (house, share of the excess)
    judged: list[int] = field(default_factory=list)                  # houses that were checked
    tracker_events: list[tuple[str, int, dict]] = field(default_factory=list)   # Phase 6b

    @property
    def gap_fraction(self) -> float:
        return (self.sent_kwh - self.houses_kwh) / self.sent_kwh if self.sent_kwh else 0.0


class Witness:
    def __init__(self, topology: dict[int, list[int]], book: ReadingBook):
        self.topology = topology                         # transformer id -> its house ids
        self.book = book
        self.loss = {tid: LossModel() for tid in topology}
        self.habits = Habits()
        self.next_hour = {tid: 0 for tid in topology}
        self.reports: list[HourReport] = []
        self.tracker = Tracker(topology)                 # Phase 6b: multi-day evidence per home

    def judge_ready(self, now_slot: int, switched_off: set[int], quarantined: set[int]) -> list[HourReport]:
        """Judge every hour whose late messages have had time to arrive."""
        out = []
        for tid in self.topology:
            while True:
                hour = self.next_hour[tid]
                last_slot = (hour + 1) * SLOTS_PER_HOUR - 1
                if now_slot < last_slot + GRACE_SLOTS:
                    break
                report = self._judge(tid, hour, switched_off, quarantined)
                if report is None:
                    if now_slot < last_slot + GIVE_UP_SLOTS:
                        break                            # keep waiting for missing readings
                    report = HourReport(tid, hour, "INCOMPLETE")
                self.next_hour[tid] = hour + 1
                self.reports.append(report)
                out.append(report)
        return out

    # ------------------------------------------------------------ the balance
    def _judge(self, tid: int, hour: int, switched_off: set[int], quarantined: set[int]) -> HourReport | None:
        first, last = hour * SLOTS_PER_HOUR, (hour + 1) * SLOTS_PER_HOUR - 1
        hod = hour % 24
        t = self.book.energy(tid, first, last)
        if t is None:
            return None
        sent, error = t

        used: dict[int, float] = {}
        errors: dict[int, float] = {}
        for hid in self.topology[tid]:
            if hid in quarantined:
                # its readings are no longer trusted: stand in its usual habit (inspector is on the way)
                h = self.habits.usual(hid, hod)
                used[hid], errors[hid] = (h.mean, h.spread) if h else (0.0, 0.0)
                continue
            e = self.book.energy(hid, first, last)
            if e is None:
                return None
            used[hid], errors[hid] = e
        error += sum(errors.values())

        off = sum(1 for hid in self.topology[tid] if hid in switched_off)
        if off >= MOSTLY_OFF * len(self.topology[tid]):
            # e.g. a national emergency left only the hospital on: almost nothing flows, and the wire-loss
            # model (learned on a normal street) no longer fits. Judging it would invent missing energy.
            return HourReport(tid, hour, "UNCERTAIN", sent, sum(used.values()), 0.0, 0.0, judged=list(used))

        houses = sum(used.values())
        model = self.loss[tid]
        expected = model.expected(sent) * sent
        excess = (sent - houses) - expected
        report = HourReport(tid, hour, "CLEAN", sent, houses, expected, excess, judged=list(used))
        if error > max(NOISE_FLOOR_KWH, MAX_ERROR_FRACTION * sent):
            report.status = "UNCERTAIN"              # too many filled-in readings: don't judge, don't learn
            return report
        tol = max(NOISE_FLOOR_KWH, model.tolerance() * sent) + error

        # Phase 6b: multi-day evidence. Homes we can't read exactly this hour sit it out.
        skip = {h for h in used if h in quarantined or h in switched_off or errors[h] > 0}
        frozen = self.tracker.frozen(tid)                # case open: nobody teaches us a new "usual"
        report.tracker_events = self.tracker.observe(tid, hour, sent, excess, used, skip,
                                                     ready=model.learned)
        if not frozen:
            for hid, kwh in used.items():
                if hid not in skip:
                    self.tracker.learn(tid, hid, hod, kwh)

        if excess <= tol:
            if error == 0 and not frozen:            # learn only from hours we saw completely;
                # Phase 6b: not while a case is open (a thief must not teach us his theft is line loss)
                model.learn(sent, (sent - houses) / sent if sent else 0.0)
            for hid, kwh in used.items():
                if hid not in quarantined and hid not in switched_off and errors[hid] == 0:
                    self.habits.learn(hid, hod, kwh)     # hourly habits: unchanged from Phase 6
            return report

        # Something is missing. Who explains it?  (leave-one-out, greedy)
        candidates = []
        for hid, kwh in used.items():
            if hid in quarantined or hid in switched_off:
                continue
            h = self.habits.usual(hid, hod)
            if h is None:
                continue
            drop = h.mean - kwh
            if drop - errors[hid] > SUSPICIOUS_DROP_SPREADS * Habits.wobble(h):
                candidates.append((hid, drop))

        remaining = excess
        while candidates and remaining > tol:
            hid, drop = min(candidates, key=lambda c: abs(remaining - c[1]))
            if abs(remaining - drop) >= remaining - tol / 2:
                break                                    # putting his usual back doesn't close the gap
            candidates.remove((hid, drop))
            share = min(drop, remaining)
            report.blamed.append((hid, share / excess))
            remaining -= share

        report.unexplained_kwh = max(remaining, 0.0)
        hooked = remaining > tol
        if report.blamed and hooked:
            report.status = "MIXED"
        elif report.blamed:
            report.status = "THEFT"
        else:
            report.status = "UNMETERED"
        return report
