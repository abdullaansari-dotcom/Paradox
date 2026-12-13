"""Three ward gateways behind one front door.

Each ward (Jayanagar, Koramangala, Indiranagar) has its OWN gateway: its own replay
windows, rate limits, witness, trust scores and mass-blackout breaker. A gateway only
knows the 60 homes and 4 transformers of its ward.

    meter ──radio──▶ Ward 2 gateway (7 checks, witness)  ──▶ shared logbook
                     Ward 1 gateway ...
                     Ward 3 gateway ...

v5, ward keys: each gateway is built with ONLY its ward's key cupboard
(`CityKeys.ward_store(w)`). Steal the Ward 2 gateway and you get Ward 2's keys, nothing else.

Why split by ward (fault isolation): if Ward 2's gateway dies, Wards 1 and 3 keep
working. Ward 2's meters keep sealing RUNNING totals, so when its gateway comes back
nothing is lost: the next reading carries all the energy used in between.

`CityGateways` keeps the same methods the single Gateway had (receive, tick,
send_command, trust, quarantined ...) so the simulation, API, attack lab and
benchmarks talk to "the gateways" without caring which ward answers.
"""

from __future__ import annotations

from collections import ChainMap

from silentshield.crypto.keys import CityKeys, KeyStore
from silentshield.crypto.packet import Action, Reason, peek_header
from silentshield.gateway.breaker import Gate
from silentshield.gateway.eventlog import EventLog
from silentshield.gateway.verify import Decision, Gateway, Verdict
from silentshield.gateway.witness import HourReport


class _Breakers:
    """The 3 ward breakers seen as one (each ward: max 5% of ITS homes OFF per 10 min)."""

    def __init__(self, gws: dict[int, Gateway]):
        self._gws = gws

    @property
    def tripped(self) -> bool:
        return any(g.breaker.tripped for g in self._gws.values())

    @property
    def held(self) -> list:
        return [x for g in self._gws.values() for x in g.breaker.held]

    @property
    def queued(self) -> list:
        return [x for g in self._gws.values() for x in g.breaker.queued]

    @property
    def off_limit(self) -> int:
        return sum(g.breaker.off_limit for g in self._gws.values())

    @property
    def on_batch(self) -> int:
        return sum(g.breaker.on_batch for g in self._gws.values())

    def tripped_wards(self) -> list[int]:
        return [w for w, g in self._gws.items() if g.breaker.tripped]

    def release_due(self, now: float) -> list[tuple[int, bytes]]:
        return [x for g in self._gws.values() for x in g.breaker.release_due(now)]

    def supervisor_release(self) -> list[tuple[int, bytes]]:
        return [x for g in self._gws.values() for x in g.breaker.supervisor_release()]


class _Trust:
    """Read-only view over the 3 ward trust books (homes never overlap)."""

    def __init__(self, gws: dict[int, Gateway]):
        self.scores = ChainMap(*(g.trust.scores for g in gws.values()))
        self.status = ChainMap(*(g.trust.status for g in gws.values()))
        self.blames = ChainMap(*(g.trust.blames for g in gws.values()))


class CityGateways:
    def __init__(self, gateways: dict[int, Gateway], ward_of: dict[int, int], log: EventLog):
        self.wards = gateways                     # ward number -> that ward's gateway
        self.ward_of = ward_of                    # device id -> ward number
        self.log = log                            # one shared logbook (in real life: synced upstream)
        self.down: set[int] = set()               # wards whose gateway is switched off / dead
        self.breaker = _Breakers(gateways)
        self.trust = _Trust(gateways)
        self.quarantined = ChainMap(*(g.quarantined for g in gateways.values()))

    @classmethod
    def for_city(cls, store: "KeyStore | CityKeys", city, log: EventLog | None = None) -> "CityGateways":
        log = log or EventLog()
        ward_of = {hid: h.ward for hid, h in city.houses.items()}
        ward_of.update({tid: t.ward for tid, t in city.transformers.items()})
        gws = {}
        for w in sorted({t.ward for t in city.transformers.values()}):
            trs = {tid: t for tid, t in city.transformers.items() if t.ward == w}
            roles = {hid: "house" for hid, h in city.houses.items() if h.ward == w}
            roles.update({tid: "transformer" for tid in trs})
            topology = {tid: list(t.house_ids) for tid, t in trs.items()}
            ward_store = store.ward_store(w) if isinstance(store, CityKeys) else store
            gws[w] = Gateway(ward_store, roles, log=log, topology=topology)
        return cls(gws, ward_of, log)

    # ------------------------------------------------------------ routing
    def gateway_for(self, device_id: int | None) -> Gateway:
        """The gateway that hears this device. Unknown ids (and garbage) are heard by
        Ward 1's gateway in the simulation, which rejects them at check 2."""
        return self.wards[self.ward_of.get(device_id, min(self.wards))] if device_id is not None \
            else self.wards[min(self.wards)]

    def _ward_for_packet(self, packet: bytes) -> int:
        header = peek_header(packet)
        dev = None if isinstance(header, Reason) else header.device_id
        return self.ward_of.get(dev, min(self.wards)) if dev is not None else min(self.wards)

    # ------------------------------------------------------------ the Gateway interface
    def receive(self, packet: bytes, now: float) -> Decision:
        ward = self._ward_for_packet(packet)
        if ward in self.down:
            header = peek_header(packet)
            dev = None if isinstance(header, Reason) else header.device_id
            return Decision(Verdict.NO_GATEWAY, dev)       # nobody listening: the message is lost
        return self.wards[ward].receive(packet, now)

    def tick(self, now: float) -> list[HourReport]:
        out: list[HourReport] = []
        for w, g in self.wards.items():
            if w not in self.down:
                out.extend(g.tick(now))
        return out

    def send_command(self, device_id: int, action: Action, packet: bytes, now: float) -> Gate:
        return self.gateway_for(device_id).send_command(device_id, action, packet, now)

    def begin_rekey(self, device_id: int, now: float) -> tuple[int, bytes]:
        return self.gateway_for(device_id).begin_rekey(device_id, now)

    def quarantine(self, device_id: int, why: str, now: float) -> None:
        self.gateway_for(device_id).quarantine(device_id, why, now)

    @property
    def switched_off(self) -> set[int]:
        return set().union(*(g.switched_off for g in self.wards.values()))

    @property
    def flagged_lines(self) -> set[int]:
        return set().union(*(g.lines.flagged for g in self.wards.values()))

    def latest_total(self, device_id: int) -> tuple[int, int] | None:
        return self.gateway_for(device_id).latest_total(device_id)

    def memory_bytes(self) -> int:
        return sum(g.memory_bytes() for g in self.wards.values())

    # ------------------------------------------------------------ failure drill
    def set_down(self, ward: int, down: bool, now: float) -> None:
        if ward not in self.wards:
            raise KeyError(f"ward {ward} has no gateway")
        if down and ward not in self.down:
            self.down.add(ward)
            self.log.alert(now, None, "GATEWAY_DOWN", f"ward {ward} gateway stopped answering")
        elif not down and ward in self.down:
            self.down.discard(ward)
            self.log.event(now, None, None, "GATEWAY", True, "GATEWAY_BACK", f"ward {ward}")
