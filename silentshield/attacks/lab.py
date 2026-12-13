"""Phase 7: the attack lab. One button per attack, for the judges to press.

Every attack runs on a FRESH simulated city, so attacks never affect each other,
and returns a Card:

    what the attacker did  ->  what the system did  ->  reason code  ->  stopped? how fast?

Plus a CONTROL run (no attack at all, rainy network) that must raise nothing:
this proves the alarms come from attacks, not from noise.

    python -m silentshield.attacks.lab          # print the table
    python -m silentshield.attacks.lab A7       # one attack
"""

from __future__ import annotations

import os
import random
import time
import sys
from collections import Counter
from dataclasses import asdict, dataclass, field

from silentshield.commands.issuer import CommandIssuer
from silentshield.crypto.keys import demo_master_key, derive_device_key
from silentshield.crypto.packet import (
    HEADER, TAG_BYTES, Action, CmdResult, MsgClass, decode_ack, encode_total, open_message, peek_header,
    seal_message,
)
from silentshield.gateway.breaker import Gate
from silentshield.net.link import LinkConfig
from silentshield.sim.runner import Simulation

VICTIM = 47            # an ordinary home
THIEF = 17             # a home on transformer W1-T2 (9002)
HOSPITAL = 1           # Jayanagar General Hospital


@dataclass
class Card:
    code: str
    title: str
    attacker: str                      # what the attacker did
    defence: str                       # what the system did
    reasons: dict[str, int]            # reason codes seen (gateway / meter), with counts
    alerts: list[str]                  # alerts raised for a human
    stopped: bool
    time_to_stop: str
    stopped_by: str                    # which part of the design (phase)
    notes: list[str] = field(default_factory=list)
    visual: dict = field(default_factory=dict)     # Phase 13: data for the 4-beat picture (real bytes, gates, series)

    def to_dict(self) -> dict:
        return asdict(self)


# ---------------------------------------------------------------- Phase 13: picture data
# The gateway's 7 checks in plain words (same order as gateway/verify.py).
# v5: the seal is checked BEFORE the "too fast?" ticket, so fakes can't spend a real meter's tickets.
GATES = ["Is it a real message?", "Is it one of our meters?", "Is the meter blocked?",
         "Is it new (not a repeat)?", "Does the seal match?", "Is it arriving too fast?",
         "Does the number make sense?"]
GATE_OF = {"MALFORMED": 1, "BAD_VERSION": 1, "BAD_CLASS": 1, "UNKNOWN_DEVICE": 2, "QUARANTINED": 3,
           "DUPLICATE": 4, "TOO_OLD": 4, "TAG_FAIL": 5, "EPOCH_TOO_FAR": 5, "RETIRED_KEY": 5,
           "CLONE_DETECTED": 5, "RATE_LIMIT": 6, "TOTAL_WENT_DOWN": 7, "IMPOSSIBLE_JUMP": 7}


def gates(stop: int | None) -> list[dict]:
    """The 7 checks for one message: passed before `stop`, stopped at `stop`, not reached after."""
    return [{"n": i, "name": name,
             "state": "pass" if stop is None or i < stop else "stop" if i == stop else "skip"}
            for i, name in enumerate(GATES, start=1)]


def packet_view(packet: bytes, highlight: list[int] | None = None) -> dict:
    """The real bytes on the air, split into labelled parts for the byte tiles."""
    h = peek_header(packet)
    seal = TAG_BYTES[h.msg_class] if hasattr(h, "msg_class") else 4
    n = len(packet)
    parts = [
        {"name": "Version", "start": 0, "end": 1, "readable": True},
        {"name": "Type", "start": 1, "end": 2, "readable": True},
        {"name": "Meter ID", "start": 2, "end": 4, "readable": True},
        {"name": "Token", "start": 4, "end": HEADER.size, "readable": True},
        {"name": "Locked data", "start": HEADER.size, "end": n - seal, "readable": False},
        {"name": "Seal", "start": n - seal, "end": n, "readable": False},
    ]
    return {"hex": [f"{b:02x}" for b in packet], "parts": parts, "highlight": highlight or [],
            "size": n}


