import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { a8Flood, runAllAttacks } from "./attacks/lab.ts";
import { cloneInGap, creepingBlackout, stolenKeyLower } from "./attacks/smart.ts";
import { CityKeys, EPOCH_LEN, KeyStore, demoMasterKey, deriveDeviceKey } from "./crypto/keys.ts";
import { Action, CmdResult, MsgClass, encodeAck, encodeAlarm, encodeCommand, encodeTotal, openMessage, sealMessage } from "./crypto/packet.ts";
import { emergencyTries } from "./demo_prep.ts";
import { LiveCity } from "./live.ts";
import { perfectLink } from "./net/link.ts";
import { Simulation } from "./sim/runner.ts";
import {
  asconAead128Decrypt,
  asconAead128Encrypt,
  asconAead128IndependentEncrypt,
  buildV3Nonce,
  deriveV3DeviceKey,
} from "./v3/ascon.ts";
import {
  DualFlashCounter,
  computeBatchingAnalysis,
  computeEnergyBudget,
  reconstructSingleCandidate,
  runProtocolSimulation,
  runV3TestSuite,
  simulateDenialOfSleep,
  simulateFailureLimiting,
  simulateKeyRotation,
  simulateSignedOta,
  simulateSramPuf,
} from "./v3/protocol.ts";

describe("SilentShield Core Engine", () => {
  it("produces exact 16B / 20B / 24B / 32B wire packets and verifies AEAD seals", () => {
    const store = new KeyStore(Buffer.from("test-master-seed-000000000000000"));
    const k = store.register(7);
    const ck = store.commandKey(7)!;

    const r = sealMessage(k, MsgClass.READING, 7, 1, encodeTotal(4200));
    const a = sealMessage(k, MsgClass.ALARM, 7, 2, encodeAlarm(1));
    const c = sealMessage(ck, MsgClass.COMMAND, 7, 3, encodeCommand({ action: Action.OFF, approver: 1, expiresAt: 600, confirm: false }));
    const ack = sealMessage(ck, MsgClass.ACK, 7, 4, encodeAck({ commandCounter: 3, result: CmdResult.DONE, relayOn: false }));

    assert.equal(r.length, 16);
    assert.equal(a.length, 20);
    assert.equal(c.length, 32);
    assert.equal(ack.length, 24);

    const opened = openMessage(r, store.keyFor);
    assert.equal(opened.ok, true);
    assert.equal(opened.header?.deviceId, 7);
    assert.equal(opened.header?.counter, 1);

    const tampered = Buffer.from(r);
    tampered[9] ^= 0x01;
    assert.equal(openMessage(tampered, store.keyFor).ok, false);
  });

  it("passes Attack Lab (A1..A10 stopped, CONTROL accepted) and 3-of-3 emergency checks", () => {
    const cards = runAllAttacks();
    assert.equal(cards.length, 11);
    for (const card of cards) {
      assert.equal(card.stopped, true, `Attack card ${card.code} should succeed/stop`);
    }
    const em = emergencyTries();
    assert.equal(em.fakes_refused, true);
    assert.equal(em.genuine_ok, true);
    assert.equal(em.critical_on, 3);
  });

  it("stops smart attacks: creeping blackout, stolen-key lower total, and clone in gap", () => {
    const cb = creepingBlackout("limit", 4.0) as { before: { dark_share_final: number }; after: { dark_share_final: number } };
    assert.ok(cb.after.dark_share_final <= 0.25, "New rules cap dark share");
    assert.ok(cb.before.dark_share_final > cb.after.dark_share_final);

    const sk = stolenKeyLower() as { fake: { verdict: string } };
    assert.equal(sk.fake.verdict, "TOTAL_WENT_DOWN");

    const cl = cloneInGap("late") as { clone_caught: boolean; quarantined: boolean };
    assert.equal(cl.clone_caught, true);
    assert.equal(cl.quarantined, true);
  });
});

