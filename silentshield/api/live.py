"""Phase 9: the LIVE city, the one the UI watches and the judges poke.

`LiveCity` wraps one long-running `Simulation` and adds what a control room needs:

    tick()          move the city forward one 15-minute slot, return what changed
    command()       send a sealed ON/OFF (Stop-and-Wait, through the circuit breaker)
    release_held()  supervisor approves OFFs the breaker held
    steal()/hook()/open_cover()   live attacks on THIS city (so the map reacts)
    set_outage()/set_weather()    break the network on stage
    state()         everything the map needs, as plain JSON-ready dicts

The attack lab (`attacks/lab.py`) is different: each lab attack runs on its own
fresh city and returns a card. The live city is for the "watch it happen" moment.

Commands, step by step:
  issuer seals it -> gateway breaker (SEND / HELD / QUEUED) -> radio down to the meter
  -> meter safety rules decide -> meter seals an ACK -> gateway checks the ACK's seal
  -> issuer closes the command. No ACK (outage)? The issuer resends the same bytes next tick.
"""

from __future__ import annotations

import hashlib
from collections import Counter
from dataclasses import dataclass, field

from silentshield.attacks.lab import Card
from silentshield.commands.emergency import OFFICIAL_NAMES, OFFICIALS, VALID_MIN, EmergencyVerifier, Officials, Order
from silentshield.commands.issuer import CommandIssuer
from silentshield.crypto.keys import epoch_of, ratchet
from silentshield.crypto.packet import Action, CmdResult, MsgClass, encode_total, seal_message
from silentshield.gateway.breaker import Gate
from silentshield.gateway.witness import HourReport
from silentshield.grid.model import WARD_NAMES
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

OFF_REPORT = "OFF_REPORT"      # a verified reading from a switched-off meter ("still off"), counted apart

WEATHER = {"perfect": LinkConfig.perfect, "rain": LinkConfig.bengaluru_rain}
MAX_FEED_EVENTS = 60               # events per tick pushed to the browser (the rest stay in the log)


def report_dict(r: HourReport) -> dict:
    return {
        "transformer_id": r.transformer_id, "hour": r.hour, "status": r.status,
        "sent_kwh": round(r.sent_kwh, 3), "houses_kwh": round(r.houses_kwh, 3),
        "expected_loss_kwh": round(r.expected_loss_kwh, 3), "excess_kwh": round(r.excess_kwh, 3),
        "unexplained_kwh": round(r.unexplained_kwh, 3), "gap_fraction": round(r.gap_fraction, 4),
        "blamed": [{"house": h, "share": round(s, 3)} for h, s in r.blamed],
    }