# ---------------------------------------------------------------- helpers
def _fresh(link: LinkConfig | None = None) -> Simulation:
    return Simulation(link=link or LinkConfig.perfect())


def _alerts(sim: Simulation, since: float = -1) -> list[str]:
    return [f"{kind} (#{dev})" if dev is not None else kind
            for t, dev, kind, _ in sim.gateway.log.alerts() if t >= since]


def _reading_from(sim: Simulation, device_id: int) -> bytes:
    """Let the city run one slot and grab the house's genuine reading off the air."""
    sim.step()
    packet = sim.fleet.meters[device_id].report()          # a fresh copy, as an eavesdropper would record
    assert packet is not None
    return packet


def _receive_all(sim: Simulation, packets: list[bytes]) -> Counter:
    return Counter(sim.gateway.receive(p, sim.now).verdict.value for p in packets)


def _ack_result(sim: Simulation, ack_packet: bytes | None) -> str:
    if ack_packet is None:
        return "NO_ACK (ignored)"
    opened = open_message(ack_packet, sim.store.key_for)
    assert opened.payload is not None
    sim.gateway.receive(ack_packet, sim.now)
    return decode_ack(opened.payload).result.name


# ---------------------------------------------------------------- A1 - A10
def a1_eavesdrop() -> Card:
    sim = _fresh()
    sim.run_hours(2)
    meter = sim.fleet.meters[VICTIM]
    packet = _reading_from(sim, VICTIM)
    plain = encode_total(int(meter.total_wh))
    visible = plain in packet
    wrong = open_message(packet, lambda h: derive_device_key(demo_master_key(999), h.device_id))
    total = int(meter.total_wh)
    visual = {
        "scene": "lock",
        "try": f"Listen to the radio and read how much electricity house #{VICTIM} uses.",
        "wanted": f"House #{VICTIM} has used {total / 1000:,.2f} kWh so far",
        "seen": " ".join(f"{b:02x}" for b in packet[HEADER.size:HEADER.size + len(plain)]),
        "packet": packet_view(packet, list(range(HEADER.size, HEADER.size + len(plain)))),
        "gates": None, "stop_label": "Encryption (the lock)",
        "stop_reason": "The usage number is locked. Without the meter's own key it is just random-looking bytes.",
        "result": "Nothing learned: the attacker only sees that a meter spoke.",
    }
    return Card(
        "A1", "Eavesdrop",
        f"Recorded house #{VICTIM}'s reading off the air to learn its usage (when is nobody home?).",
        f"The {len(plain)}-byte total is encrypted: the real number {int(meter.total_wh)} Wh does not "
        "appear anywhere in the packet, and opening it with a guessed key fails.",
        {"PLAINTEXT_VISIBLE": int(visible), wrong.reason.value: 1},
        [], not visible and not wrong.ok, "always (nothing to read)", "Phase 2: AES-CCM lock",
        ["Honest limit: the attacker still sees THAT a meter talks every 15 min, and its ID.",
         "Every reading is the same size, so size leaks nothing about usage."], visual)


def a2_tamper() -> Card:
    sim = _fresh()
    sim.run_hours(2)
    packet = bytearray(_reading_from(sim, VICTIM))
    original = bytes(packet)
    packet[9] ^= 0x40                                       # flip one bit inside the encrypted total
    verdicts = _receive_all(sim, [bytes(packet)])
    visual = {
        "scene": "packet",
        "try": f"Catch house #{VICTIM}'s reading in the air and change one bit to lower the bill.",
        "packet": packet_view(bytes(packet), [9]),
        "original": packet_view(original, [9]),
        "flip": {"byte": 9, "before": f"{original[9]:02x}", "after": f"{packet[9]:02x}"},
        "gates": gates(GATE_OF["TAG_FAIL"]), "stop_label": GATES[5],
        "stop_reason": "The seal no longer matches the message: someone changed it on the way.",
        "result": "Message thrown away. The next reading carries the true running total, so the bill is right.",
    }
    return Card(
        "A2", "Tamper in the air",
        f"Caught house #{VICTIM}'s reading and flipped a bit to change its total.",
        "The seal no longer matches, so the gateway throws the message away. The real total "
        "arrives with the next reading (running totals), so no bill is changed.",
        dict(verdicts), _alerts(sim), verdicts == Counter({"TAG_FAIL": 1}),
        "instant (same message)", "Phase 2: AES-CCM seal", visual=visual)


