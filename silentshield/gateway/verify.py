"""Phase 4: the gateway, the security guard at the ward's entrance.

Every message from the air goes through 7 checks, cheapest first, and is turned
away at the first one it fails:

  1. Is it a proper message?            MALFORMED / BAD_VERSION / BAD_CLASS
  2. Is it a meter we installed?        UNKNOWN_DEVICE
  3. Is the meter blocked?              QUARANTINED
  4. Seen this token before?            DUPLICATE / TOO_OLD        (look only, no ticking)
  5. Does the seal match? (crypto)      TAG_FAIL / EPOCH_TOO_FAR / RETIRED_KEY / CLONE_DETECTED
  6. Too many messages too fast?        RATE_LIMIT                 (v5: AFTER the seal)
  7. Does the number make sense?        TOTAL_WENT_DOWN / IMPOSSIBLE_JUMP
  -> ACCEPTED: only now is the window box ticked and the key checkpoint moved.

v5, "check the ID card before punching the ticket": the per-meter ticket (rate limit)
is spent only by messages whose seal PROVED they came from that meter. In v4 the
ticket was spent before the seal, so anyone could shout "I am meter 47" twenty times
and silence the real meter 47. Fakes now die at the seal check (crypto is cheap: the
bench measures thousands per second) and never touch a real meter's tickets.

Fakes are still counted, two ways:
  * per claimed meter:   5 broken seals in an hour  -> SEAL_GUESSING (names the target)
  * per ward gateway:   20 broken seals in an hour  -> WARD_SEAL_GUESSING, even when the
    attacker spreads the guesses over many meters so no single meter reaches 5.

Everything is written to the EventLog with its reason. Single rejections are
normal (rain, duplicates); alerts are raised only for patterns or for events
that can't happen by accident (clone, total going down, cover opened).

Run `python -m silentshield.gateway.verify` for one rainy simulated day.
"""

from __future__ import annotations

from collections import defaultdict, deque
from dataclasses import dataclass
from enum import Enum

from silentshield.crypto.keys import KeyStore, epoch_of
from silentshield.crypto.packet import (
    Ack, Action, AlarmCode, Header, MsgClass, Reason, decode_ack, decode_alarm, decode_total,
    open_message, peek_header,
)
from silentshield.gateway.breaker import CircuitBreaker, Gate
from silentshield.gateway.eventlog import EventLog
from silentshield.gateway.policy import (
    MAX_WH_PER_SLOT, AlertRules, RateLimiter, TotalTracker,
)
from silentshield.gateway.readings import ReadingBook
from silentshield.gateway.replay import ReplayWindow, Seen
from silentshield.gateway.trust import START as TRUST_START, LineWatch, Trust, TrustBook
from silentshield.gateway.witness import HourReport, Witness

SLOT_MINUTES = 15


class Verdict(str, Enum):
    ACCEPTED = "ACCEPTED"
    # check 1-2 (shared with packet.Reason)
    MALFORMED = "MALFORMED"
    BAD_VERSION = "BAD_VERSION"
    BAD_CLASS = "BAD_CLASS"
    UNKNOWN_DEVICE = "UNKNOWN_DEVICE"
    # check 3-5
    QUARANTINED = "QUARANTINED"
    RATE_LIMIT = "RATE_LIMIT"
    DUPLICATE = "DUPLICATE"
    TOO_OLD = "TOO_OLD"
    # check 6
    TAG_FAIL = "TAG_FAIL"
    EPOCH_TOO_FAR = "EPOCH_TOO_FAR"
    RETIRED_KEY = "RETIRED_KEY"            # v5: sealed with a key that was changed (a thief's copy)
    CLONE_DETECTED = "CLONE_DETECTED"
    # check 7
    TOTAL_WENT_DOWN = "TOTAL_WENT_DOWN"
    IMPOSSIBLE_JUMP = "IMPOSSIBLE_JUMP"
    # not a check: the ward's gateway is down, nobody heard the message (wards.py)
    NO_GATEWAY = "NO_GATEWAY"
    # not an attack: a blocked meter that WE switched off (verified ACK) keeps sending its
    # unchanged total. Ignored, logged, not counted as a rejection and never alerted on.
    DISCONNECTED = "DISCONNECTED"


# Problems that can't be caused by rain or a glitch: alert on the first one.
ALERT_IMMEDIATELY = {Verdict.CLONE_DETECTED, Verdict.TOTAL_WENT_DOWN, Verdict.IMPOSSIBLE_JUMP,
                     Verdict.RETIRED_KEY}

