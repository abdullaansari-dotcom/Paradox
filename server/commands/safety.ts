// Phase 5: the meter's own safety rules for ON/OFF commands.

import type { Command, CmdResultValue } from "../crypto/packet.ts";
import { Action, CmdResult } from "../crypto/packet.ts";

export const MAX_SWITCHES_PER_HOUR = 4;
export const CONFIRM_WINDOW_MIN = 10;

export interface Pending {
  approver: number;
  until: number;
}

export class RelaySafety {
  critical: boolean;
  lastCounter = 0;
  lastResult: CmdResultValue | null = null;
  switchTimes: number[] = [];
  pendingOff: Pending | null = null;

  constructor(critical: boolean = false) {
    this.critical = critical;
  }

  decide(counter: number, cmd: Command, relayOn: boolean, now: number): [CmdResultValue, boolean | null] {
    if (counter === this.lastCounter && this.lastResult !== null) {
      return [this.lastResult, null];
    }
    if (counter < this.lastCounter) {
      return [CmdResult.REPLAY, null];
    }
    const [result, newState] = this.judge(cmd, relayOn, now);
    this.lastCounter = counter;
    this.lastResult = result;
    return [result, newState];
  }

  private judge(cmd: Command, relayOn: boolean, now: number): [CmdResultValue, boolean | null] {
    if (now > cmd.expiresAt) {
      return [CmdResult.EXPIRED, null];
    }
    if (cmd.confirm) {
      const p = this.pendingOff;
      const ok =
        cmd.action === Action.OFF &&
        p !== null &&
        cmd.approver !== p.approver &&
        now <= p.until;
      if (!ok) {
        return [CmdResult.BAD_CONFIRM, null];
      }
      this.pendingOff = null;
    } else if (this.critical && cmd.action === Action.OFF && relayOn) {
      this.pendingOff = { approver: cmd.approver, until: now + CONFIRM_WINDOW_MIN };
      return [CmdResult.NEEDS_SECOND_KEY, null];
    }

    const wantOn = cmd.action === Action.ON;
    if (wantOn === relayOn) {
      return [CmdResult.DONE, null];
    }

    while (this.switchTimes.length > 0 && this.switchTimes[0] <= now - 60) {
      this.switchTimes.shift();
    }
    if (this.switchTimes.length >= MAX_SWITCHES_PER_HOUR) {
      return [CmdResult.TOO_MANY_SWITCHES, null];
    }
    this.switchTimes.push(now);
    return [CmdResult.DONE, wantOn];
  }
}