def a3_fake_meter() -> Card:
    sim = _fresh()
    sim.run_hours(1)
    fake_key = derive_device_key(demo_master_key(999), VICTIM)
    fakes = [seal_message(fake_key, MsgClass.READING, 999, 1, encode_total(5))]       # an ID nobody installed
    fakes += [seal_message(fake_key, MsgClass.READING, VICTIM, 1000 + i, encode_total(5))
              for i in range(5)]                                                     # pretends to be #47
    verdicts = _receive_all(sim, fakes)
    alerts = _alerts(sim)
    visual = {
        "scene": "packet",
        "try": f"Build a fake meter and pretend to be house #{VICTIM}, reporting almost no usage.",
        "packet": packet_view(fakes[1], list(range(len(fakes[1]) - 4, len(fakes[1])))),
        "gates": gates(GATE_OF["TAG_FAIL"]), "stop_label": GATES[5],
        "stop_reason": f"The fake doesn't have house #{VICTIM}'s secret key, so its seal is wrong. "
                       "A made-up meter ID (999) is stopped even earlier, at check 2.",
        "result": "All 6 fakes refused. Five wrong seals in an hour is a pattern: a human is alerted.",
    }
    return Card(
        "A3", "Fake meter (spoof)",
        f"Built a fake device: one message from unknown ID 999, five pretending to be house #{VICTIM}, "
        "each with a guessed key and a tiny total.",
        "Unknown ID rejected at check 2. The impostor's seals fail (it doesn't have #47's key), and five "
        "failures in an hour is a pattern, so a human is alerted.",
        dict(verdicts), alerts,
        verdicts == Counter({"UNKNOWN_DEVICE": 1, "TAG_FAIL": 5}) and any("SEAL_GUESSING" in a for a in alerts),
        "instant; alert on the 5th try", "Phase 2 keys + Phase 4 alert rules", visual=visual)


def a4_replay_reading() -> Card:
    sim = _fresh()
    sim.run_hours(2)
    old = sim.fleet.meters[VICTIM].report()                # recorded right now (low total)
    assert old is not None
    sim.gateway.receive(old, sim.now)                      # the genuine copy arrives as usual
    first = Counter({sim.gateway.receive(old, sim.now).verdict.value: 1})    # instant replay
    sim.run_days(1)                                        # "yesterday's" reading, replayed today
    later = _receive_all(sim, [old, old, old])
    verdicts = first + later
    alerts = _alerts(sim)
    latest = sim.gateway.wards[sim.gateway.ward_of[VICTIM]].windows[VICTIM].highest
    old_token = peek_header(old).counter
    visual = {
        "scene": "packet",
        "try": f"Record house #{VICTIM}'s low reading and play it back a day later to roll the bill back.",
        "packet": packet_view(old, list(range(4, HEADER.size))),
        "token": {"replayed": old_token, "latest": latest},
        "gates": gates(GATE_OF["TOO_OLD"]), "stop_label": GATES[4],
        "stop_reason": f"Every message has a token number that only goes up. Token #{old_token} was used "
                       "long ago, so this copy is old news.",
        "result": "All 4 copies refused (1 duplicate, 3 too old). Three in an hour raises a replay alert.",
    }
    return Card(
        "A4", "Replay an old reading",
        f"Recorded house #{VICTIM}'s low reading and played it back: once immediately, "
        "then three times a day later, hoping to roll the bill back.",
        "Immediately: same token, same bytes = DUPLICATE. A day later the token is far behind "
        "the window = TOO_OLD. Three in an hour = REPLAY_ATTACK alert.",
        dict(verdicts), alerts,
        verdicts == Counter({"DUPLICATE": 1, "TOO_OLD": 3}) and any("REPLAY_ATTACK" in a for a in alerts),
        "instant", "Phase 4: anti-replay window", visual=visual)