# v5: broken seals counted for the whole ward gateway, not per claimed meter ID.
# A rainy day breaks ~2-3 seals an hour per ward (radio noise), far below this.
WARD_SEAL_LIMIT = 20             # broken seals ...
WARD_SEAL_WINDOW_MIN = 60        # ... within this many minutes
REKEY_LEAD_EPOCHS = 1            # a new key starts this many epochs after the newest one we've seen


@dataclass(frozen=True)
class Decision:
    verdict: Verdict
    device_id: int | None = None
    counter: int | None = None
    msg_class: MsgClass | None = None
    total_wh: int | None = None
    alarm: AlarmCode | None = None
    ack: Ack | None = None
    alert: str | None = None

    @property
    def accepted(self) -> bool:
        return self.verdict is Verdict.ACCEPTED


class Gateway:
    def __init__(self, store: KeyStore, roles: dict[int, str], log: EventLog | None = None,
                 limiter: RateLimiter | None = None, topology: dict[int, list[int]] | None = None):
        self.store = store
        self.roles = roles                                   # device_id -> "house" / "transformer"
        self.log = log or EventLog()
        self.limiter = limiter or RateLimiter()
        self.windows: dict[int, ReplayWindow] = defaultdict(ReplayWindow)
        self.totals = TotalTracker()
        self.rules = AlertRules()
        self.quarantined: dict[int, str] = {}                # device_id -> why
        self.blocked_last: dict[int, bytes] = {}             # newest message refused while blocked (for resync)
        houses = sum(1 for r in roles.values() if r == "house")
        self.breaker = CircuitBreaker(area_size=max(houses, 1))
        # Phase 6: the transformer witness (only if we know which house hangs off which transformer)
        self.book = ReadingBook()
        self.witness = Witness(topology, self.book) if topology else None
        self.trust = TrustBook()
        self.lines = LineWatch()
        self.switched_off: set[int] = set()                  # learned from verified ACKs
        self.emergency = None
        self.protected: set[int] = set()       # critical sites (hospital, pumps, signals): set when installed
        self.broken_seals: deque[float] = deque()    # v5: times of broken seals at THIS gateway
        self._ward_alert_at: float | None = None

    @classmethod
    def for_city(cls, store: KeyStore, city, **kw) -> "Gateway":
        topology = {tid: list(t.house_ids) for tid, t in city.transformers.items()}
        return cls(store, cls.roles_from_city(city), topology=topology, **kw)

    # ------------------------------------------------------------ commands going OUT (Phase 5)
    def send_emergency_off(self, device_id: int, packet: bytes, now: float) -> Gate:
        """An OFF under a national-emergency order this gateway has ALREADY verified (3 of 3).
        The caller must have called self.emergency.check() first; nothing else gets here.

        Hard rule, checked HERE and not trusted to the control room: a national emergency never
        switches off a hospital, water pump or traffic signal. Valid signatures don't change that."""
        if device_id in self.protected:
            self.log.event(now, device_id, None, "COMMAND", False, "CMD_REFUSED", "emergency OFF to a critical building")
            self.log.alert(now, device_id, "EMERGENCY_CRITICAL_REFUSED",
                           "an emergency order tried to switch off a critical building: refused by the gateway")
            return Gate.REFUSED
        self.breaker.emergency_off(device_id)
        self.log.event(now, device_id, None, "COMMAND", True, "CMD_EMERGENCY", "OFF")
        return Gate.SEND

    def send_command(self, device_id: int, action: Action, packet: bytes, now: float) -> Gate:
        """Every outgoing command passes the mass-blackout blocker first."""
        was_tripped = self.breaker.tripped
        gate = self.breaker.submit(device_id, action, packet, now)
        self.log.event(now, device_id, None, "COMMAND", gate is Gate.SEND, f"CMD_{gate.value}",
                       action.name)
        if gate is Gate.HELD and not was_tripped:
            b = self.breaker
            if b.trip_reason == "CREEPING":
                self.log.alert(now, None, "CREEPING_BLACKOUT",
                               f"OFFs kept coming just under the 10-min limit: more than {b.slow_limit} "
                               f"in 1 hour. Every further OFF is held for a supervisor")
            elif b.trip_reason == "DARK_CAP":
                self.log.alert(now, None, "BLACKOUT_CAP_REACHED",
                               f"{len(b.off_now)} of {b.area_size} homes already switched off by command "
                               f"(cap {b.dark_cap}, 20%). Every further OFF is held for a supervisor")
            else:
                self.log.alert(now, None, "MASS_DISCONNECT_BLOCKED",
                               f"more than {b.off_limit} OFFs in 10 min")
        return gate

    @staticmethod
    def roles_from_city(city) -> dict[int, str]:
        roles = {hid: "house" for hid in city.houses}
        roles.update({tid: "transformer" for tid in city.transformers})
        return roles

    # ------------------------------------------------------------ the 7 checks
    def receive(self, packet: bytes, now: float) -> Decision:
        # 1. proper message?
        header = peek_header(packet)
        if isinstance(header, Reason):
            return self._reject(now, None, Verdict(header.value))
        if header.msg_class is MsgClass.COMMAND:
            return self._reject(now, header, Verdict.BAD_CLASS, "commands never travel meter -> gateway")

        dev = header.device_id
        # 2. installed meter?
        if dev not in self.store:
            return self._reject(now, header, Verdict.UNKNOWN_DEVICE)
        # 3. blocked? Its readings are refused. Its ACKs still go through checks 4-6, because the
        #    operator must be able to switch a blocked meter OFF and know that it worked.
        if dev in self.quarantined and header.msg_class is not MsgClass.ACK:
            if dev in self.switched_off:
                self.log.event(now, dev, header.counter, header.msg_class.name, False,
                               Verdict.DISCONNECTED.value, "blocked and switched off: ignored")
                return Decision(Verdict.DISCONNECTED, dev, header.counter, header.msg_class)
            self.blocked_last[dev] = packet
            return self._reject(now, header, Verdict.QUARANTINED, self.quarantined[dev])
        # 4. seen before? (look only)
        window = self.windows[dev]
        seen = window.check(header.counter, packet)
        if seen is Seen.TOO_OLD:
            return self._reject(now, header, Verdict.TOO_OLD)
        if seen is Seen.SAME:
            return self._reject(now, header, Verdict.DUPLICATE, "identical copy (network)")

        # 5. seal (the crypto check). v5: BEFORE any ticket is spent.
        opened = open_message(packet, self.store.key_for)
        if not opened.ok and opened.reason.value == Verdict.TAG_FAIL.value:
            old_key = self.store.old_line_key(header)
            if old_key is not None:
                # a key change is pending: maybe the meter never received it and still uses the old line
                retry = open_message(packet, lambda h: old_key)
                if retry.ok:
                    self.store.cancel_rekey(dev)
                    self.log.event(now, dev, header.counter, "KEY", False, "REKEY_NOT_RECEIVED",
                                   "meter still uses its old key: key change cancelled, send it again")
                    opened = retry
        if not opened.ok:
            return self._reject(now, header, Verdict(opened.reason.value))
        if seen is Seen.DIFFERENT:
            # same token, different content, BOTH with valid seals: two devices share this key
            self.quarantine(dev, "CLONE_DETECTED", now)
            return self._reject(now, header, Verdict.CLONE_DETECTED,
                                "same token, different content, valid seal")

        # 6. flooding? Only a PROVEN message from this meter spends its ticket.
        if not self.limiter.allow(dev, now):
            return self._reject(now, header, Verdict.RATE_LIMIT, "this meter itself sends too fast")

        assert opened.payload is not None
        if header.msg_class is MsgClass.ALARM:
            code = decode_alarm(opened.payload)
            decision = self._accept(now, header, packet, alarm=code)
            if code is AlarmCode.COVER_OPEN:
                self.quarantine(dev, "COVER_OPEN", now)
            return decision

        if header.msg_class is MsgClass.ACK:
            ack = decode_ack(opened.payload)
            if ack.relay_on:
                self.switched_off.discard(dev)
            else:
                self.switched_off.add(dev)
            return self._accept(now, header, packet, ack=ack)

        # 7. does the number make sense?
        total = decode_total(opened.payload)
        limit = MAX_WH_PER_SLOT[self.roles.get(dev, "house")]
        problem = self.totals.check(dev, header.counter, total, limit)
        if problem:
            return self._reject(now, header, Verdict(problem), f"total {total} Wh")

        self.totals.record(dev, header.counter, total)
        self.book.record(dev, header.counter, int(now // SLOT_MINUTES), total)
        return self._accept(now, header, packet, total=total)

    # ------------------------------------------------------------ outcomes
    def _accept(self, now: float, header: Header, packet: bytes, total: int | None = None,
                alarm: AlarmCode | None = None, ack: Ack | None = None) -> Decision:
        self.windows[header.device_id].mark(header.counter, packet)   # tick the box only now
        if self.store.mark_verified(header):                           # move key checkpoint only now
            self._key_changed(header.device_id, header.counter, now)
        if total is not None:
            detail = f"total {total} Wh"
        elif alarm is not None:
            detail = alarm.name
        elif ack is not None:
            detail = f"cmd #{ack.command_counter} {ack.result.name} relay={'ON' if ack.relay_on else 'OFF'}"
        else:
            detail = ""
        self.log.event(now, header.device_id, header.counter, header.msg_class.name, True,
                       Verdict.ACCEPTED.value, detail)
        return Decision(Verdict.ACCEPTED, header.device_id, header.counter, header.msg_class,
                        total, alarm, ack)

    def _key_changed(self, dev: int, counter: int, now: float) -> None:
        """v5: the first message under the NEW key arrived: the old key is retired."""
        self.log.event(now, dev, counter, "KEY", True, "KEY_CHANGED",
                       "first message under the new key: old key retired")
        if self.quarantined.get(dev) == "CLONE_DETECTED":
            # the clone only had the OLD key: from now on its messages fail at the seal
            del self.quarantined[dev]
            self.log.event(now, dev, None, "KEY", True, "UNBLOCKED",
                           "was CLONE_DETECTED: the copied key no longer works")

    def begin_rekey(self, device_id: int, now: float) -> tuple[int, bytes]:
        """v5: make a new key for one meter, starting just after the newest epoch we've seen."""
        start = epoch_of(self.windows[device_id].highest) + REKEY_LEAD_EPOCHS
        new_key = self.store.begin_rekey(device_id, start)
        self.log.event(now, device_id, None, "COMMAND", True, "CMD_REKEY",
                       f"new key starts at epoch {start} (message #{start * 96})")
        return start, new_key

    def _watch_broken_seals(self, now: float, detail: str) -> str | None:
        """v5: broken seals across the WHOLE ward, so spreading guesses over many IDs doesn't hide."""
        self.broken_seals.append(now)
        while self.broken_seals and self.broken_seals[0] < now - WARD_SEAL_WINDOW_MIN:
            self.broken_seals.popleft()
        if len(self.broken_seals) < WARD_SEAL_LIMIT:
            return None
        if self._ward_alert_at is not None and now - self._ward_alert_at < WARD_SEAL_WINDOW_MIN:
            return None
        self._ward_alert_at = now
        self.log.alert(now, None, "WARD_SEAL_GUESSING",
                       f"{len(self.broken_seals)} broken seals in {WARD_SEAL_WINDOW_MIN} min across this "
                       f"ward ({detail}): someone is guessing seals")
        return "WARD_SEAL_GUESSING"

    def _reject(self, now: float, header: Header | None, verdict: Verdict, detail: str = "") -> Decision:
        dev = header.device_id if header else None
        self.log.event(now, dev, header.counter if header else None,
                       header.msg_class.name if header else None, False, verdict.value, detail)
        alert = None
        ward_alert = (self._watch_broken_seals(now, f"latest aimed at #{dev}")
                      if verdict is Verdict.TAG_FAIL else None)
        if dev is not None:
            if verdict in ALERT_IMMEDIATELY:
                alert = verdict.value if self.rules.may_alert(dev, verdict.value, now) else None
            else:
                alert = self.rules.observe(dev, verdict.value, now)
            if alert:
                self.log.alert(now, dev, alert, detail)
        alert = alert or ward_alert
        return Decision(verdict, dev, header.counter if header else None,
                        header.msg_class if header else None, alert=alert)

    def unblock(self, device_id: int) -> str | None:
        """Lift a block. If the meter was blocked long enough that its key moved more than the
        normal look-ahead, catch the key up, proven by the meter's own newest sealed message."""
        why = self.quarantined.pop(device_id, None)
        if why is not None:
            # the operator's decision (inspector found nothing) clears the trust verdict too,
            # otherwise the screen keeps showing "blocked" while readings are already accepted
            self.trust.scores[device_id] = TRUST_START
            self.trust.status[device_id] = Trust.TRUSTED
        packet = self.blocked_last.pop(device_id, None)
        if packet is not None:
            header = peek_header(packet)
            if not isinstance(header, Reason):
                epoch = epoch_of(header.counter)
                self.store.resync(device_id, epoch,
                                  lambda key: open_message(packet, lambda h: key).ok)
        return why

    def quarantine(self, device_id: int, why: str, now: float) -> None:
        if device_id not in self.quarantined:
            self.quarantined[device_id] = why
            self.log.alert(now, device_id, f"QUARANTINED:{why}")

    # ------------------------------------------------------------ Phase 6: the witness
    def tick(self, now: float) -> list[HourReport]:
        """Call once per slot: judge finished hours, update trust, raise alerts."""
        if self.witness is None:
            return []
        reports = self.witness.judge_ready(int(now // SLOT_MINUTES), self.switched_off,
                                           set(self.quarantined))
        for r in reports:
            if r.status in ("INCOMPLETE", "UNCERTAIN"):
                continue
            blamed = dict(r.blamed)
            for hid in r.judged:
                if hid in self.quarantined:
                    continue
                change = (self.trust.blame(hid, blamed[hid]) if hid in blamed
                          else self.trust.reward(hid))
                if change is Trust.SUSPECT:
                    self.log.alert(now, hid, "THEFT_SUSPECT",
                                   f"trust {self.trust.scores[hid]:.0f}: send an inspector")
                elif change is Trust.QUARANTINED:
                    self.quarantine(hid, "TRUST_LOW", now)
            if r.status != "CLEAN" and r.blamed:
                names = ", ".join(f"#{h} ({s:.0%})" for h, s in r.blamed)
                self.log.event(now, r.transformer_id, None, "WITNESS", False, r.status,
                               f"hour {r.hour}: {r.excess_kwh:.2f} kWh missing, blamed {names}")
            unexplained = r.status in ("UNMETERED", "MIXED")
            if unexplained:
                self.log.event(now, r.transformer_id, None, "WITNESS", False, r.status,
                               f"hour {r.hour}: {r.unexplained_kwh:.2f} kWh taken by no meter")
            self._tracker_events(r, now)
            if self.lines.observe(r.transformer_id, unexplained):
                self.log.alert(now, r.transformer_id, "UNMETERED_LOAD",
                               "energy vanishing with no meter explaining it: inspect the line")
        return reports

    def _tracker_events(self, r: HourReport, now: float) -> None:
        """Phase 6b: turn multi-day evidence into alerts a human can act on."""
        for kind, dev, info in r.tracker_events:
            if kind == "CASE_OPENED":
                # an event, not an alert: nobody needs to act yet, the gateway starts observing
                self.log.event(now, dev, None, "WITNESS", False, "CASE_OPENED",
                               f"{info['missing_kwh']:.1f} kWh missing in {info['hours']} h: "
                               "observing every home on this transformer")
            elif kind == "NAMED":
                if dev in self.quarantined:
                    continue
                change = self.trust.name_suspect(dev)
                if change is Trust.SUSPECT:
                    self.log.alert(now, dev, "THEFT_SUSPECT",
                                   f"{info['deficit']:.0%} below its usual over {info['hours']} h "
                                   f"(below in {info['below_share']:.0%} of hours): send an inspector")
            elif kind == "QUARANTINE":
                self.trust.status[dev] = Trust.QUARANTINED
                self.quarantine(dev, "TRACKED_LOW", now)
            elif kind == "CASE_CLOSED":
                self.log.event(now, dev, None, "WITNESS", True, "CASE_CLOSED",
                               f"energy balances again after {info['hours']} h; named {info['named']}")

    # ------------------------------------------------------------ for later phases
    def latest_total(self, device_id: int) -> tuple[int, int] | None:
        return self.totals.latest(device_id)

    def memory_bytes(self) -> int:
        return sum(w.memory_bytes() for w in self.windows.values())


def _demo() -> None:
    from silentshield.crypto.keys import demo_master_key
    from silentshield.devices.fleet import Fleet
    from silentshield.grid.model import City
    from silentshield.net.link import Link, LinkConfig

    store = KeyStore(demo_master_key(42))
    city = City()
    fleet = Fleet(city, store)
    gw = Gateway(store, Gateway.roles_from_city(city))
    link = Link(LinkConfig.bengaluru_rain())
    for t in range(city.slots_per_day()):
        _, packets = fleet.step()
        for p in packets:
            link.send(p, now=t)
        for p in link.deliver(now=t):
            gw.receive(p, now=t * 15)
    gw.log.commit()

    s = link.stats
    print(f"One rainy day, {len(fleet.meters)} meters")
    print(f"  network: sent {s.sent}, dropped {s.dropped}, duplicated {s.duplicated}, "
          f"corrupted {s.corrupted}, delayed {s.delayed}")
    print("  gateway decisions:")
    for reason, n in gw.log.reason_counts().items():
        print(f"    {reason:<16} {n}")
    print(f"  alerts raised: {len(gw.log.alerts())}")
    print(f"  gateway window memory: {gw.memory_bytes():,} bytes for {len(gw.windows)} meters")


if __name__ == "__main__":
    _demo()