@dataclass
class LiveCity:
    weather: str = "perfect"
    seed: int = 42
    sim: Simulation = field(init=False)
    issuer: CommandIssuer = field(init=False)
    outage: bool = False
    last_report: dict[int, dict] = field(default_factory=dict)     # transformer -> latest hour verdict
    _event_cursor: int = 0
    _alert_cursor: int = 0
    _last_meter_view: dict[int, dict] = field(default_factory=dict)
    demo: dict | None = None        # the "slow thieves" demo of the Proof tab (simulation only)
    # national emergency (commands/emergency.py): 3 officials' keys, the open order, who is dark
    officials: Officials = field(default_factory=Officials)
    emergency_order: Order | None = None
    emergency_sigs: dict[str, bytes] = field(default_factory=dict)
    emergency_last: dict | None = None                 # result of the last "execute" press
    off_reports: int = 0                                 # verified "still off" readings since start
    emergency_done: tuple[Order, dict] | None = None   # last accepted order + signatures (for the replay try)
    emergency_dark: set[int] = field(default_factory=set)      # homes switched off by the order
    restoring: list[int] = field(default_factory=list)         # homes waiting to be switched back ON
    clone_kits: dict[int, tuple[bytes, int]] = field(default_factory=dict)  # v5: the thief's copied key
    last_key_change: dict | None = None                        # v5: result of the last "Change key"
    _orders: int = 0

    def __post_init__(self) -> None:
        self.sim = Simulation(link=WEATHER[self.weather](), master_seed=self.seed)
        self.issuer = CommandIssuer(self.sim.store)
        public = self.officials.public_keys()
        critical = {hid for hid, h in self.sim.city.houses.items() if h.critical}
        for g in self.gateway.wards.values():                  # each gateway gets only the PUBLIC keys
            g.emergency = EmergencyVerifier(dict(public))
            g.protected = set(critical)                        # + the list of sites it must never darken
        self._last_meter_view = {m["id"]: m for m in self.meters()}

    # ------------------------------------------------------------ time
    @property
    def gateway(self):
        return self.sim.gateway

    def clock(self) -> dict:
        minute = int(self.sim.now)
        return {"slot": self.sim.slot, "minute": minute, "day": minute // 1440 + 1,
                "clock": f"{minute % 1440 // 60:02d}:{minute % 60:02d}",
                "second_key_wait": self.second_key_wait()}

    def second_key_wait(self) -> list[dict]:
        """Critical buildings whose OFF is waiting for a second, different operator.

        The two-person window is 10 minutes of CITY time. The live demo runs the
        city ~1,800x faster than real life, so the server holds the city clock
        while such a request is open (see Hub.ticker); otherwise a human could
        never click the second approval in time.
        """
        out = []
        for hid, h in self.sim.city.houses.items():
            if not h.critical:
                continue
            p = self.sim.fleet.meters[hid].safety.pending_off
            if p is not None and self.sim.now <= p.until:
                out.append({"device_id": hid, "label": h.label, "name": h.name,
                            "first_approver": p.approver, "until_minute": p.until})
        return out

    def tick(self) -> dict:
        """One 15-minute slot. Returns the 'what changed' message for the live feed."""
        reports = self.sim.step()
        now = self.sim.now
        acks = 0
        for d in self.sim.last_decisions:                       # verified ACKs close commands
            if d.accepted and d.msg_class is MsgClass.ACK and d.ack is not None and d.device_id is not None:
                acks += self.issuer.on_ack(d.device_id, d.ack)
        for dev, packet in self.issuer.resends(now):            # no ACK yet: same bytes again
            self._downlink(dev, packet)
        for dev, packet in self.gateway.breaker.release_due(now):   # staggered switch-on
            self._downlink(dev, packet)
        self._restore_step()
        for r in reports:
            self.last_report[r.transformer_id] = report_dict(r)
        verdicts = Counter(self._count_as(d) for d in self.sim.last_decisions)
        self.off_reports += verdicts.get(OFF_REPORT, 0)
        return {"type": "tick", **self.clock(), "verdicts": dict(verdicts), "acks_closed": acks,
                "reports": [report_dict(r) for r in reports], **self.news()}

    def _reason_counts(self) -> dict[str, int]:
        c = dict(self.gateway.log.reason_counts())
        if self.off_reports:
            c["ACCEPTED"] = c.get("ACCEPTED", 0) - self.off_reports
            c[OFF_REPORT] = self.off_reports
        return c

    def _count_as(self, d) -> str:
        """A reading from a meter we switched OFF still passes all 7 checks (that's how we KNOW it's off:
        a sealed report whose total stopped growing). It is not live usage, so it isn't counted as Verified."""
        if (d.accepted and d.msg_class is MsgClass.READING and d.device_id is not None
                and d.device_id in self.gateway.switched_off):
            return OFF_REPORT
        return d.verdict.value

    def news(self) -> dict:
        """New events, new alerts and meters that changed since the last call."""
        log = self.gateway.log
        events = log.events_since(self._event_cursor, limit=10**9)
        if events:
            self._event_cursor = events[-1]["id"]
        alerts = log.alerts_since(self._alert_cursor)
        if alerts:
            self._alert_cursor = alerts[-1]["id"]
        changed = []
        for m in self.meters():
            old = self._last_meter_view.get(m["id"])
            if old is None or _differs(old, m):
                changed.append(m)
            self._last_meter_view[m["id"]] = m
        return {"events": events[-MAX_FEED_EVENTS:], "events_total": len(events),
                "cases": self.cases(), "scoreboard": self.scoreboard(),
                "alerts": alerts, "changed": changed, "link": self.link_view(),
                "breaker": self.breaker_view(), "commands": self.commands_view(),
                "gateways": self.gateways_view(), "emergency": self.emergency_view()}

    # ------------------------------------------------------------ commands
    def command(self, device_id: int, action: Action, approver: int = 1, confirm: bool = False) -> dict:
        if device_id not in self.sim.city.houses:
            raise KeyError(f"house {device_id} does not exist")
        now = self.sim.now
        packet = self.issuer.issue(device_id, action, now, approver=approver, confirm=confirm)
        if packet is None:
            return {"device_id": device_id, "issued": False,
                    "why": "Stop-and-Wait: this meter still has a command waiting for its ACK"}
        gate = self.gateway.send_command(device_id, action, packet, now)
        if gate is Gate.HELD:
            # Held for a supervisor: NOT in flight. Otherwise the ARQ resend would carry it past the
            # breaker, and by the time a supervisor approves, its 10-minute validity is long gone.
            self.issuer.outstanding.pop(device_id, None)
        delivered = self._downlink(device_id, packet) if gate is Gate.SEND else False
        result = self.issuer.results.get(device_id)
        status = (result.name if gate is Gate.SEND and device_id not in self.issuer.outstanding
                  else "WAITING_FOR_ACK" if gate is Gate.SEND else gate.value)
        return {"device_id": device_id, "issued": True, "action": action.name, "gate": gate.value,
                "reached_meter": delivered, "status": status}

    CLONE_HOUSE = 47                 # W1-T4-H02, same house as the Proof clone story (attacks/smart.py)

    def clone_live(self, house_id: int | None = None) -> dict:
        """Simulation: a clone with this meter's copied key sends the meter's NEXT message number first.

        Its seal is valid, so the gateway accepts it for now. Within the next 15-minute slot the real
        meter sends its own message with that same number but different content: two valid messages,
        one number, means two devices share the key -> CLONE_DETECTED, meter blocked, top alert.
        """
        hid = house_id or self.CLONE_HOUSE
        meter = self.sim.fleet.meters.get(hid)
        if meter is None or hid not in self.sim.city.houses:
            raise KeyError(f"house {hid} does not exist")
        token = meter.counter + 1                                   # the number the real meter uses next
        fake_total = int(meter.total_wh) + 1                        # "almost nothing used since last time"
        stolen = meter._key_for(token)
        self.clone_kits[hid] = (stolen, meter.current_epoch)       # v5: the thief keeps this copy
        fake = seal_message(stolen, MsgClass.READING, hid, token, encode_total(fake_total))
        verdict = self.gateway.receive(fake, self.sim.now).verdict.value
        return {"house": hid, "label": self.sim.city.houses[hid].label, "token": token,
                "fake_total_wh": fake_total, "verdict": verdict}

    # ------------------------------------------------------------ v5: change a stolen key
    def change_key(self, house_id: int) -> dict:
        """v5: send one meter a brand-new key inside a sealed command.

        The gateway keeps the old key until the first message sealed with the NEW key
        arrives (here: the meter's ACK), then retires the old key. A block for
        CLONE_DETECTED is lifted at that moment, because the clone only has the old key."""
        house = self.sim.city.houses.get(house_id)
        meter = self.sim.fleet.meters.get(house_id)
        if house is None or meter is None:
            raise KeyError(f"house {house_id} does not exist")
        if meter.tampered:
            raise PermissionError("this meter's cover was opened and its keys wiped: an inspector must "
                                  "fit a new meter on site")
        now = self.sim.now
        old_fp = _fingerprint(meter.flash.key)
        was_blocked = self.gateway.quarantined.get(house_id)
        start, new_key = self.gateway.begin_rekey(house_id, now)
        packet = self.issuer.issue_rekey(house_id, new_key, start, now)
        if packet is None:
            self.sim.store.cancel_rekey(house_id)
            return {"house": house_id, "issued": False,
                    "why": "Stop-and-Wait: this meter still has a command waiting for its ACK"}
        delivered = self._downlink(house_id, packet)
        state = self.sim.store.rekey_state(house_id)
        confirmed = delivered and state.get("pending_from_epoch") is None and \
            self.issuer.results.get(house_id) is CmdResult.DONE
        result = self.issuer.results.get(house_id)
        self.last_key_change = {
            "house": house_id, "label": house.label, "name": house.name, "issued": True,
            "reached_meter": delivered, "confirmed": bool(confirmed),
            "status": result.name if hasattr(result, "name") else str(result),
            "start_epoch": start, "first_message": start * 96,
            "old_key": old_fp, "new_key": _fingerprint(new_key) if confirmed else None,
            "changes": state.get("changes", 0),
            "was_blocked": was_blocked,
            "unblocked": was_blocked == "CLONE_DETECTED" and house_id not in self.gateway.quarantined,
            "command_bytes": len(packet),
        }
        return self.last_key_change

    def clone_retry(self, house_id: int | None = None) -> dict:
        """v5 simulation: the thief tries again with the key copied before the change."""
        hid = house_id or self.CLONE_HOUSE
        kit = self.clone_kits.get(hid)
        meter = self.sim.fleet.meters.get(hid)
        if kit is None or meter is None:
            raise KeyError(f"no copied key for house {hid}: run the clone first")
        key, epoch = kit
        token = meter.counter + 1                                   # the clone copies the next number
        target = epoch_of(token)
        for _ in range(max(0, target - epoch)):                     # the thief ratchets their copy forward too
            key = ratchet(key)
        fake = seal_message(key, MsgClass.READING, hid, token, encode_total(int(meter.total_wh) + 1))
        verdict = self.gateway.receive(fake, self.sim.now).verdict.value
        old = seal_message(kit[0], MsgClass.READING, hid, kit[1] * 96 + 95, encode_total(1))
        old_verdict = self.gateway.receive(old, self.sim.now).verdict.value
        return {"house": hid, "label": self.sim.city.houses[hid].label, "token": token,
                "verdict": verdict, "old_epoch_verdict": old_verdict,
                "key_changes": self.sim.store.rekey_state(hid).get("changes", 0)}

    def block(self, house_id: int) -> dict:
        """Operator blocks (quarantines) one meter by hand: from now on its readings are refused.

        Any ordinary home in any ward, so the demo isn't limited to the prepared thieves. Critical
        buildings can't be blocked by one operator. Switching it OFF is a separate step that still
        obeys the 3 rules (see switch_off_caught)."""
        house = self.sim.city.houses.get(house_id)
        if house is None:
            raise KeyError(f"house {house_id} does not exist")
        if house.critical:
            raise PermissionError(f"{house.name or house.label} is a critical building: one operator can't block it")
        self.gateway.quarantine(house_id, "OPERATOR", self.sim.now)
        return {"house": house_id, "label": house.label, "blocked": True, **self.caught_view()}

    def unblock(self, house_id: int) -> dict:
        """Operator lifts a block (e.g. the inspector found nothing). Readings are accepted again.
        A meter that was switched off stays off until someone switches it back ON."""
        house = self.sim.city.houses.get(house_id)
        if house is None:
            raise KeyError(f"house {house_id} does not exist")
        gw = self.gateway.gateway_for(house_id)
        why = gw.quarantined.pop(house_id, None)
        if why is not None:
            self.gateway.log.event(self.sim.now, house_id, None, "OPERATOR", True, "UNBLOCKED", f"was {why}")
        return {"house": house_id, "label": house.label, "blocked": False, "was": why, **self.caught_view()}

    def caught_view(self) -> dict:
        """Blocked (quarantined) homes, and whether the operator may switch them off right now."""
        gw, city, now = self.gateway, self.sim.city, self.sim.now
        homes = []
        for hid in sorted(gw.quarantined):
            house = city.houses.get(hid)
            if house is None:
                continue
            b = gw.gateway_for(hid).breaker
            homes.append({"id": hid, "label": house.label, "name": house.name,
                          "why": gw.quarantined[hid], "critical": house.critical,
                          "off": hid in gw.switched_off, "held": any(d == hid for d, _ in b.held),
                          "room": b.room(now), "free_at": b.free_again_at()})
        return {"now": now, "homes": homes, "off_limit": gw.breaker.off_limit // max(1, len(gw.wards))}

    def switch_off_caught(self, ids: list[int] | None = None) -> dict:
        """Operator: switch OFF the blocked homes, as many as the mass-blackout rules allow RIGHT NOW.

        Plays inside the rules, so the breaker never trips: at most 3 per ward in any 10 minutes,
        the rest wait for the next window. Critical buildings are skipped: they need a second
        officer, from the building's own panel.
        """
        gw, city, now = self.gateway, self.sim.city, self.sim.now
        sent, waiting = [], []
        for hid in sorted(gw.quarantined):
            house = city.houses.get(hid)
            if ids is not None and hid not in ids:
                continue
            if house is None or house.critical or hid in gw.switched_off or hid in self.issuer.outstanding:
                continue
            if gw.gateway_for(hid).breaker.room(now) > 0 and self.command(hid, Action.OFF).get("gate") == "SEND":
                sent.append(hid)
            else:
                waiting.append(hid)
        return {"sent": sent, "waiting": waiting, **self.caught_view()}

    def release_held(self) -> dict:
        released = self.gateway.breaker.supervisor_release()
        now = self.sim.now
        for dev, old in released:
            # The supervisor approves NOW, so the order goes out fresh (new token, new 10-minute
            # validity). The held bytes have usually expired. Held commands are always OFFs.
            self.issuer.outstanding.pop(dev, None)
            fresh = self.issuer.issue(dev, Action.OFF, now)
            self._downlink(dev, fresh if fresh is not None else old)
        self.gateway.log.event(self.sim.now, None, None, "COMMAND", True, "SUPERVISOR_RELEASE",
                               f"{len(released)} held OFFs approved")
        return {"released": len(released)}

    # ------------------------------------------------------------ national emergency (3 of 3)
    def emergency_new(self) -> dict:
        """The control room writes a new order for every ward. Nobody has signed it yet."""
        self._orders += 1
        now = self.sim.now
        self.emergency_order = Order(self._orders, tuple(sorted(self.gateway.wards)), now, now + VALID_MIN)
        self.emergency_sigs = {}
        self.emergency_last = None
        return self.emergency_view()

    def emergency_sign(self, official: str) -> dict:
        """SIMULATION: this official signs the open order with their own private key."""
        if self.emergency_order is None:
            raise KeyError("no open order: write one first")
        self.emergency_sigs[official] = self.officials.sign(official, self.emergency_order)
        return self.emergency_view()

    def emergency_execute(self, forge: str | None = None, replay: bool = False, sneak_critical: bool = False) -> dict:
        """Send the order + signatures to every ward gateway. Each one checks all 3 itself.

        forge="HOME_MINISTER": a hacked control room fakes that signature with its own key.
        replay=True: someone re-sends the last order that was already carried out.
        sneak_critical=True: a hacked control room also sends OFF to the hospitals, pumps and signals;
        the gateways must refuse those even though the order's signatures are valid."""
        if replay:
            if self.emergency_done is None:
                raise KeyError("no order has been carried out yet")
            order, sigs = self.emergency_done[0], dict(self.emergency_done[1])
        else:
            if self.emergency_order is None:
                raise KeyError("no open order: write one first")
            order, sigs = self.emergency_order, dict(self.emergency_sigs)
        if forge:
            from silentshield.commands.emergency import Officials as _Fake
            sigs[forge] = _Fake().sign(forge, order)               # signed with the wrong (attacker's) key
        now = self.sim.now
        gws = self.gateway
        wards, all_ok = [], True
        for w, g in gws.wards.items():
            if w in gws.down:
                wards.append({"ward": w, "name": WARD_NAMES.get(w, f"Ward {w}"), "ok": False, "reason": "GATEWAY_DOWN"})
                all_ok = False
                continue
            ok, reason = g.emergency.check(order, sigs, w, now)
            row = {"ward": w, "name": WARD_NAMES.get(w, f"Ward {w}"), "ok": ok, "reason": reason, "off": 0, "kept_on": [],
                   "critical_refused": []}
            if ok:
                for hid, h in self.sim.city.houses.items():
                    if h.ward != w:
                        continue
                    if h.critical:
                        row["kept_on"].append(h.name or h.label)
                        if sneak_critical:                          # the cheat: try to darken it anyway
                            packet = self.issuer.issue(hid, Action.OFF, now)
                            if packet is not None and g.send_emergency_off(hid, packet, now) is Gate.REFUSED:
                                self.issuer.outstanding.pop(hid, None)    # never sent on the air
                                row["critical_refused"].append(h.name or h.label)
                        continue
                    if hid in g.switched_off:
                        continue
                    self.issuer.outstanding.pop(hid, None)          # the emergency order replaces anything pending
                    packet = self.issuer.issue(hid, Action.OFF, now)
                    if packet is None:
                        continue
                    g.send_emergency_off(hid, packet, now)
                    self._downlink(hid, packet)
                    self.emergency_dark.add(hid)
                    self.restoring = [x for x in self.restoring if x != hid]
                    row["off"] += 1
                row["confirmed_off"] = sum(1 for hid, h in self.sim.city.houses.items()
                                           if h.ward == w and hid in g.switched_off)
            else:
                all_ok = False
            wards.append(row)
        if all_ok:
            self.emergency_done = (order, sigs)
            self.emergency_order, self.emergency_sigs = None, {}
            gws.log.alert(now, None, "NATIONAL_EMERGENCY",
                          f"order #{order.number} verified 3 of 3 by every gateway: "
                          f"{sum(r['off'] for r in wards)} homes switched off, critical buildings kept ON")
        else:
            why = "; ".join(f"ward {r['ward']}: {r['reason']}" for r in wards if not r["ok"])
            gws.log.alert(now, None, "EMERGENCY_REFUSED", f"order #{order.number} refused ({why})")
        self.emergency_last = {"order": order.number, "ok": all_ok, "forged": forge, "replay": replay, "wards": wards}
        return self.emergency_view()

    def emergency_lift(self) -> dict:
        """End the emergency: homes come back ON in batches (10% of a ward every 5 minutes)."""
        self.restoring = sorted(h for h in self.emergency_dark if h in self.gateway.switched_off)
        self.emergency_dark = set()
        self.gateway.log.event(self.sim.now, None, None, "COMMAND", True, "EMERGENCY_LIFTED",
                               f"{len(self.restoring)} homes to switch back on in batches")
        self._restore_step()
        return self.emergency_view()

    def _restore_step(self) -> None:
        """Each slot: switch ON as many waiting homes as each ward's staggered switch-on allows."""
        if not self.restoring:
            return
        now, gws = self.sim.now, self.gateway
        keep = []
        room = {w: g.breaker.on_room(now) for w, g in gws.wards.items()}
        for hid in self.restoring:
            w = gws.ward_of.get(hid)
            if hid not in gws.switched_off:
                continue                                        # already back on
            if room.get(w, 0) > 0 and hid not in self.issuer.outstanding:
                if self.command(hid, Action.ON).get("gate") == "SEND":
                    room[w] -= 1
                    continue
            keep.append(hid)
        self.restoring = keep

    def emergency_waiting(self) -> bool:
        """An order is open and still valid: the server holds the city clock so people can sign."""
        return self.emergency_order is not None and self.sim.now <= self.emergency_order.expires_at

    def emergency_view(self) -> dict:
        o = self.emergency_order
        gws = self.gateway
        dark = sum(1 for h in self.sim.city.houses if h in gws.switched_off)
        return {
            "officials": [{"key": k, "name": OFFICIAL_NAMES[k], "public_key": self.officials.public_keys()[k].hex()[:16],
                           "signed": k in self.emergency_sigs,
                           "signature": self.emergency_sigs[k].hex()[:24] if k in self.emergency_sigs else None}
                          for k in OFFICIALS],
            "order": None if o is None else {"number": o.number, "text": o.text(), "wards": list(o.wards),
                                             "expires_at": o.expires_at, "expired": self.sim.now > o.expires_at,
                                             "message_hex": o.message().hex()},
            "last": self.emergency_last,
            "dark_by_order": len(self.emergency_dark & gws.switched_off),
            "restoring": len(self.restoring),
            "homes": len(self.sim.city.houses),
            "dark_now": dark,
            "can_replay": self.emergency_done is not None,
            "now": self.sim.now,
        }

    def _downlink(self, device_id: int, packet: bytes) -> bool:
        """Command down to the meter and its ACK straight back up.

        A command round trip takes seconds in real life, far less than one
        15-minute reading slot, so it finishes right here instead of waiting for
        the next tick (otherwise a hospital's second key, which must come within
        10 minutes, could never arrive in time). The ACK still goes through the
        gateway's full checks. Losing it is modelled by the outage switch: then
        the issuer resends next tick and the meter answers EXPIRED or repeats itself.
        """
        if self.outage:
            return False                                         # lost; the issuer will resend
        ack = self.sim.fleet.meters[device_id].handle_command(packet, self.sim.now)
        if ack is not None:
            d = self.gateway.receive(ack, self.sim.now)
            if d.accepted and d.ack is not None:
                self.issuer.on_ack(device_id, d.ack)
        return True

    # ------------------------------------------------------------ live attacks + network knobs
    def steal(self, house_id: int, fraction: float) -> dict:
        if house_id not in self.sim.city.houses:
            raise KeyError(f"house {house_id} does not exist")
        self.sim.steal(house_id, fraction)
        return {"house": house_id, "hides": fraction}

    def hook(self, transformer_id: int, kw: float) -> dict:
        if transformer_id not in self.sim.city.transformers:
            raise KeyError(f"transformer {transformer_id} does not exist")
        self.sim.hook(transformer_id, kw)
        return {"transformer": transformer_id, "kw": kw}

    def open_cover(self, device_id: int) -> dict:
        meter = self.sim.fleet.meters.get(device_id)
        if meter is None:
            raise KeyError(f"meter {device_id} does not exist")
        alarm = meter.open_cover()
        if alarm is not None:
            self.sim.link.send(alarm, now=self.sim.slot)         # the last words travel like any message
        return {"device_id": device_id, "alarm_sent": alarm is not None}

    def set_outage(self, down: bool) -> dict:
        self.outage = down
        self.sim.link.down = down
        return {"outage": down}

    def set_weather(self, name: str) -> dict:
        if name not in WEATHER:
            raise KeyError(f"weather must be one of {sorted(WEATHER)}")
        self.weather = name
        self.sim.link.config = WEATHER[name]()
        return {"weather": name}

    # ------------------------------------------------------------ views (JSON-ready)
    def meters(self) -> list[dict]:
        gw, city, fleet = self.gateway, self.sim.city, self.sim.fleet
        out = []
        for hid, h in city.houses.items():
            m = fleet.meters[hid]
            latest = gw.latest_total(hid)
            out.append({
                "id": hid, "role": "house", "label": h.label, "kind": h.kind, "name": h.name,
                "ward": h.ward, "transformer_id": h.transformer_id, "critical": h.critical,
                "trust": round(gw.trust.scores.get(hid, 100.0), 1),
                "status": _house_status(gw, hid),
                "quarantine_reason": gw.quarantined.get(hid),
                "relay_on": hid not in gw.switched_off,           # what the gateway KNOWS (from ACKs)
                "total_wh": latest[1] if latest else None,        # last verified running total
                "truth": {"relay_on": m.relay_on, "hides": m.under_report, "cover_open": m.tampered},
                "key_changes": self.sim.store.rekey_state(hid).get("changes", 0),
            })
        for tid, t in city.transformers.items():
            m = fleet.meters[tid]
            latest = gw.latest_total(tid)
            out.append({
                "id": tid, "role": "transformer", "label": t.label, "kind": "transformer", "name": "",
                "ward": t.ward, "transformer_id": tid, "critical": False, "trust": None,
                "status": "QUARANTINED" if tid in gw.quarantined else
                ("UNMETERED_LOAD" if tid in gw.flagged_lines else "OK"),
                "quarantine_reason": gw.quarantined.get(tid), "relay_on": True,
                "total_wh": latest[1] if latest else None,
                "truth": {"hook_kw": fleet.hooks.get(tid, 0.0), "cover_open": m.tampered},
            })
        return out

    def link_view(self) -> dict:
        s = self.sim.link.stats
        return {"weather": self.weather, "outage": self.outage, "in_flight": self.sim.link.in_flight(),
                "sent": s.sent, "dropped": s.dropped, "duplicated": s.duplicated,
                "corrupted": s.corrupted, "delayed": s.delayed, "delivered": s.delivered}

    def breaker_view(self) -> dict:
        b = self.gateway.breaker
        return {"tripped": b.tripped, "held": len(b.held), "queued": len(b.queued),
                "off_limit": b.off_limit, "on_batch": b.on_batch, "tripped_wards": b.tripped_wards()}

    def gateways_view(self) -> list[dict]:
        gws = self.gateway
        return [{"ward": w, "name": WARD_NAMES.get(w, f"Ward {w}"), "up": w not in gws.down,
                 "devices": len(g.roles), "memory_bytes": g.memory_bytes(),
                 "quarantined": len(g.quarantined), "breaker_tripped": g.breaker.tripped}
                for w, g in gws.wards.items()]

    def set_gateway(self, ward: int, up: bool) -> dict:
        self.gateway.set_down(ward, not up, self.sim.now)
        return {"ward": ward, "up": up}

    def commands_view(self) -> dict:
        return {"waiting": [{"device_id": o.device_id, "action": o.action.name, "tries": o.tries}
                            for o in self.issuer.outstanding.values()],
                "results": {str(dev): (r.name if hasattr(r, "name") else str(r))
                            for dev, r in self.issuer.results.items()}}

    # ------------------------------------------------------------ Proof tab: the slow-thief demo
    DEMO_TRANSFORMER = 9002          # W1-T2 in Jayanagar (no critical building on it)

    def start_slow_thieves(self, transformer_id: int | None = None, homes: int = 5,
                           fraction: float = 0.2) -> dict:
        """Simulation: rig `homes` ordinary homes on one street to hide `fraction` of their usage."""
        city = self.sim.city
        tid = transformer_id or self.DEMO_TRANSFORMER
        if tid not in city.transformers:
            raise KeyError(f"transformer {tid} does not exist")
        if self.demo:
            self.stop_slow_thieves()
        ordinary = [h for h in city.transformers[tid].house_ids if not city.houses[h].critical]
        thieves = ordinary[:homes]
        for h in thieves:
            self.sim.steal(h, fraction)
        self.demo = {"transformer": tid, "thieves": thieves, "fraction": fraction,
                     "start_hour": int(self.sim.now) // 60, "stopped": False}
        return self.slow_thieves_view()

    def stop_slow_thieves(self) -> dict:
        if self.demo:
            for h in self.demo["thieves"]:
                self.sim.steal(h, 0.0)
            self.demo["stopped"] = True
        return self.slow_thieves_view()

    def _ward_witness(self, tid: int):
        return self.gateway.wards[self.sim.city.transformers[tid].ward].witness

    def slow_thieves_view(self) -> dict:
        """Everything the Proof graph needs: the street's day-by-day balance, every home's % versus
        its own usual, and what the guard decided (flagged / named / quarantined) and when."""
        city, gw = self.sim.city, self.gateway
        tid = self.demo["transformer"] if self.demo else self.DEMO_TRANSFORMER
        t = city.transformers[tid]
        witness = self._ward_witness(tid)
        tracker = witness.tracker
        cases = [c for c in tracker.history if c.transformer_id == tid]
        case = cases[-1] if cases else None
        thieves = set(self.demo["thieves"]) if self.demo else set()
        named = {} if case is None else case.named
        quarantined = {} if case is None else case.quarantined
        homes = []
        for hid in t.house_ids:
            h = city.houses[hid]
            status = _house_status(gw, hid)
            homes.append({
                "id": hid, "label": h.label, "kind": h.kind, "critical": h.critical,
                "rigged": hid in thieves,                                  # simulation truth
                "status": status,
                "named_day": named[hid] // 24 + 1 if hid in named else None,
                "quarantined_day": quarantined[hid] // 24 + 1 if hid in quarantined else None,
            })
        now_hour = int(self.sim.now) // 60
        blamed = [x for x in homes if x["status"] in ("SUSPECT", "QUARANTINED")]
        return {
            "active": bool(self.demo) and not self.demo["stopped"],
            "transformer": {"id": tid, "label": t.label, "ward_name": WARD_NAMES.get(t.ward, f"Ward {t.ward}")},
            "fraction": self.demo["fraction"] if self.demo else None,
            "start_day": self.demo["start_hour"] // 24 + 1 if self.demo else None,
            "day": now_hour // 24 + 1,
            "learned": {"line_loss": witness.loss[tid].learned, "homes_usual": tracker.mature(tid)},
            "case": None if case is None else {
                "opened_day": case.opened_hour // 24 + 1, "open": case.open,
                "closed_day": case.closed_hour // 24 + 1 if case.closed_hour is not None else None,
                "observed_days": round(case.hours / 24, 1), "missing_kwh": round(case.missing_kwh, 2)},
            "diary": tracker.diary_view(tid),
            "homes": homes,
            "caught": sum(1 for x in blamed if x["rigged"]),
            "thieves": len(thieves),
            "innocents_blamed": sum(1 for x in blamed if not x["rigged"]),
        }

    # ------------------------------------------------------------ Phase 6b cases (the payoff)
    def cases(self) -> list[dict]:
        """Every theft case: transformer flagged -> homes observed -> named -> inspector -> quarantined."""
        city, gw = self.sim.city, self.gateway
        out = []
        for ward_gw in gw.wards.values():
            if ward_gw.witness is None:
                continue
            tr = ward_gw.witness.tracker
            for case in tr.history:
                v = tr.case_view(case)
                t = city.transformers[case.transformer_id]
                v["label"] = t.label
                v["ward"] = t.ward
                v["ward_name"] = WARD_NAMES.get(t.ward, f"Ward {t.ward}")
                v["opened_minute"] = case.opened_hour * 60 + 60
                for h in v["houses"]:
                    hid = h["house"]
                    house = city.houses[hid]
                    h["label"] = house.label
                    h["kind"] = house.kind
                    h["state"] = ("QUARANTINED" if hid in gw.quarantined else
                                  "INSPECTOR_NEEDED" if _house_status(gw, hid) == "SUSPECT" else
                                  "OBSERVING" if case.open else "CLEARED")
                    h["truth_hides"] = self.sim.fleet.meters[hid].under_report   # god view only
                v["named"] = [h["house"] for h in v["houses"] if h["named_hour"] is not None]
                out.append(v)
        out.sort(key=lambda c: (not c["open"], -c["opened_hour"]))
        return out

    def scoreboard(self) -> dict:
        """Counts for the 'While you skipped' summary. innocents_blamed uses the simulation's truth."""
        gw, fleet = self.gateway, self.sim.fleet
        blamed = [hid for hid in self.sim.city.houses
                  if hid in gw.quarantined or _house_status(gw, hid) == "SUSPECT"]
        def honest(hid: int) -> bool:
            m = fleet.meters[hid]
            return m.under_report == 0 and not m.tampered
        return {
            "suspects": sum(1 for h in blamed if h not in gw.quarantined),
            "quarantined": sum(1 for h in blamed if h in gw.quarantined),
            "named": len(blamed),
            "innocents_blamed": sum(1 for h in blamed if honest(h)),
            "open_cases": sum(1 for c in self.cases() if c["open"]),
            "hooks_flagged": len(gw.flagged_lines),
        }

    def state(self) -> dict:
        city = self.sim.city
        return {
            **self.clock(),
            "wards": [{"id": w, "name": WARD_NAMES.get(w, f"Ward {w}"),
                       "transformers": [tid for tid, t in city.transformers.items() if t.ward == w]}
                      for w in sorted({t.ward for t in city.transformers.values()})],
            "transformers": [{"id": tid, "label": t.label, "ward": t.ward, "house_ids": list(t.house_ids),
                              "last_hour": self.last_report.get(tid)}
                             for tid, t in city.transformers.items()],
            "meters": self.meters(),
            "link": self.link_view(), "breaker": self.breaker_view(), "commands": self.commands_view(),
            "emergency": self.emergency_view(),
            "gateways": self.gateways_view(),
            "alerts": self.gateway.log.alerts_since(0),
            "reason_counts": self._reason_counts(),
            "gateway_memory_bytes": self.gateway.memory_bytes(),
            "cases": self.cases(), "scoreboard": self.scoreboard(),
            "version": "v5",
            "keys": self.keys_view(),
            "send_spread": dict(self.sim.send_spread, delay_max_s=self.sim.jitter_s),
            "last_key_change": self.last_key_change,
        }

    def keys_view(self) -> dict:
        """v5: who holds which key. Fingerprints only (never the keys themselves)."""
        keys = self.sim.store
        return {"master_on_gateways": False,
                "wards": [{"ward": w, "name": WARD_NAMES.get(w, f"Ward {w}"),
                           "ward_key": _fingerprint(keys.ward_store(w)._master),
                           "meters": len(self.gateway.wards[w].roles)}
                          for w in keys.wards],
                "changed": [{"house": h, "changes": n} for h in self.sim.city.houses
                            if (n := keys.rekey_state(h).get("changes", 0))]}


def card_message(card: Card) -> dict:
    return {"type": "attack", "card": card.to_dict()}


def _fingerprint(key: bytes | None) -> str | None:
    """A short public label for a key (first 4 bytes of its SHA-256), safe to show on screen."""
    if key is None:
        return None
    return hashlib.sha256(key).hexdigest()[:8]


def _house_status(gw, hid: int) -> str:
    if hid in gw.quarantined:
        return "QUARANTINED"
    status = gw.trust.status.get(hid)          # .get: don't create entries in the defaultdict
    return status.value if status is not None else "TRUSTED"


def _differs(a: dict, b: dict) -> bool:
    keys = ("trust", "status", "relay_on", "truth", "key_changes")
    return any(a.get(k) != b.get(k) for k in keys)
