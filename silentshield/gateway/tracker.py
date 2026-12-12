"""Phase 6b: multi-day thief tracking (Samuel's design, 12 Dec).

The hourly witness (witness.py) judges ONE hour at a time. That catches big
thieves fast, but a home that hides 20% looks like a normal quiet hour, and
when 5 thieves share one transformer no single home explains the whole gap.

The key observation: honest homes swing BOTH ways around their usual
(-20%, +10%, 0, +30% ...). A thief is ALWAYS below his usual. Over days the
honest swings cancel out, the thief's deficit keeps piling up.

How it works, per transformer:

  1. WATCH   Every judged hour we add the transformer's missing energy
             (excess over normal line loss) to a 24-hour running sum.
             Honest hours scatter around 0; a steady thief pushes it up.
             When the last 24 hours are clearly short -> open a CASE.
  2. FREEZE  From that moment the homes on that transformer stop teaching the
             tracker their "usual" (a thief must not drag his own baseline down).
             The transformer's line-loss model is frozen too (theft must not
             be learned as "normal loss"). Cases only open once the line loss
             and most homes' usual are learned (about 2 days).
  3. OBSERVE For every home: add up what it reported and what it usually uses,
             hour by hour. deficit = 1 - reported / usual.
             The evidence is a z-score: how many "normal wobbles" the total
             shortfall is. Honest wobbles cancel, so their z stays small.
  4. NAME    After at least MIN_OBSERVE_HOURS, homes whose z and deficit are
             both high are named, biggest evidence first, and only while the
             named shortfalls still fit inside the energy that is actually
             missing (physics cap: we never blame more than went missing).
             Named -> SUSPECT ("send an inspector").
             Still clearly below after QUARANTINE_AFTER_HOURS -> QUARANTINED.
  5. CLOSE   When the transformer's last 24 hours balance again, the case closes.

Costs nothing on the meter: a handful of running sums per home at the gateway.
CS concept: CUSUM / sequential hypothesis testing (statistics), and
"accumulate evidence, then decide" like a running sum in a stream (DSA).
"""

from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass, field

# ---------------------------------------------------------------- knobs (calibrated, see tests)
WINDOW_HOURS = 24              # transformer watch window (judged hours)
MIN_WINDOW_HOURS = 12          # need this many judged hours before opening a case
OPEN_Z = 3.0                   # missing energy must be this many wobbles above zero
OPEN_MIN_FRACTION = 0.004      # ... and at least 0.4% of what the transformer sent
CLOSE_Z = 1.5                  # case closes when the window is back under this
HOUR_WOBBLE_FRACTION = 0.006   # one hour's normal excess wobble, as a share of sent
HOUR_WOBBLE_FLOOR = 0.03       # kWh

MIN_OBSERVE_HOURS = 24         # observe at least a day before naming anyone
NAME_Z = 2.5                   # evidence needed to name a home
NAME_MIN_DEFICIT = 0.12        # ... and it must be at least 12% below its usual
QUARANTINE_AFTER_HOURS = 60    # still clearly below after ~2.5 judged days -> quarantine
QUARANTINE_Z = 4.0
DIARY_DAYS = 15               # per-day street + home diary kept for the Proof graph
CAP_SLACK = 1.35               # named shortfalls may exceed the missing energy by 35% at most
                               # (the missing energy itself is measured with noise)

BASELINE_MIN_SAMPLES = 2       # per hour-of-day, before a home can be judged
MATURE_HOURS = 20              # a home is "known" once 20 of its 24 hours have a usual
MATURE_SHARE = 0.8             # a case can open once 80% of the transformer's homes are known
REL_SPREAD_FLOOR = 0.12        # every home wobbles at least 12% hour to hour
ABS_SPREAD_FLOOR = 0.03        # kWh


@dataclass
class _Cell:
    """Welford running mean/variance for one home at one hour of the day."""
    n: int = 0
    mean: float = 0.0
    m2: float = 0.0

    def add(self, x: float) -> None:
        self.n += 1
        d = x - self.mean
        self.mean += d / self.n
        self.m2 += d * (x - self.mean)


@dataclass
class Evidence:
    """Running evidence for one home since its transformer's case opened."""
    hours: int = 0
    reported: float = 0.0
    usual: float = 0.0
    noise_var: float = 0.0               # sum of each hour's own wobble^2
    per_hod: dict[int, int] = field(default_factory=dict)   # how often each hour-of-day was seen
    hours_below: int = 0
    daily: list[tuple[float, float]] = field(default_factory=list)   # (reported, usual) per observed day

    @property
    def deficit(self) -> float:
        return 1 - self.reported / self.usual if self.usual > 0 else 0.0