def a5_replay_command() -> Card:
    sim = _fresh()
    sim.run_hours(1)
    meter = sim.fleet.meters[VICTIM]
    city_hall = CommandIssuer(sim.store)
    off = city_hall.issue(VICTIM, Action.OFF, now=sim.now)        # a genuine OFF (bill unpaid)
    assert off is not None
    city_hall.on_ack(VICTIM, decode_ack(open_message(meter.handle_command(off, sim.now),
                                                     sim.store.key_for).payload))
    on = city_hall.issue(VICTIM, Action.ON, now=sim.now + 5)      # bill paid, power back
    assert on is not None
    meter.handle_command(on, sim.now + 5)
    replay_now = _ack_result(sim, meter.handle_command(off, sim.now + 10))     # attacker replays the OFF
    sim.run_hours(3)
    replay_late = _ack_result(sim, meter.handle_command(off, sim.now))
    visual = {
        "scene": "packet",
        "try": f"Record a real, sealed OFF command for house #{VICTIM} and play it again later to cut their power.",
        "packet": packet_view(off, list(range(4, HEADER.size))),
        "gates": None, "stop_label": "The meter's own safety rules",
        "stop_reason": "The meter remembers the last command token it obeyed. An older token is a replay, "
                       "and every command expires after 10 minutes anyway.",
        "result": "Power stays ON. The seal was genuine, but the command was old.",
        "steps": [{"label": "Real OFF (bill unpaid)", "state": "pass"},
                  {"label": "Real ON (bill paid)", "state": "pass"},
                  {"label": "Replayed OFF, 10 min later", "state": "stop", "why": replay_now},
                  {"label": "Replayed OFF, 3 h later", "state": "stop", "why": replay_late}],
    }
    return Card(
        "A5", "Replay a command",
        f"Recorded a real, sealed OFF sent to house #{VICTIM}. After power was restored, "
        "played it again (10 min later and 3 hours later) to cut their power.",
        "The meter remembers the last command token: an older one is REPLAY. Commands are also "
        "only valid for 10 minutes. The power stays ON.",
        {f"meter: {replay_now}": 1, f"meter (3 h later): {replay_late}": 1}, _alerts(sim),
        meter.relay_on and replay_now == CmdResult.REPLAY.name, "instant",
        "Phase 5: command token + expiry", visual=visual)