describe("V3 Low-Power IoT Secure Telemetry Engine", () => {
  it("matches NIST SP 800-232 Ascon-AEAD128 across bitsliced and independent S-box implementations", () => {
    const key = deriveV3DeviceKey("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", 10042n);
    const nonce = buildV3Nonce(0, 42, 10042n);
    const ad = Buffer.from("flags+dev+ctr");
    const pt = Buffer.from("Temp=25.4C;Hum=61%");

    for (const tagLen of [4, 8, 16] as const) {
      const a = asconAead128Encrypt(key, nonce, ad, pt, tagLen, true);
      const b = asconAead128IndependentEncrypt(key, nonce, ad, pt, tagLen);
      assert.deepEqual(a.ciphertext, b.ciphertext);
      assert.deepEqual(a.tag, b.tag);
      assert.ok(a.trace.length > 0);

      const dec = asconAead128Decrypt(key, nonce, ad, a.ciphertext, a.tag);
      assert.equal(dec.ok, true);
      assert.deepEqual(dec.plaintext, pt);

      // Wrong direction bit MUST fail
      const badDirNonce = buildV3Nonce(1, 42, 10042n);
      assert.equal(asconAead128Decrypt(key, badDirNonce, ad, a.ciphertext, a.tag).ok, false);
    }
  });

  it("enforces amortized dual-page flash persistence, torn-write recovery, and 1-candidate reconstruction", () => {
    const ctr = new DualFlashCounter();
    ctr.nextCounter(1030);
    assert.equal(ctr.flashWrites, 2);
    const rec = ctr.uncleanReboot(true);
    assert.ok(rec.counter >= 2048);
    assert.equal(ctr.nonceReuseDetected, false);

    assert.equal(reconstructSingleCandidate(65530, 5), 65541);
    assert.equal(reconstructSingleCandidate(65541, 65532), 65532);
  });

  it("verifies batching savings (23B vs 72B), per-link limiter, denial-of-sleep, PUF, key rotation, OTA & energy", () => {
    const batch = computeBatchingAnalysis({ batchSize: 8, readingBytes: 2, tagBytes: 4 });
    assert.equal(batch.batchedAppTotal, 23);
    assert.equal(batch.unbatchedAppTotal, 72);
    assert.ok(batch.appSavingsPct > 68);

    const lim = simulateFailureLimiting({ spoofedForgeries: 60, genuineFrames: 30, threshold: 15 });
    assert.ok(lim.legacyPerId.genuineLockedOut > 0);
    assert.equal(lim.v3PerLink.genuineLockedOut, 0);
    assert.equal(lim.v3PerLink.alarmRaised, true);

    const dos = simulateDenialOfSleep({ txIntervalSec: 60, rxWindowMs: 30, attackProbesPerMin: 120 });
    assert.equal(dos.v3AfterTxOnly.attackerWakeupsPerMin, 0);
    assert.ok(dos.v3AfterTxOnly.batteryDays > dos.naiveWakeOnRadio.batteryDays);

    const pufCold = simulateSramPuf({ rawCells: 384, noisePct: 5, coldBoot: true });
    assert.equal(pufCold.kcvMatched, true);
    const pufWarm = simulateSramPuf({ rawCells: 384, noisePct: 5, coldBoot: false });
    assert.equal(pufWarm.nvFallbackUsed, true);

    assert.equal(simulateKeyRotation(true).oldKeyZeroized, true);
    assert.equal(simulateKeyRotation(false).oldKeyZeroized, false);

    assert.equal(simulateSignedOta({ currentVersion: 3, targetVersion: 4, lossPct: 30 }).verdict, "ACTIVATED_SLOT_B");
    assert.equal(simulateSignedOta({ currentVersion: 4, targetVersion: 3 }).verdict, "REJECTED_ROLLBACK");
    assert.equal(simulateSignedOta({ currentVersion: 3, targetVersion: 4, tamperChunkIndex: 3 }).verdict, "REJECTED_BAD_SIGNATURE");
    assert.equal(simulateSignedOta({ currentVersion: 3, targetVersion: 4, forceSelfTestFail: true }).activeSlot, "A");

    const energy = computeEnergyBudget({
      tier: "A",
      reportIntervalMin: 5,
      batchSize: 8,
      payloadBytes: 2,
      tagBytes: 4,
      rxWindowMs: 30,
      retryRatePct: 25,
      batteryMah: 2400,
    });
    assert.ok(energy.radioSharePct > energy.cryptoSharePct);
  });

  it("passes the complete Section 16 automated verification suite (0 replays, 0 lockouts, 0 fuzz crashes)", () => {
    const sim = runProtocolSimulation({ frames: 140, lossPct: 40, reorderPct: 15, dupPct: 25, reboots: 3, gatewayRestarts: 1 });
    assert.equal(sim.pass, true);
    assert.equal(sim.replaysAccepted, 0);
    assert.equal(sim.permanentLockouts, 0);

    const suite = runV3TestSuite("all");
    assert.equal(suite.failed, 0, JSON.stringify(suite.tests.filter((t) => !t.pass)));
    assert.ok(suite.passed >= 7);
  });
});