@dataclass
class Case:
    transformer_id: int
    opened_hour: int
    opened_missing_kwh: float
    houses: dict[int, Evidence] = field(default_factory=dict)
    missing_kwh: float = 0.0             # excess energy summed since the case opened
    hours: int = 0
    named: dict[int, int] = field(default_factory=dict)        # house -> hour named
    quarantined: dict[int, int] = field(default_factory=dict)  # house -> hour quarantined
    closed_hour: int | None = None

    @property
    def open(self) -> bool:
        return self.closed_hour is None


class Tracker:
    """Multi-day evidence per home, opened per transformer when energy keeps going missing."""

    def __init__(self, topology: dict[int, list[int]]):
        self.topology = topology
        self.cells: dict[tuple[int, int], _Cell] = {}
        self.window: dict[int, deque] = {tid: deque(maxlen=WINDOW_HOURS) for tid in topology}
        self.cases: dict[int, Case] = {}               # open case per transformer
        self.history: list[Case] = []                  # every case ever opened (newest last)
        # diary[tid][day] = {"sent", "missing", "hours", "houses": {hid: [reported, usual]}}.
        # Always on (not only during a case), so the Proof graph can show normal days too.
        self.diary: dict[int, dict[int, dict]] = {tid: {} for tid in topology}

    # ------------------------------------------------------------ baselines
    def frozen(self, tid: int) -> bool:
        return tid in self.cases

    def learn(self, tid: int, hid: int, hod: int, kwh: float) -> None:
        """Teach a home's usual. Not while its transformer has an open case."""
        if self.frozen(tid):
            return
        self.cells.setdefault((hid, hod), _Cell()).add(kwh)

    def mature(self, tid: int) -> bool:
        """Enough history to judge: most homes have a usual for most hours of the day."""
        homes = self.topology[tid]
        ok = sum(1 for hid in homes
                 if sum(1 for hod in range(24)
                        if (c := self.cells.get((hid, hod))) and c.n >= BASELINE_MIN_SAMPLES) >= MATURE_HOURS)
        return ok >= MATURE_SHARE * len(homes)

    def _rel_var(self, hid: int) -> float:
        """This home's typical hour-to-hour wobble, pooled over all 24 hours of the day."""
        num = den = 0.0
        for hod in range(24):
            c = self.cells.get((hid, hod))
            if c and c.n >= 2 and c.mean > 0:
                num += c.m2 / (c.mean * c.mean)
                den += c.n - 1
        rel = num / den if den else 0.0
        return max(rel, REL_SPREAD_FLOOR ** 2)

    def _usual(self, hid: int, hod: int) -> tuple[float, float, int] | None:
        c = self.cells.get((hid, hod))
        if c is None or c.n < BASELINE_MIN_SAMPLES:
            return None
        var = max(self._rel_var(hid) * c.mean * c.mean, ABS_SPREAD_FLOOR ** 2)
        return c.mean, var, c.n

    # ------------------------------------------------------------ evidence
    def z(self, hid: int, ev: Evidence) -> float:
        """Shortfall measured in wobbles: hour noise + uncertainty of the baseline itself."""
        base_var = 0.0
        for hod, k in ev.per_hod.items():
            u = self._usual(hid, hod)
            if u is not None:
                base_var += k * k * u[1] / u[2]
        sd = math.sqrt(ev.noise_var + base_var)
        return (ev.usual - ev.reported) / sd if sd > 0 else 0.0

    def observe(self, tid: int, hour: int, sent: float, excess: float,
                used: dict[int, float], skip: set[int], ready: bool = True) -> list[tuple[str, int, dict]]:
        """Feed one judged (complete, certain) hour. Returns events:
        ("CASE_OPENED", tid, info), ("NAMED", hid, info), ("QUARANTINE", hid, info), ("CASE_CLOSED", tid, info).
        """
        events: list[tuple[str, int, dict]] = []
        self._write_diary(tid, hour, sent, excess, used, skip)
        wobble = max(HOUR_WOBBLE_FRACTION * sent, HOUR_WOBBLE_FLOOR)
        w = self.window[tid]
        w.append((excess, wobble * wobble, sent))
        miss = sum(e for e, _, _ in w)
        sd = math.sqrt(sum(v for _, v, _ in w))
        sent_sum = sum(s for _, _, s in w)
        window_z = miss / sd if sd else 0.0

        case = self.cases.get(tid)
        if case is None:
            # `ready`: the transformer's normal line loss is learned. Before that, "missing" energy
            # is only a guess, and freezing half-learned baselines would hurt honest homes.
            if (ready and self.mature(tid) and len(w) >= MIN_WINDOW_HOURS and window_z >= OPEN_Z
                    and miss >= OPEN_MIN_FRACTION * sent_sum):
                case = Case(tid, hour, round(miss, 3))
                self.cases[tid] = case
                self.history.append(case)
                events.append(("CASE_OPENED", tid, {"missing_kwh": round(miss, 2), "hours": len(w)}))
            return events

        # ---- a case is open: collect evidence for every home on this transformer
        case.hours += 1
        case.missing_kwh += excess
        hod = hour % 24
        for hid, kwh in used.items():
            if hid in skip:
                continue
            u = self._usual(hid, hod)
            if u is None:
                continue
            mean, var, _ = u
            ev = case.houses.setdefault(hid, Evidence())
            ev.hours += 1
            ev.reported += kwh
            ev.usual += mean
            ev.noise_var += var
            ev.per_hod[hod] = ev.per_hod.get(hod, 0) + 1
            ev.hours_below += kwh < mean
            day = case.hours // 24
            while len(ev.daily) <= day:
                ev.daily.append((0.0, 0.0))
            r, s = ev.daily[day]
            ev.daily[day] = (r + kwh, s + mean)

        if case.hours >= MIN_OBSERVE_HOURS:
            events += self._decide(case, hour)

        if case.hours >= MIN_OBSERVE_HOURS and window_z < CLOSE_Z and len(w) >= MIN_WINDOW_HOURS:
            case.closed_hour = hour
            del self.cases[tid]
            events.append(("CASE_CLOSED", tid, {"named": sorted(case.named), "hours": case.hours}))
        return events

    def _decide(self, case: Case, hour: int) -> list[tuple[str, int, dict]]:
        events = []
        ranked = sorted(((self.z(h, ev), h, ev) for h, ev in case.houses.items()), reverse=True)
        budget = max(case.missing_kwh, 0.0) * CAP_SLACK
        used_budget = sum(case.houses[h].usual - case.houses[h].reported for h in case.named)
        for z, hid, ev in ranked:
            if z < NAME_Z or ev.deficit < NAME_MIN_DEFICIT:
                break
            short = ev.usual - ev.reported
            if hid not in case.named:
                if used_budget + short > budget:
                    continue                          # physics: more blame than missing energy
                used_budget += short
                case.named[hid] = hour
                events.append(("NAMED", hid, self.info(hid, ev, z)))
            if (hid not in case.quarantined and case.hours >= QUARANTINE_AFTER_HOURS
                    and z >= QUARANTINE_Z):
                case.quarantined[hid] = hour
                events.append(("QUARANTINE", hid, self.info(hid, ev, z)))
        return events

    def _write_diary(self, tid: int, hour: int, sent: float, excess: float,
                     used: dict[int, float], skip: set[int]) -> None:
        """Day-by-day notes for the graph. A home counts only in hours where its usual is known
        (its usual is learned from EARLIER hours, so a reading is never compared with itself)."""
        days = self.diary[tid]
        day = hour // 24
        d = days.setdefault(day, {"sent": 0.0, "missing": 0.0, "hours": 0, "houses": {}})
        d["sent"] += sent
        d["missing"] += excess
        d["hours"] += 1
        hod = hour % 24
        for hid, kwh in used.items():
            if hid in skip:
                continue
            u = self._usual(hid, hod)
            if u is None:
                continue
            ru = d["houses"].setdefault(hid, [0.0, 0.0])
            ru[0] += kwh
            ru[1] += u[0]
        for old in [k for k in days if k <= day - DIARY_DAYS]:
            del days[old]

    def diary_view(self, tid: int) -> list[dict]:
        """One row per day: street balance + every home's % versus its own usual."""
        out = []
        for day in sorted(self.diary[tid]):
            d = self.diary[tid][day]
            homes = {str(h): round(r / u - 1, 3) for h, (r, u) in d["houses"].items() if u > 0}
            out.append({"day": day + 1, "hours": d["hours"], "sent_kwh": round(d["sent"], 2),
                        "missing_kwh": round(d["missing"], 2),
                        "missing_share": round(d["missing"] / d["sent"], 4) if d["sent"] else 0.0,
                        "homes": homes})
        return out

    @staticmethod
    def info(hid: int, ev: Evidence, z: float) -> dict:
        return {"deficit": round(ev.deficit, 3), "z": round(z, 1), "hours": ev.hours,
                "below_share": round(ev.hours_below / ev.hours, 2) if ev.hours else 0.0}

    # ------------------------------------------------------------ views for the API
    def case_view(self, case: Case) -> dict:
        houses = []
        for hid, ev in case.houses.items():
            houses.append({
                "house": hid, "deficit": round(ev.deficit, 3), "z": round(self.z(hid, ev), 1),
                "hours": ev.hours, "below_share": round(ev.hours_below / ev.hours, 2) if ev.hours else 0.0,
                "daily": [{"reported": round(r, 2), "usual": round(u, 2)} for r, u in ev.daily],
                "named_hour": case.named.get(hid), "quarantined_hour": case.quarantined.get(hid),
            })
        houses.sort(key=lambda h: -h["z"])
        return {"transformer_id": case.transformer_id, "opened_hour": case.opened_hour,
                "observed_hours": case.hours, "observed_days": round(case.hours / 24, 1),
                "missing_kwh": round(case.missing_kwh, 2), "open": case.open,
                "closed_hour": case.closed_hour, "houses": houses}