def a6_mass_disconnect() -> Card:
    sim = _fresh()
    sim.run_hours(1)
    hacked = CommandIssuer(sim.store)                              # the control room itself is hacked
    gates_counter: Counter = Counter()
    for hid in sim.city.houses:
        packet = hacked.issue(hid, Action.OFF, now=sim.now)
        assert packet is not None
        gate = sim.gateway.send_command(hid, Action.OFF, packet, sim.now)
        gates_counter[gate.value] += 1
        if gate is Gate.SEND:
            sim.fleet.meters[hid].handle_command(packet, sim.now)
    dark = sum(not sim.fleet.meters[h].relay_on for h in sim.city.houses)
    hospital_on = sim.fleet.meters[HOSPITAL].relay_on
    total = len(sim.city.houses)
    let_through = gates_counter.get(Gate.SEND.value, 0)
    ward = next(iter(sim.gateway.wards.values())).breaker            # every ward has the same 3 rules
    rules = [{"rule": f"Max {ward.off_limit} homes OFF per ward in any 10 minutes (5%)",
              "hit": sim.gateway.breaker.tripped,
              "note": "This attack hits it at once. Everything over waits for a supervisor."},
             {"rule": f"Max {ward.slow_limit} per ward in any hour (10%)", "hit": False,
              "note": "Stops a patient hacker who stays just under rule 1 (Proof, Hacker 2)."},
             {"rule": f"Never more than {ward.dark_cap} per ward kept OFF (20%)", "hit": False,
              "note": "A hard ceiling, however slowly he goes."}]
    visual = {
        "scene": "breaker",
        "try": f"Take over the control room and switch off all {total} buildings at once.",
        "gates": None, "stop_label": "Circuit breaker at each ward gateway",
        "stop_reason": "Every ward gateway has 3 rules: at most 5% of its homes OFF in any 10 minutes (3 homes), "
                       "at most 10% in any hour (6), and never more than 20% kept OFF (12). An all-at-once "
                       "attack hits the 10-minute rule first; anything over waits for a supervisor. "
                       "The hospital needs a second officer.",
        "result": f"{dark} buildings dark instead of {total}.",
        "counts": [{"label": "OFF commands sent", "value": total, "tone": "bad"},
                   {"label": "let through", "value": let_through, "tone": "warn"},
                   {"label": "held for a supervisor", "value": total - let_through, "tone": "ok"},
                   {"label": "actually dark", "value": dark, "tone": "warn"}],
        "hospital_on": hospital_on,
        "rules": rules,
    }
    return Card(
        "A6", "Hacked control room: mass blackout",
        f"Took over the control server and sent a perfectly sealed OFF to all {len(sim.city.houses)} buildings.",
        f"Each ward's gateway let only 5% of its homes through in 10 min (3 per ward, {let_through} "
        f"across the 3 wards), held the rest for a supervisor and raised an alert. Two more rules stop a slower "
        f"attacker: max 10% per hour and never more than 20% OFF (see Proof, Hacker 2). The hospital refused: one "
        f"operator can't cut it. {dark} homes went dark instead of {len(sim.city.houses)}.",
        {f"gateway: {k}": v for k, v in gates_counter.items()} | {"houses dark": dark}, _alerts(sim),
        dark <= sim.gateway.breaker.off_limit and hospital_on, "instant",
        "Phase 5: circuit breaker + two-person rule",
        ["'Authenticated' is not the same as 'safe': every one of these commands had a valid seal."], visual)