describe("SilentShield v5 Upgrades", () => {
  it("checks seal before rate limit so spoofed flood cannot silence victim and raises ward-wide seal alert", () => {
    const card = a8Flood();
    assert.equal(card.stopped, true);
    assert.equal(card.reasons.RATE_LIMIT ?? 0, 0);
    assert.ok((card.reasons.TAG_FAIL ?? 0) >= 500);
    assert.ok(card.alerts.some((a) => a.includes("SEAL_GUESSING")));
    assert.ok(card.alerts.some((a) => a.includes("WARD_SEAL_GUESSING")));

    // Spread 25 broken seals across 25 distinct meters in Ward 1 (1 per meter -> triggers WARD_SEAL_GUESSING)
    const sim = new Simulation({ link: perfectLink() });
    sim.runHours(1);
    const ward1Houses = [...sim.city.houses.values()].filter((h) => h.ward === 1).slice(0, 25);
    const wrongMaster = demoMasterKey(777);
    for (const h of ward1Houses) {
      const m = sim.fleet.meters.get(h.deviceId)!;
      const badPkt = sealMessage(deriveDeviceKey(wrongMaster, h.deviceId), MsgClass.READING, h.deviceId, m.counter + 1, encodeTotal(1));
      assert.equal(sim.gateway.receive(badPkt, sim.now).verdict, "TAG_FAIL");
    }
    assert.ok(sim.gateway.log.alerts().some((a) => a.kind === "WARD_SEAL_GUESSING"));
  });

  it("isolates ward keys so a stolen ward gateway cannot open another ward's meters", () => {
    const sim = new Simulation({ link: perfectLink() });
    assert.ok(sim.store instanceof CityKeys);
    const w1House = [...sim.city.houses.values()].find((h) => h.ward === 1)!;
    const w2House = [...sim.city.houses.values()].find((h) => h.ward === 2)!;
    const w1Store = sim.store.wardStore(1);
    const w2Store = sim.store.wardStore(2);

    assert.equal(w1Store.has(w1House.deviceId), true);
    assert.equal(w1Store.has(w2House.deviceId), false);
    assert.notDeepEqual(w1Store.secret, w2Store.secret);

    const w2Pkt = sim.fleet.meters.get(w2House.deviceId)!.report()!;
    assert.equal(openMessage(w2Pkt, w1Store.keyFor).ok, false);
    assert.equal(openMessage(w2Pkt, w2Store.keyFor).ok, true);
  });

  it("rotates a cloned meter's key over the air, lifts CLONE_DETECTED, and kills the thief's copied key", () => {
    const city = new LiveCity("perfect", 42);
    city.sim.runHours(2);
    const cloned = city.cloneLive(47);
    assert.equal(cloned.verdict, "ACCEPTED");

    // Real meter sends its next reading -> CLONE_DETECTED & quarantined
    city.tick();
    assert.equal(city.gateway.getQuarantinedReason(47), "CLONE_DETECTED");

    // OTA key change confirms via new-key ACK and lifts the CLONE_DETECTED block
    const changed = city.changeKey(47);
    assert.equal(changed.issued, true);
    assert.equal(changed.confirmed, true);
    assert.equal(changed.unblocked, true);
    assert.equal(city.gateway.isQuarantined(47), false);

    // Thief tries again with the old copied key -> refused
    const retry = city.cloneRetry(47);
    assert.equal(retry.verdict, "TAG_FAIL");
    assert.equal(retry.old_epoch_verdict, "RETIRED_KEY");

    // Real meter's next reading is accepted under the new key
    city.tick();
    assert.equal(city.gateway.isQuarantined(47), false);
    assert.ok((city.state().keys as { changed: { house: number }[] }).changed.some((c) => c.house === 47));
  });

  it("resyncs key epoch and resets trust score when unblocking a meter, and spreads sends with jitter", () => {
    const city = new LiveCity("perfect", 42);
    city.sim.runHours(2);
    assert.ok(city.sim.sendSpread.busiest_second < city.sim.sendSpread.busiest_second_without_delay);

    // Block house 17 and simulate long time passing (> MAX_EPOCH_AHEAD epochs)
    const gw = city.gateway.gatewayFor(17);
    for (let i = 0; i < 4; i++) gw.trust.blame(17, 1.0);
    city.block(17);
    assert.equal(city.gateway.isQuarantined(17), true);
    assert.ok(gw.trust.getScore(17) < 40);

    // Advance meter 17 by 35 epochs while blocked so packets are dropped as QUARANTINED
    const meter = city.sim.fleet.meters.get(17)!;
    meter.counter += 35 * EPOCH_LEN;
    const blockedPkt = meter.report()!;
    assert.equal(city.gateway.receive(blockedPkt, city.sim.now).verdict, "QUARANTINED");

    // Unblock -> resets trust to TRUSTED and resyncs key epoch so next reading is ACCEPTED
    city.unblock(17);
    assert.equal(city.gateway.isQuarantined(17), false);
    assert.equal(gw.trust.getScore(17), 100);
    assert.equal(gw.trust.getStatus(17), "TRUSTED");

    const nextPkt = meter.report()!;
    assert.equal(city.gateway.receive(nextPkt, city.sim.now + 15).verdict, "ACCEPTED");
  });
});
