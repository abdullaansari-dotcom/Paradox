"""Phase 3: the smart meter.

A meter (in a house, or on a transformer) does four things every 15 minutes:
  1. adds up the energy that flowed through it (its running total, like an odometer)
  2. takes the next token number (counter)
  3. locks + seals the total with its current key
  4. hands the sealed bytes to the network

Three safety habits:
  * Never repeat a counter. The counter is saved to permanent memory every
    SAVE_EVERY messages; after a reboot the meter jumps ahead by SAVE_EVERY,
    so it may skip numbers but can never reuse one.
  * Self-changing key. Every EPOCH_LEN messages the key is ratcheted forward
    and the old key is thrown away.
  * Tamper switch. Opening the cover seals one last ALARM, then wipes the key.
  * v5, key change. A sealed REKEY command hands over a brand-new key that starts at a
    future epoch S. The meter jumps its counter to the start of S (so every message says
    which key it used) and answers with an ACK sealed under the NEW key, which is what
    tells the gateway the change worked.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from silentshield.commands.safety import RelaySafety
from silentshield.crypto.keys import EPOCH_LEN, epoch_of, ratchet
from silentshield.crypto.packet import (
    Ack, Action, AlarmCode, CmdResult, Command, MsgClass, Reason, decode_command, encode_ack,
    encode_alarm, encode_total, open_message, seal_message,
)

SAVE_EVERY = 50        # write the counter to flash every 50 messages (flash wears out if written too often)


@dataclass
class Flash:
    """The meter's permanent memory: survives reboots and power cuts."""
    saved_counter: int = 0
    key: bytes | None = None
    key_epoch: int = 0
    command_key: bytes | None = None


@dataclass
class SmartMeter:
    device_id: int
    role: str                                   # "house" or "transformer"
    flash: Flash = field(default_factory=Flash)
    counter: int = 0                            # last token number used (lives in fast memory, lost on reboot)
    total_wh: float = 0.0                       # running total of energy, in watt-hours
    tampered: bool = False
    relay_on: bool = True                       # the ON/OFF switch inside the meter
    safety: RelaySafety = field(default_factory=RelaySafety)
    under_report: float = 0.0                   # THEFT knob: 0.6 = owner hides 60% of real usage
                                                # (hacked meter or a bypass wire: same effect)

    @classmethod
    def install(cls, device_id: int, key: bytes, role: str = "house",
                command_key: bytes | None = None, critical: bool = False) -> "SmartMeter":
        """Fit a new meter with its starting key (epoch 0) and its command key."""
        return cls(device_id=device_id, role=role,
                   flash=Flash(key=key, key_epoch=0, command_key=command_key),
                   safety=RelaySafety(critical=critical))

    # ------------------------------------------------------------ measuring
    def add_usage(self, kwh: float) -> None:
        if kwh < 0:
            raise ValueError("energy can't be negative")
        if self.relay_on:                       # switched off = no energy can flow
            self.total_wh += kwh * 1000 * (1 - self.under_report)

    # ------------------------------------------------------------ commands
    def handle_command(self, packet: bytes, now: float) -> bytes | None:
        """Check a COMMAND, apply the safety rules, maybe switch, and return a sealed ACK.

        Anything that isn't a genuine command for THIS meter is silently ignored
        (no ACK), so a hacker can't make meters chatter by sending junk.
        """
        if self.tampered or self.flash.command_key is None:
            return None

        def key_for(header):
            if header.device_id != self.device_id or header.msg_class is not MsgClass.COMMAND:
                return Reason.UNKNOWN_DEVICE
            return self.flash.command_key

        opened = open_message(packet, key_for)
        if not opened.ok or opened.header is None or opened.payload is None:
            return None

        cmd = decode_command(opened.payload)
        if cmd.action is Action.REKEY:
            result = self._rekey(opened.header.counter, cmd, now)
            return self._seal(MsgClass.ACK, encode_ack(Ack(opened.header.counter, result, self.relay_on)))
        result, new_state = self.safety.decide(opened.header.counter, cmd, self.relay_on, now)
        if new_state is not None:
            self.relay_on = new_state
        ack = Ack(opened.header.counter, result, self.relay_on)
        return self._seal(MsgClass.ACK, encode_ack(ack))

    def _rekey(self, cmd_counter: int, cmd: Command, now: float) -> CmdResult:
        """v5: install a new key from a verified REKEY command. Uses the same command-token
        rules as ON/OFF: a resend gets the same answer, an older token is a replay."""
        s = self.safety
        if cmd_counter == s.last_counter and s.last_result is not None:
            return s.last_result                               # resend: answer again, change nothing
        if cmd_counter < s.last_counter:
            return CmdResult.REPLAY
        first = cmd.start_epoch * EPOCH_LEN
        if now > cmd.expires_at:
            result = CmdResult.EXPIRED
        elif self.counter >= first or cmd.new_key is None:
            result = CmdResult.REKEY_TOO_LATE                  # already past S: can't switch cleanly
        else:
            self.flash.key = cmd.new_key                        # old key overwritten = gone
            self.flash.key_epoch = cmd.start_epoch
            self.counter = first - 1                            # next message is the first of epoch S
            self.flash.saved_counter = self.counter             # reserve it before use (power-cut safe)
            result = CmdResult.DONE
        s.last_counter, s.last_result = cmd_counter, result
        return result

    # ------------------------------------------------------------ sending
    def report(self) -> bytes | None:
        """Seal the current running total. Returns None if the meter has been wiped."""
        if self.tampered:
            return None
        return self._seal(MsgClass.READING, encode_total(int(self.total_wh)))

    def open_cover(self) -> bytes | None:
        """Tamper switch: seal one ALARM with the current key, then wipe the key forever."""
        if self.tampered:
            return None
        alarm = self._seal(MsgClass.ALARM, encode_alarm(AlarmCode.COVER_OPEN))
        self.tampered = True
        self.flash.key = None                   # keys wiped: a thief gets an empty box
        self.flash.command_key = None
        return alarm

    def _seal(self, msg_class: MsgClass, payload: bytes) -> bytes:
        counter = self._next_counter()
        key = self._key_for(counter)
        return seal_message(key, msg_class, self.device_id, counter, payload)

    def _next_counter(self) -> int:
        self.counter += 1
        if self.counter % SAVE_EVERY == 0:
            self.flash.saved_counter = self.counter
        return self.counter

    def _key_for(self, counter: int) -> bytes:
        """Ratchet forward until the key matches this counter's epoch. Old keys are dropped."""
        target = epoch_of(counter)
        if self.flash.key is None:
            raise RuntimeError("meter has no key")
        if target < self.flash.key_epoch:
            raise RuntimeError("counter went backwards: refusing to seal")
        while self.flash.key_epoch < target:
            self.flash.key = ratchet(self.flash.key)    # old key overwritten = gone
            self.flash.key_epoch += 1
        return self.flash.key

    # ------------------------------------------------------------ power cut
    def reboot(self) -> None:
        """Power cut: fast memory is lost. Restart counting safely ahead of the last save.

        The new starting point is saved straight away. Without that, two power cuts
        in a row would both restart from the same old save and reuse numbers.
        """
        self.counter = self.flash.saved_counter + SAVE_EVERY
        self.flash.saved_counter = self.counter

    @property
    def current_epoch(self) -> int:
        return self.flash.key_epoch