def a7_captured_meter() -> Card:
    sim = _fresh()
    sim.run_days(2)                                                # the gateway learns normal life
    start = sim.now
    sim.steal(THIEF, 0.7)                                          # owner rigs his own meter
    hours = 0
    tid = sim.city.houses[THIEF].transformer_id
    series = []
    while THIEF not in sim.gateway.quarantined and hours < 48:
        reports = sim.run_hours(1)
        hours += 1
        for r in reports:
            if r.transformer_id == tid and r.status not in ("UNCERTAIN", "INCOMPLETE"):
                series.append({"hour": hours, "sent_kwh": round(r.sent_kwh, 2),
                               "reported_kwh": round(r.houses_kwh, 2),
                               "expected_loss_kwh": round(r.expected_loss_kwh, 2),
                               "blamed": THIEF in dict(r.blamed)})
        if series:
            series[-1]["trust"] = round(sim.gateway.trust.scores[THIEF], 1)
    rows = [r for r in sim.gateway.log.for_device(THIEF) if r[0] >= start]
    crypto_ok = sum(1 for _, _, accepted, reason, _ in rows if accepted and reason == "ACCEPTED")
    caught = sim.gateway.quarantined.get(THIEF) == "TRUST_LOW"
    innocents = [h for h, s in sim.gateway.trust.status.items() if h != THIEF and s.value != "TRUSTED"]
    visual = {
        "scene": "theft",
        "try": f"The owner of house #{THIEF} rigs his own meter to report only 30% of what he uses. "
               "Same key, perfect seals.",
        "gates": gates(None), "stop_label": "Transformer witness (physics)",
        "stop_reason": "All 7 checks say 'genuine', because the seal really is valid. But the transformer "
                       "sent more energy than its homes reported, and #17's drop explains the gap.",
        "result": f"House #{THIEF} quarantined after {hours} hours. No honest home was blamed.",
        "series": series, "thief": THIEF, "transformer": sim.city.transformers[tid].label,
        "suspect_below": 40, "quarantine_below": 20,
    }
    return Card(
        "A7", "Owner rigs his own meter (valid key, lies)",
        f"House #{THIEF}'s owner made his meter report only 30% of what he really uses. "
        "Same key, perfect seals, fresh tokens: every crypto check says 'genuine'.",
        f"Crypto accepted all {crypto_ok} of his lying readings. Physics did not: transformer W1-T2 "
        "sent more than its houses reported, and #17's drop explained the gap, hour after hour. "
        "Trust fell to SUSPECT, then QUARANTINED.",
        {"crypto: ACCEPTED": crypto_ok, "witness: blamed hours": sim.gateway.trust.blames[THIEF]},
        _alerts(sim, since=start), caught and not innocents,
        f"{hours} h" if caught else "not caught in 48 h", "Phase 6: transformer witness + trust score",
        ["Small thieves (10-30%) hide in one hour's normal wobble; Phase 6b multi-day tracking "
         "observes the homes on a flagged transformer for days to name them (see the Proof tab).",
         "Many thieves on one transformer: each builds up his own evidence over days (Phase 6b)."], visual)


def a8_flood() -> Card:
    sim = _fresh()
    sim.run_hours(1)
    rng = random.Random(7)
    junk = [rng.randbytes(rng.randint(1, 40)) for _ in range(500)]                 # random garbage
    key = derive_device_key(demo_master_key(999), VICTIM)
    nxt = sim.fleet.meters[VICTIM].counter + 1           # the smart attacker uses the NEXT real numbers
    junk += [seal_message(key, MsgClass.READING, VICTIM, nxt + i % 60, encode_total(1)) for i in range(500)]
    t0 = time.perf_counter()
    verdicts = _receive_all(sim, junk)
    burst_ms = (time.perf_counter() - t0) * 1000
    crypto_runs = verdicts.get("TAG_FAIL", 0)
    sim.run_hours(1)                                   # the real meter keeps reporting right after
    real = Counter(d.verdict.value for d in sim.last_decisions if d.device_id == VICTIM)
    victim_ok = real.get("ACCEPTED", 0) > 0 and real.get("RATE_LIMIT", 0) == 0
    alerts = _alerts(sim)
    by_gate: Counter = Counter()
    for verdict, n in verdicts.items():
        by_gate[GATE_OF.get(verdict, 0)] += n
    visual = {
        "scene": "flood",
        "try": f"Fire {len(junk)} messages at the gateway in one burst, half of them pretending to be "
               f"house #{VICTIM}, to choke it and silence the real meter.",
        "gates": [g | {"stopped": by_gate.get(g["n"], 0)} for g in gates(None)],
        "stop_label": "Cheapest checks first + seal before ticket (v5)",
        "stop_reason": "Junk dies at the first, cheapest checks. The fakes die at the seal: they never "
                       f"spend house #{VICTIM}'s tickets, so the real meter still gets through.",
        "result": f"{crypto_runs} fakes broke at the seal in {burst_ms:.0f} ms for the whole burst. "
                  f"House #{VICTIM}'s real reading: accepted. Seal-guessing alerts raised.",
        "counts": [{"label": f"stopped at check {g}", "value": n, "tone": "ok"} for g, n in sorted(by_gate.items()) if g],
        "total": len(junk),
    }
    return Card(
        "A8", "Flood the gateway",
        f"Fired {len(junk)} messages in one burst: 500 random junk, 500 well-formed fakes as house #{VICTIM}.",
        f"Cheap checks first: junk dies at the format/version/ID checks without any crypto. v5: the "
        f"{crypto_runs} fakes reach the seal check and all fail there (the whole burst took {burst_ms:.0f} ms), "
        f"so they never spend house #{VICTIM}'s rate-limit tickets. The real meter's next reading was "
        f"{'accepted' if victim_ok else 'NOT accepted'}.",
        dict(verdicts), alerts,
        victim_ok and verdicts.get("ACCEPTED", 0) == 0 and any("SEAL_GUESSING" in a for a in alerts),
        "instant",
        "v5: seal before ticket + ward-wide broken-seal watch",
        ["v4 spent the ticket BEFORE the seal: this same flood silenced the real meter (red team R02). "
         "Fixed in v5.",
         "Honest limit: a flood big enough to overload the gateway's processor is radio jamming, "
         "outside what any message format can stop."], visual)


