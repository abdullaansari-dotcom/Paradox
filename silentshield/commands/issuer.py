"""Phase 5: the city's side of ON/OFF commands (Stop-and-Wait ARQ).

Commands are rare and important, so this is where ARQ belongs:

  1. issue()    - build a sealed COMMAND (16-byte seal, own token, valid-until time)
  2. wait for the meter's sealed ACK -> on_ack()
  3. no ACK within ACK_TIMEOUT_MIN -> resends() gives back the EXACT same bytes
     (same token, so the meter answers again without switching twice)
  4. after MAX_TRIES with no ACK -> GAVE_UP (send a technician)

Stop-and-Wait means one command in flight per meter at a time: while a meter's
command is waiting for its ACK, issue() refuses a new one for that meter.

v5: issue_rekey() sends a meter its new key the same way (sealed, resent, ACKed).
If the meter answers anything but DONE, the gateway's pending key change is cancelled.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum

from silentshield.crypto.keys import KeyStore
from silentshield.crypto.packet import (
    Ack, Action, CmdResult, Command, MsgClass, encode_command, seal_message,
)

ACK_TIMEOUT_MIN = 1.0          # wait this long for an ACK before resending
MAX_TRIES = 3                  # first send + 2 resends
DEFAULT_TTL_MIN = 10           # a command is valid for 10 minutes after it is issued


class Status(str, Enum):
    WAITING = "WAITING"
    GAVE_UP = "GAVE_UP"


@dataclass
class Outstanding:
    device_id: int
    counter: int
    action: Action
    packet: bytes
    sent_at: float
    tries: int = 1


@dataclass
class CommandIssuer:
    store: KeyStore
    _counters: dict[int, int] = field(default_factory=dict)
    outstanding: dict[int, Outstanding] = field(default_factory=dict)
    results: dict[int, CmdResult | Status] = field(default_factory=dict)   # latest outcome per meter

    def issue(self, device_id: int, action: Action, now: float, approver: int = 1,
              confirm: bool = False, ttl: float = DEFAULT_TTL_MIN) -> bytes | None:
        """Build and remember a sealed command. Returns None if this meter is still busy."""
        if device_id in self.outstanding:
            return None
        key = self.store.command_key(device_id)
        if key is None:
            raise ValueError(f"meter {device_id} is not installed")
        counter = self._counters.get(device_id, 0) + 1
        self._counters[device_id] = counter
        cmd = Command(action, expires_at=int(now + ttl), approver=approver, confirm=confirm)
        packet = seal_message(key, MsgClass.COMMAND, device_id, counter, encode_command(cmd))
        self.outstanding[device_id] = Outstanding(device_id, counter, action, packet, now)
        self.results[device_id] = Status.WAITING
        return packet

    def issue_rekey(self, device_id: int, new_key: bytes, start_epoch: int, now: float,
                    ttl: float = DEFAULT_TTL_MIN) -> bytes | None:
        """v5: a sealed REKEY command carrying the new key (locked with the command key)."""
        if device_id in self.outstanding:
            return None
        key = self.store.command_key(device_id)
        if key is None:
            raise ValueError(f"meter {device_id} is not installed")
        counter = self._counters.get(device_id, 0) + 1
        self._counters[device_id] = counter
        cmd = Command(Action.REKEY, expires_at=int(now + ttl), approver=1,
                      new_key=new_key, start_epoch=start_epoch)
        packet = seal_message(key, MsgClass.COMMAND, device_id, counter, encode_command(cmd))
        self.outstanding[device_id] = Outstanding(device_id, counter, Action.REKEY, packet, now)
        self.results[device_id] = Status.WAITING
        return packet

    def on_ack(self, device_id: int, ack: Ack) -> bool:
        """A VERIFIED ACK arrived (the gateway checked its seal). True if it closed a command."""
        out = self.outstanding.get(device_id)
        if out is None or ack.command_counter != out.counter:
            return False                                  # stale or unexpected ACK: ignore
        del self.outstanding[device_id]
        if out.action is Action.REKEY and ack.result is not CmdResult.DONE:
            self.store.cancel_rekey(device_id)            # the meter kept its old key: so do we
        self.results[device_id] = ack.result
        return True

    def resends(self, now: float) -> list[tuple[int, bytes]]:
        """Commands whose ACK is late: resend the same bytes, or give up after MAX_TRIES."""
        out: list[tuple[int, bytes]] = []
        for dev, o in list(self.outstanding.items()):
            if now - o.sent_at < ACK_TIMEOUT_MIN:
                continue
            if o.tries >= MAX_TRIES:
                del self.outstanding[dev]
                self.results[dev] = Status.GAVE_UP
                continue
            o.tries += 1
            o.sent_at = now
            out.append((dev, o.packet))
        return out
