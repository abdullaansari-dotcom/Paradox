"""Phase 6: the reading book. Which 15-minute slot does each total belong to?

The witness compares energy per hour, so it must know WHEN each running total
was measured, not when it arrived (some messages are late). A reading carries
no timestamp (that would cost bytes), so the gateway works it out from the
token number:

  * meters report once per slot, so consecutive tokens = consecutive slots
  * anchor = (token, slot) of a message we believe was on time
  * a new message with token c is predicted to be from slot
        anchor_slot + (c - anchor_token)
  * if that prediction is earlier than its arrival, the message was late:
    use the prediction
  * if the prediction is LATER than its arrival (the token jumped ahead, e.g.
    after a reboot or an ALARM/ACK used up a token), re-anchor on this message

Totals between two known slots are filled in by a straight line
(interpolation), so a lost message doesn't leave a hole in the hour.
"""

from __future__ import annotations

import bisect
from collections import defaultdict

KEEP_SLOTS = 400            # remember ~4 days of readings per meter
INTERP_ERROR = 0.25         # error bar of a filled-in total = 25% of the energy across the gap


class ReadingBook:
    def __init__(self) -> None:
        self._anchor: dict[int, tuple[int, int]] = {}
        self._slots: dict[int, list[int]] = defaultdict(list)
        self._totals: dict[int, dict[int, tuple[int, int]]] = defaultdict(dict)   # slot -> (token, total)

    def record(self, device_id: int, counter: int, arrival_slot: int, total_wh: int) -> int:
        """Store a verified reading; returns the slot it was measured in."""
        anchor = self._anchor.get(device_id)
        if anchor is None:
            slot = arrival_slot
            self._anchor[device_id] = (counter, arrival_slot)
        else:
            predicted = anchor[1] + (counter - anchor[0])
            if predicted >= arrival_slot:
                slot = arrival_slot                       # on time, or the token jumped ahead
                if counter > anchor[0]:
                    self._anchor[device_id] = (counter, arrival_slot)
            else:
                slot = predicted                          # late message: it belongs to an earlier slot

        totals = self._totals[device_id]
        if slot in totals and totals[slot][0] >= counter:
            return slot
        if slot not in totals:
            bisect.insort(self._slots[device_id], slot)
        totals[slot] = (counter, total_wh)
        self._prune(device_id)
        return slot

    def total_at(self, device_id: int, slot: int) -> tuple[float, float] | None:
        """(running total in Wh at the END of `slot`, error bar in Wh).

        A real reading has error 0. A filled-in (interpolated) one gets an error
        bar of a quarter of the energy across the gap: the truth lies somewhere
        on that stretch, and usage changes smoothly, so we are rarely further off.
        Returns None if we can't know yet (no reading at or after that slot).
        """
        if slot < 0:
            return 0.0, 0.0                               # before installation every meter read 0
        totals = self._totals.get(device_id)
        if not totals:
            return None
        if slot in totals:
            return float(totals[slot][1]), 0.0
        slots = self._slots[device_id]
        i = bisect.bisect_left(slots, slot)
        if i == len(slots):
            return None                                   # nothing after this slot yet
        after = slots[i]
        if i == 0:
            before, before_total = -1, 0.0
        else:
            before = slots[i - 1]
            before_total = float(totals[before][1])
        after_total = float(totals[after][1])
        span = after_total - before_total
        return before_total + span * (slot - before) / (after - before), INTERP_ERROR * span

    def energy(self, device_id: int, first_slot: int, last_slot: int) -> tuple[float, float] | None:
        """(energy used in slots first_slot..last_slot inclusive, error bar), both in kWh."""
        end = self.total_at(device_id, last_slot)
        start = self.total_at(device_id, first_slot - 1)
        if end is None or start is None:
            return None
        return max(0.0, (end[0] - start[0]) / 1000), (end[1] + start[1]) / 1000

    def energy_kwh(self, device_id: int, first_slot: int, last_slot: int) -> float | None:
        e = self.energy(device_id, first_slot, last_slot)
        return None if e is None else e[0]

    def _prune(self, device_id: int) -> None:
        slots = self._slots[device_id]
        while len(slots) > KEEP_SLOTS:
            del self._totals[device_id][slots.pop(0)]