def a9_blackout() -> Card:
    sim = _fresh()
    sim.run_days(1)
    city_hall = CommandIssuer(sim.store)
    stuck = city_hall.issue(VICTIM, Action.OFF, now=sim.now)       # sent just as the network dies
    sim.link.down = True
    sim.run_hours(2)
    sim.link.down = False
    late_result = _ack_result(sim, sim.fleet.meters[VICTIM].handle_command(stuck, sim.now))
    sim.run_hours(4)
    meter_total = int(sim.fleet.meters[VICTIM].total_wh)
    latest = sim.gateway.latest_total(VICTIM)
    healed = latest is not None and abs(latest[1] - meter_total) < 1
    statuses = Counter(r.status for r in sim.reports if r.hour >= 24)
    timeline = [{"hour": h - 24, "statuses": dict(Counter(r.status for r in sim.reports if r.hour == h))}
                for h in range(24, 31)]
    visual = {
        "scene": "blackout",
        "try": "Cut the radio network for 2 hours, right after a command was sent.",
        "gates": None, "stop_label": "Running totals + command expiry",
        "stop_reason": "Each reading is a running total (like a car's odometer), so the first reading "
                       "after the blackout carries everything. The late command has expired.",
        "result": "Bill matches the meter. Blind hours marked UNCERTAIN, no false theft alarm.",
        "timeline": timeline, "late_command": late_result, "bill_matches": healed,
    }
    return Card(
        "A9", "Network blackout (2 hours)",
        "Cut the radio network for 2 hours, right after a command was sent.",
        "Readings sent during the blackout are lost, but the first reading after it carries the full "
        "running total, so no energy goes missing from anyone's bill. The witness marks the blind hours "
        "UNCERTAIN instead of shouting 'theft'. The stuck command arrives 2 hours late and is refused as EXPIRED.",
        {"meter: late command": 1 if late_result == "EXPIRED" else 0,
         "bill matches meter after blackout": int(healed)} | {f"witness: {k}": v for k, v in statuses.items()},
        _alerts(sim), healed and late_result == "EXPIRED" and not _alerts(sim),
        "self-heals on the next reading", "Phase 3 running totals + Phase 5 expiry + Phase 6 error bars",
        ["Honest scope: this is a meter-to-gateway blackout. A queue for gateway-to-cloud sync is not built."],
        visual)


def a10_open_cover() -> Card:
    sim = _fresh()
    sim.run_hours(1)
    meter = sim.fleet.meters[VICTIM]
    alarm = meter.open_cover()                                     # tamper switch fires
    assert alarm is not None
    d = sim.gateway.receive(alarm, sim.now)
    key_left = meter.flash.key is not None or meter.flash.command_key is not None
    after = meter.report()
    visual = {
        "scene": "cover",
        "try": f"Open house #{VICTIM}'s meter to pull out its secret key.",
        "packet": packet_view(alarm, []),
        "gates": gates(None), "stop_label": "Tamper switch in the meter",
        "stop_reason": "Opening the cover trips a switch: the meter seals one last ALARM, then wipes its keys.",
        "result": "The thief gets an empty box. The gateway quarantines the meter.",
        "keys": {"before": "KEY PRESENT", "after": "WIPED" if not key_left else "STILL THERE"},
    }
    return Card(
        "A10", "Open the meter cover",
        f"Opened house #{VICTIM}'s meter to pull out its secret key.",
        "The tamper switch fired: the meter sealed one last ALARM, then wiped both keys. The gateway "
        "accepted the alarm and quarantined the meter. The thief gets an empty box.",
        {f"gateway: {d.verdict.value} ({d.alarm.name if d.alarm else ''})": 1,
         "keys left in meter": int(key_left), "readings after opening": int(after is not None)},
        _alerts(sim), not key_left and after is None and VICTIM in sim.gateway.quarantined,
        "instant", "Phase 3 tamper switch + Phase 4 quarantine", visual=visual)


def control_run() -> Card:
    sim = _fresh(LinkConfig.bengaluru_rain())
    sim.run_days(1)
    s = sim.link.stats
    alerts = _alerts(sim)
    visual = {
        "scene": "quiet",
        "try": "No attack. A normal rainy day: messages dropped, repeated, damaged and late.",
        "gates": None, "stop_label": "Every layer, quietly",
        "stop_reason": "Damaged messages fail the seal, repeats are spotted, late ones are put in the right "
                       "hour, and unclear hours are skipped instead of judged.",
        "result": "No alarms, nobody blamed. This proves the alarms come from attacks, not from noise.",
        "counts": [{"label": "dropped", "value": s.dropped, "tone": "info"},
                   {"label": "repeated", "value": s.duplicated, "tone": "info"},
                   {"label": "damaged", "value": s.corrupted, "tone": "info"},
                   {"label": "late", "value": s.delayed, "tone": "info"},
                   {"label": "alarms", "value": len(alerts), "tone": "ok"}],
    }
    return Card(
        "CONTROL", "No attack (rainy day)",
        "Nothing. A normal day on a bad network: drops, duplicates, corrupted and late messages.",
        f"Network chaos ({s.dropped} dropped, {s.duplicated} duplicated, {s.corrupted} corrupted, "
        f"{s.delayed} late) was rejected or healed quietly. Nobody was alerted or blamed.",
        dict(Counter(r.status for r in sim.reports)), alerts, not alerts,
        "-", "all phases, quietly", ["This is what proves the alarms above come from attacks, not from noise."],
        visual)


ATTACKS = {
    "A1": a1_eavesdrop, "A2": a2_tamper, "A3": a3_fake_meter, "A4": a4_replay_reading,
    "A5": a5_replay_command, "A6": a6_mass_disconnect, "A7": a7_captured_meter, "A8": a8_flood,
    "A9": a9_blackout, "A10": a10_open_cover, "CONTROL": control_run,
}


def run(code: str) -> Card:
    return ATTACKS[code.upper()]()


def run_all() -> list[Card]:
    return [fn() for fn in ATTACKS.values()]


def _print(cards: list[Card]) -> None:
    print(f"{'#':<8}{'Attack':<44}{'Stopped?':<10}{'How fast':<34}Stopped by")
    print("-" * 140)
    for c in cards:
        ok = "yes" if c.stopped else "NO"
        if c.code == "CONTROL":
            ok = "quiet" if c.stopped else "NOISY"
        print(f"{c.code:<8}{c.title:<44}{ok:<10}{c.time_to_stop:<34}{c.stopped_by}")
    for c in cards:
        print(f"\n[{c.code}] {c.title}\n  attacker: {c.attacker}\n  system:   {c.defence}")
        print(f"  reasons:  {c.reasons}\n  alerts:   {c.alerts or 'none'}")
        for n in c.notes:
            print(f"  note:     {n}")


if __name__ == "__main__":
    if os.name == "nt":
        sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    codes = sys.argv[1:]
    _print([run(c) for c in codes] if codes else run_all())
