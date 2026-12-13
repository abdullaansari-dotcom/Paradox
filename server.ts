// SilentShield + V3 IoT Telemetry Lab full-stack server (Express + ws + Vite middleware on port 3000).

import http from "node:http";
import path from "node:path";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { ATTACKS, runAttack } from "./server/attacks/lab.ts";
import { cloneInGap, creepingBlackout, stolenKeyLower } from "./server/attacks/smart.ts";
import { BenchJob } from "./server/bench.ts";
import { OFFICIALS } from "./server/commands/emergency.ts";
import { EPOCH_LEN, KEY_BYTES } from "./server/crypto/keys.ts";
import { Action, HEADER_SIZE, NONCE_BYTES, TAG_BYTES, type ActionValue } from "./server/crypto/packet.ts";
import { buildDemoAsync, freshDemoCity } from "./server/demo_prep.ts";
import { SAVE_EVERY } from "./server/devices/meter.ts";
import { DARK_CAP, OFF_LIMIT, SLOW_LIMIT } from "./server/gateway/breaker.ts";
import { FINGERPRINT_BYTES, WINDOW } from "./server/gateway/replay.ts";
import { LiveCity, cardMessage } from "./server/live.ts";
import {
  asconAead128Decrypt,
  asconAead128Encrypt,
  buildV3Nonce,
  deriveV3DeviceKey,
} from "./server/v3/ascon.ts";
import {
  DualFlashCounter,
  V3GatewayVerifier,
  V3MsgType,
  buildV3AssociatedData,
  computeBatchingAnalysis,
  computeEnergyBudget,
  encodeV3Frame,
  reconstructSingleCandidate,
  runProtocolSimulation,
  runV3TestSuite,
  simulateDenialOfSleep,
  simulateFailureLimiting,
  simulateKeyRotation,
  simulateSignedOta,
  simulateSramPuf,
  type V3PadClass,
  type V3TagBytes,
} from "./server/v3/protocol.ts";

const PORT = Number(process.env.PORT ?? 3000);
const DEFAULT_SPEED = 2.0;
const EMERGENCY_HOLD_S = 300.0;
const SECOND_KEY_HOLD_S = 90.0;
const MIN_SPEED = 0.25;
const MAX_SPEED = 50.0;
const OFFICIAL_SET = new Set<string>(OFFICIALS);

class Hub {
  city: LiveCity;
  speed = DEFAULT_SPEED;
  paused = false;
  watchers = new Set<WebSocket>();
  holdSince: number | null = null;
  bench = new BenchJob();
  recorded: Record<string, unknown> = {};
  preparedReady = false;
  private tickerTimer: NodeJS.Timeout | null = null;

  constructor(weather: string = "perfect") {
    this.city = new LiveCity(weather);
  }

  broadcast(message: Record<string, unknown>): void {
    const text = JSON.stringify(message);
    for (const ws of [...this.watchers]) {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.send(text);
        } catch {
          this.watchers.delete(ws);
        }
      } else {
        this.watchers.delete(ws);
      }
    }
  }

  step(n: number = 1): Record<string, unknown> {
    const count = Math.max(1, Math.min(n, 96 * 7));
    const before = count > 1 ? this.city.scoreboard() : null;
    const msgs: Record<string, unknown>[] = [];
    for (let i = 0; i < count; i++) {
      msgs.push(this.city.tick());
    }
    let last = msgs[msgs.length - 1];
    if (before !== null) {
      last = { ...last, skipped: { slots: count, before, after: last.scoreboard } };
    }
    if (count > 1) {
      const changedMap = new Map<number, Record<string, unknown>>();
      const verdicts: Record<string, number> = {};
      const alerts: unknown[] = [];
      const reports: unknown[] = [];
      let eventsTotal = 0;
      for (const m of msgs) {
        if (Array.isArray(m.alerts)) alerts.push(...m.alerts);
        if (Array.isArray(m.reports)) reports.push(...m.reports);
        if (Array.isArray(m.changed)) {
          for (const c of m.changed as Record<string, unknown>[]) {
            changedMap.set(c.id as number, c);
          }
        }
        eventsTotal += Number(m.events_total ?? 0);
        const mv = (m.verdicts ?? {}) as Record<string, number>;
        for (const [k, v] of Object.entries(mv)) {
          verdicts[k] = (verdicts[k] ?? 0) + v;
        }
      }
      last = {
        ...last,
        alerts,
        reports,
        changed: [...changedMap.values()],
        events_total: eventsTotal,
        slots: count,
        verdicts,
      };
    }
    this.broadcast(last);
    return last;
  }

  control(what: string, result: Record<string, unknown>): Record<string, unknown> {
    const news = this.city.news();
    this.broadcast({ type: "control", what, result, ...this.city.clock(), ...news });
    return result;
  }

  holding(): boolean {
    const emergency = this.city.emergencyWaiting();
    const wait = this.city.secondKeyWait().length > 0;
    if (!wait && !emergency) {
      this.holdSince = null;
      return false;
    }
    const nowSec = performance.now() / 1000;
    if (this.holdSince === null) this.holdSince = nowSec;
    return nowSec - this.holdSince < (emergency ? EMERGENCY_HOLD_S : SECOND_KEY_HOLD_S);
  }

  startTicker(): void {
    const loop = () => {
      if (!this.paused && !this.holding()) {
        this.step(1);
      }
      const delayMs = Math.max(20, Math.round(1000 / Math.max(MIN_SPEED, this.speed)));
      this.tickerTimer = setTimeout(loop, delayMs);
    };
    this.tickerTimer = setTimeout(loop, Math.round(1000 / this.speed));
  }

  stopTicker(): void {
    if (this.tickerTimer) {
      clearTimeout(this.tickerTimer);
      this.tickerTimer = null;
    }
  }
}

function getRecorded(hub: Hub, ...keys: string[]): Record<string, unknown> | null {
  let node: unknown = hub.recorded;
  for (const k of keys) {
    if (node && typeof node === "object" && k in (node as Record<string, unknown>)) {
      node = (node as Record<string, unknown>)[k];
    } else {
      return null;
    }
  }
  if (node && typeof node === "object" && !Array.isArray(node)) {
    return { ...(node as Record<string, unknown>), recorded: hub.recorded.made_at };
  }
  return null;
}

function parseAction(value: unknown): ActionValue | null {
  if (value === "ON") return Action.ON;
  if (value === "OFF") return Action.OFF;
  return null;
}

export async function startServer() {
  const hub = new Hub("perfect");
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  // Serve benchmark chart PNGs if available
  const chartDir = hub.bench.getChartDir();
  if (chartDir) {
    app.use("/bench/files", express.static(chartDir));
  }

  // ------------------------------------------------------------------ SilentShield Read Routes
  app.get("/health", (_req, res) => {
    res.json({ status: "ok", project: "SilentShield", version: "v5", prepared: hub.preparedReady });
  });

  app.get("/state", (_req, res) => {
    res.json({
      ...hub.city.state(),
      speed: hub.speed,
      paused: hub.paused,
      second_key_hold_s: SECOND_KEY_HOLD_S,
    });
  });

  app.get("/events", (req, res) => {
    const limit = Math.max(1, Math.min(Number(req.query.limit ?? 50) || 50, 1000));
    const device = req.query.device !== undefined ? Number(req.query.device) : null;
    const after = req.query.after !== undefined ? Number(req.query.after) : null;
    const log = hub.city.gateway.log;
    if (after !== null && !Number.isNaN(after)) {
      res.json(log.eventsSince(after, limit, device !== null && !Number.isNaN(device) ? device : null));
    } else {
      res.json(log.latestEvents(limit, device !== null && !Number.isNaN(device) ? device : null));
    }
  });

  app.get("/cases", (_req, res) => {
    res.json(hub.city.cases());
  });

  app.get("/alerts", (_req, res) => {
    res.json(hub.city.gateway.log.alertsSince(0));
  });

  // ------------------------------------------------------------------ Attack Lab
  app.get("/attacks", (_req, res) => {
    res.json(Object.entries(ATTACKS).map(([code, fn]) => ({ code, name: fn.name })));
  });

  app.post("/attack/:code", (req, res) => {
    const code = String(req.params.code).toUpperCase();
    if (!(code in ATTACKS)) {
      res.status(404).json({ detail: `unknown attack ${code}` });
      return;
    }
    const card = runAttack(code);
    hub.broadcast(cardMessage(card));
    res.json(card);
  });

  // ------------------------------------------------------------------ Caught & Quarantine
  app.get("/caught", (_req, res) => {
    res.json(hub.city.caughtView());
  });

  app.post("/caught/switch-off", (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? (req.body.ids as number[]) : null;
    res.json(hub.control("switch_off_caught", hub.city.switchOffCaught(ids)));
  });

  app.post("/caught/block/:house_id", (req, res) => {
    const houseId = Number(req.params.house_id);
    try {
      res.json(hub.control("block", hub.city.block(houseId)));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(msg.includes("Critical") ? 403 : 404).json({ detail: msg });
    }
  });

  app.post("/caught/unblock/:house_id", (req, res) => {
    const houseId = Number(req.params.house_id);
    try {
      res.json(hub.control("unblock", hub.city.unblock(houseId)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  // ------------------------------------------------------------------ Emergency 3-of-3
  app.get("/emergency", (_req, res) => {
    res.json(hub.city.emergencyView());
  });

  app.post("/emergency/order", (_req, res) => {
    res.json(hub.control("emergency_order", hub.city.emergencyNew()));
  });

  app.post("/emergency/sign/:official", (req, res) => {
    const official = String(req.params.official);
    if (!OFFICIAL_SET.has(official)) {
      res.status(404).json({ detail: `unknown official ${official}` });
      return;
    }
    res.json(hub.control("emergency_sign", hub.city.emergencySign(official)));
  });

  app.post("/emergency/execute", (req, res) => {
    const forge = typeof req.query.forge === "string" && req.query.forge ? req.query.forge : null;
    const replay = req.query.replay === "true";
    const sneakCritical = req.query.sneak_critical === "true";
    if (forge !== null && !OFFICIAL_SET.has(forge)) {
      res.status(404).json({ detail: `unknown official ${forge}` });
      return;
    }
    res.json(hub.control("emergency_execute", hub.city.emergencyExecute(forge, replay, sneakCritical)));
  });

  app.post("/emergency/lift", (_req, res) => {
    res.json(hub.control("emergency_lift", hub.city.emergencyLift()));
  });

  // ------------------------------------------------------------------ Case Files & Final
  app.get("/casefiles", (_req, res) => {
    if (!hub.recorded.cases) {
      res.status(503).json({ detail: "case files are still being recorded" });
      return;
    }
    res.json(hub.recorded.cases);
  });

  app.get("/final", (_req, res) => {
    if (!hub.recorded.attack_lab) {
      res.status(503).json({ detail: "demo stories are still preparing, retry in a moment" });
      return;
    }
    res.json({
      made_at: hub.recorded.made_at,
      attack_lab: hub.recorded.attack_lab,
      stories: {
        thieves: hub.recorded.thieves,
        blackout: hub.recorded.blackout,
        stolen_key: hub.recorded.stolen_key,
        clone: hub.recorded.clone,
        emergency: hub.recorded.emergency,
      },
      design: {
        header_bytes: HEADER_SIZE,
        nonce_bytes: NONCE_BYTES,
        tag_bytes: {
          READING: TAG_BYTES[0],
          ALARM: TAG_BYTES[1],
          COMMAND: TAG_BYTES[2],
          ACK: TAG_BYTES[3],
        },
        key_bytes: KEY_BYTES,
        epoch_messages: EPOCH_LEN,
        save_every: SAVE_EVERY,
        replay_window: WINDOW,
        fingerprint_bytes: FINGERPRINT_BYTES,
        off_limit: OFF_LIMIT,
        slow_limit: SLOW_LIMIT,
        dark_cap: DARK_CAP,
      },
    });
  });

  // ------------------------------------------------------------------ Commands & Breaker
  app.post("/command", (req, res) => {
    const deviceId = Number(req.body?.device_id);
    const action = parseAction(req.body?.action);
    const approver = Math.max(1, Math.min(65535, Number(req.body?.approver ?? 1) || 1));
    const confirm = Boolean(req.body?.confirm ?? false);
    if (!action || Number.isNaN(deviceId)) {
      res.status(400).json({ detail: "device_id and action (ON/OFF) are required" });
      return;
    }
    try {
      const result = hub.city.command(deviceId, action, approver, confirm);
      if (!result.issued) {
        res.status(409).json({ detail: String(result.why ?? "command refused") });
        return;
      }
      res.json(hub.control("command", result));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/breaker/release", (_req, res) => {
    res.json(hub.control("breaker_release", hub.city.releaseHeld()));
  });

  // ------------------------------------------------------------------ Demo & Smart Hackers
  app.get("/demo/recorded/pattern", (_req, res) => {
    const r = getRecorded(hub, "pattern");
    if (!r) {
      res.status(503).json({ detail: "recorded pattern still preparing" });
      return;
    }
    res.json(r);
  });

  app.get("/demo/recorded/thieves", (req, res) => {
    const homes = String(Number(req.query.homes ?? 5) || 5);
    const r = getRecorded(hub, "thieves", homes);
    if (!r) {
      res.status(503).json({ detail: "recorded thieves run still preparing" });
      return;
    }
    res.json(r);
  });

  app.get("/demo/creeping-blackout", (req, res) => {
    const pace = String(req.query.pace ?? "limit");
    const hours = Math.max(1.0, Math.min(Number(req.query.hours ?? 4.0) || 4.0, 8.0));
    const live = req.query.live === "true";
    if (!live && hours === 4.0) {
      const r = getRecorded(hub, "blackout", pace);
      if (r) {
        res.json(r);
        return;
      }
    }
    try {
      res.json(creepingBlackout(pace, hours));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/demo/stolen-key", (req, res) => {
    const live = req.query.live === "true";
    if (!live) {
      const r = getRecorded(hub, "stolen_key");
      if (r) {
        res.json(r);
        return;
      }
    }
    res.json(stolenKeyLower());
  });

  app.get("/demo/clone", (req, res) => {
    const order = String(req.query.order ?? "late");
    const live = req.query.live === "true";
    if (!live) {
      const r = getRecorded(hub, "clone", order);
      if (r) {
        res.json(r);
        return;
      }
    }
    try {
      res.json(cloneInGap(order));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/demo/slow-thieves", (_req, res) => {
    res.json(hub.city.slowThievesView());
  });

  app.post("/demo/slow-thieves", (req, res) => {
    const tid = req.body?.transformer_id !== undefined && req.body?.transformer_id !== null
      ? Number(req.body.transformer_id)
      : null;
    const homes = Math.max(1, Math.min(14, Number(req.body?.homes ?? 5) || 5));
    const fraction = Math.max(0.05, Math.min(0.9, Number(req.body?.fraction ?? 0.2) || 0.2));
    try {
      res.json(hub.control("slow_thieves", hub.city.startSlowThieves(tid, homes, fraction)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/demo/slow-thieves/stop", (_req, res) => {
    res.json(hub.control("slow_thieves_stop", hub.city.stopSlowThieves()));
  });

  app.post("/demo/clone-live", (_req, res) => {
    res.json(hub.control("clone_live", hub.city.cloneLive()));
  });

  app.post("/keys/change/:house_id", (req, res) => {
    const houseId = Number(req.params.house_id);
    try {
      res.json(hub.control("change_key", hub.city.changeKey(houseId)));
    } catch (err) {
      const status = (err as Error & { status?: number }).status ?? 404;
      res.status(status).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/demo/clone-retry", (_req, res) => {
    try {
      res.json(hub.control("clone_retry", hub.city.cloneRetry()));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  // ------------------------------------------------------------------ Live Attacks & Network
  app.post("/live/steal", (req, res) => {
    const houseId = Number(req.body?.house_id);
    const fraction = Math.max(0, Math.min(1, Number(req.body?.fraction ?? 0.7)));
    try {
      res.json(hub.control("steal", hub.city.steal(houseId, fraction)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/live/hook", (req, res) => {
    const tid = Number(req.body?.transformer_id);
    const kw = Math.max(0, Math.min(50, Number(req.body?.kw ?? 1.5)));
    try {
      res.json(hub.control("hook", hub.city.hook(tid, kw)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/live/cover/:device_id", (req, res) => {
    const devId = Number(req.params.device_id);
    try {
      res.json(hub.control("open_cover", hub.city.openCover(devId)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/gateway/:ward", (req, res) => {
    const ward = Number(req.params.ward);
    const up = Boolean(req.body?.up);
    try {
      res.json(hub.control("gateway", hub.city.setGateway(ward, up)));
    } catch (err) {
      res.status(404).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/link/outage", (req, res) => {
    res.json(hub.control("outage", hub.city.setOutage(Boolean(req.body?.down))));
  });

  app.post("/link/weather", (req, res) => {
    const weather = String(req.body?.weather ?? "perfect");
    try {
      res.json(hub.control("weather", hub.city.setWeather(weather)));
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  // ------------------------------------------------------------------ Simulation Clock
  app.post("/sim/speed", (req, res) => {
    const s = Math.max(MIN_SPEED, Math.min(MAX_SPEED, Number(req.body?.slots_per_second ?? DEFAULT_SPEED)));
    hub.speed = s;
    res.json({ slots_per_second: hub.speed, sim_minutes_per_second: hub.speed * 15 });
  });

  app.post("/sim/pause", (_req, res) => {
    hub.paused = true;
    res.json({ paused: true });
  });

  app.post("/sim/resume", (_req, res) => {
    hub.paused = false;
    res.json({ paused: false });
  });

  app.post("/sim/step", (req, res) => {
    const n = Number(req.query.n ?? 1) || 1;
    res.json(hub.step(n));
  });

  app.post("/sim/reset", (req, res) => {
    const prepared = req.query.prepared === "true";
    hub.city = prepared ? freshDemoCity() : new LiveCity(hub.city.weather);
    hub.broadcast({ type: "hello", state: { ...hub.city.state(), speed: hub.speed, paused: hub.paused } });
    res.json({ reset: true });
  });

  // ------------------------------------------------------------------ Proof Benchmarks
  app.get("/bench", (_req, res) => {
    const data = hub.bench.getBenchResponse();
    if (!data) {
      res.status(404).json({ detail: "No benchmark summary yet" });
      return;
    }
    res.json(data);
  });

  app.post("/bench/run", (_req, res) => {
    if (hub.bench.running) {
      res.status(409).json({ detail: "measurements are already running" });
      return;
    }
    void hub.bench.run();
    res.json({ ...hub.bench.status(), running: true });
  });

  app.get("/bench/status", (_req, res) => {
    res.json(hub.bench.status());
  });

  // ------------------------------------------------------------------ V3 Low-Power IoT Telemetry Lab API
  app.post("/api/v3/ascon", (req, res) => {
    try {
      const plaintextStr = String(req.body?.plaintext ?? "T=24.6C;V=3.58V").slice(0, 64);
      const direction: 0 | 1 = Number(req.body?.direction) === 1 ? 1 : 0;
      const counter = Math.max(0, Number(req.body?.counter ?? 42) >>> 0);
      const deviceId = BigInt(Math.max(1, Number(req.body?.deviceId ?? 10042) >>> 0));
      const tagBytes: V3TagBytes =
        req.body?.tagBytes === 8 ? 8 : req.body?.tagBytes === 16 ? 16 : 4;
      const tamperByte = Boolean(req.body?.tamperByte);
      const wrongDirection = Boolean(req.body?.wrongDirection);
      const wrongDevice = Boolean(req.body?.wrongDevice);

      const masterHex = "4f8a9c12e3017b55a0d49c6e18f2b74190a1c2d3e4f5061728394a5b6c7d8e9f";
      const key = deriveV3DeviceKey(masterHex, deviceId);
      const nonce = buildV3Nonce(direction, counter, deviceId);
      const ad = buildV3AssociatedData(0xc0, deviceId, counter);
      const ptBuf = Buffer.from(plaintextStr, "utf-8");

      const enc = asconAead128Encrypt(key, nonce, ad, ptBuf, tagBytes, true);

      const rxCt = Buffer.from(enc.ciphertext);
      if (tamperByte && rxCt.length > 0) rxCt[0] ^= 0x01;
      const rxDir: 0 | 1 = wrongDirection ? (direction === 0 ? 1 : 0) : direction;
      const rxDev = wrongDevice ? deviceId + 1n : deviceId;
      const rxNonce = buildV3Nonce(rxDir, counter, rxDev);
      const rxAd = buildV3AssociatedData(0xc0, rxDev, counter);
      const dec = asconAead128Decrypt(key, rxNonce, rxAd, rxCt, enc.tag);

      res.json({
        keyHex: key.toString("hex"),
        nonceHex: nonce.toString("hex"),
        nonceParts: {
          directionBit: direction,
          zeroPaddingBits: 31,
          counter32: counter,
          deviceId64: deviceId.toString(16).padStart(16, "0"),
        },
        adHex: ad.toString("hex"),
        plaintextHex: ptBuf.toString("hex"),
        ciphertextHex: enc.ciphertext.toString("hex"),
        tagHex: enc.tag.toString("hex"),
        fullTagHex: enc.fullTag.toString("hex"),
        tagBytes,
        forgeryChance: tagBytes === 4 ? "2^-32" : tagBytes === 8 ? "2^-64" : "2^-128",
        encryptUs: enc.durationUs,
        decryptOk: dec.ok,
        decryptedText: dec.plaintext ? dec.plaintext.toString("utf-8") : null,
        expectedTagHex: dec.computedTag.toString("hex"),
        decryptUs: dec.durationUs,
        trace: enc.trace,
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/v3/frame", (req, res) => {
    try {
      const counter = Math.max(0, Number(req.body?.counter ?? 16) >>> 0);
      const deviceId = BigInt(Math.max(1, Number(req.body?.deviceId ?? 10042) >>> 0));
      const payloadHex = typeof req.body?.payloadHex === "string" ? req.body.payloadHex : "09c40e10";
      const payload = Buffer.from(payloadHex.replace(/[^0-9a-fA-F]/g, "").slice(0, 60) || "09c4", "hex");
      const tagBytes: V3TagBytes = req.body?.tagBytes === 8 ? 8 : req.body?.tagBytes === 16 ? 16 : 4;
      const padClass: V3PadClass =
        req.body?.padClass === 8 ? 8 : req.body?.padClass === 16 ? 16 : req.body?.padClass === 32 ? 32 : 0;
      const forceSync = req.body?.sync !== undefined ? Boolean(req.body.sync) : counter % 16 === 0;
      const msgType = Number(req.body?.msgType ?? V3MsgType.TELEMETRY) & 3;

      const key = deriveV3DeviceKey("4f8a9c12e3017b55a0d49c6e18f2b74190a1c2d3e4f5061728394a5b6c7d8e9f", deviceId);
      const encoded = encodeV3Frame({
        key,
        deviceId,
        direction: 0,
        counter,
        payload,
        msgType,
        tagBytes,
        sync: forceSync,
        padClass,
      });

      const gw = new V3GatewayVerifier(key, deviceId);
      const verified = gw.receive(encoded.frame, deviceId, 0, forceSync ? counter : undefined);

      res.json({
        totalBytes: encoded.frame.length,
        overheadBytes: encoded.overheadBytes,
        payloadBytes: encoded.payloadBytes,
        rawInputBytes: payload.length,
        flagsByte: encoded.flagsByte,
        flagsBinary: encoded.flagsByte.toString(2).padStart(8, "0"),
        counterLow16: encoded.counterLow16,
        counterLow16Hex: encoded.counterLow16.toString(16).padStart(4, "0"),
        fullCounter: encoded.fullCounter,
        sync: encoded.sync,
        tagBytes: encoded.tagBytes,
        padClass,
        adHex: encoded.adHex,
        nonceHex: encoded.nonceHex,
        ciphertextHex: encoded.ciphertextHex,
        tagHex: encoded.tagHex,
        frameHex: encoded.frameHex,
        gatewayVerified: verified.accepted,
        gatewayReason: verified.reason,
        reconstructedCounter: verified.candidateCounter,
      });
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/v3/counter/sim", (req, res) => {
    const messagesToSend = Math.max(1, Math.min(4096, Number(req.body?.messagesToSend ?? 1030)));
    const uncleanReboots = Math.max(0, Math.min(5, Number(req.body?.uncleanReboots ?? 1)));
    const injectPowerLoss = Boolean(req.body?.injectPowerLoss ?? true);
    const nMaxProbe = Math.max(0, Number(req.body?.nMaxProbe ?? 65530) >>> 0);
    const low16Probe = Math.max(0, Math.min(65535, Number(req.body?.low16Probe ?? 5)));

    const ctr = new DualFlashCounter();
    const firstChunk = Math.floor(messagesToSend / (uncleanReboots + 1));
    for (let r = 0; r <= uncleanReboots; r++) {
      ctr.nextCounter(Math.max(1, firstChunk));
      if (r < uncleanReboots) {
        ctr.uncleanReboot(injectPowerLoss && r === 0);
      }
    }
    const candidate = reconstructSingleCandidate(nMaxProbe, low16Probe);

    res.json({
      ...ctr.snapshot(),
      reconstructionDemo: {
        nMax: nMaxProbe,
        low16: low16Probe,
        candidate,
        mode: candidate > nMaxProbe ? "FORWARD_WRAP" : "IN_WINDOW_LOOKBACK",
        trialDecodings: 1,
      },
    });
  });

  app.post("/api/v3/protocol/sim", (req, res) => {
    const result = runProtocolSimulation({
      frames: Number(req.body?.frames ?? 120),
      lossPct: Number(req.body?.lossPct ?? 35),
      reorderPct: Number(req.body?.reorderPct ?? 15),
      dupPct: Number(req.body?.dupPct ?? 20),
      reboots: Number(req.body?.reboots ?? 3),
      gatewayRestarts: Number(req.body?.gatewayRestarts ?? 1),
      seed: Number(req.body?.seed ?? 9001),
    });
    res.json(result);
  });

  app.post("/api/v3/batching", (req, res) => {
    res.json(
      computeBatchingAnalysis({
        batchSize: Number(req.body?.batchSize ?? 8),
        readingBytes: Number(req.body?.readingBytes ?? 2),
        tagBytes: req.body?.tagBytes === 8 ? 8 : req.body?.tagBytes === 16 ? 16 : 4,
        linkOverheadBytes: Number(req.body?.linkOverheadBytes ?? 14),
        lossRate: Number(req.body?.lossRate ?? 0.25),
        intervalSec: Number(req.body?.intervalSec ?? 60),
      })
    );
  });

  app.post("/api/v3/limiter", (req, res) => {
    res.json(
      simulateFailureLimiting({
        spoofedForgeries: Number(req.body?.spoofedForgeries ?? 60),
        genuineFrames: Number(req.body?.genuineFrames ?? 30),
        threshold: Number(req.body?.threshold ?? 15),
      })
    );
  });

  app.post("/api/v3/dos", (req, res) => {
    res.json(
      simulateDenialOfSleep({
        txIntervalSec: Number(req.body?.txIntervalSec ?? 60),
        rxWindowMs: Number(req.body?.rxWindowMs ?? 30),
        attackProbesPerMin: Number(req.body?.attackProbesPerMin ?? 120),
      })
    );
  });

  app.post("/api/v3/puf", (req, res) => {
    res.json(
      simulateSramPuf({
        rawCells: Number(req.body?.rawCells ?? 384),
        noisePct: Number(req.body?.noisePct ?? 6),
        coldBoot: req.body?.coldBoot !== undefined ? Boolean(req.body.coldBoot) : true,
        seed: Number(req.body?.seed ?? 1337),
      })
    );
  });

  app.post("/api/v3/key-rotate", (req, res) => {
    const confirmUplink = req.body?.confirmUplink !== undefined ? Boolean(req.body.confirmUplink) : true;
    res.json(simulateKeyRotation(confirmUplink));
  });

  app.post("/api/v3/ota", (req, res) => {
    res.json(
      simulateSignedOta({
        currentVersion: Number(req.body?.currentVersion ?? 3),
        targetVersion: Number(req.body?.targetVersion ?? 4),
        totalChunks: Number(req.body?.totalChunks ?? 12),
        lossPct: Number(req.body?.lossPct ?? 30),
        tamperChunkIndex:
          req.body?.tamperChunkIndex === null || req.body?.tamperChunkIndex === undefined
            ? null
            : Number(req.body.tamperChunkIndex),
        forceSelfTestFail: Boolean(req.body?.forceSelfTestFail ?? false),
        seed: Number(req.body?.seed ?? 2026),
      })
    );
  });

  app.post("/api/v3/energy", (req, res) => {
    const tier = req.body?.tier === "B" ? "B" : req.body?.tier === "C" ? "C" : "A";
    const tagBytes: V3TagBytes = req.body?.tagBytes === 8 ? 8 : req.body?.tagBytes === 16 ? 16 : 4;
    res.json(
      computeEnergyBudget({
        tier,
        reportIntervalMin: Number(req.body?.reportIntervalMin ?? 5),
        batchSize: Number(req.body?.batchSize ?? 8),
        payloadBytes: Number(req.body?.payloadBytes ?? 2),
        tagBytes,
        rxWindowMs: Number(req.body?.rxWindowMs ?? 30),
        retryRatePct: Number(req.body?.retryRatePct ?? 25),
        batteryMah: Number(req.body?.batteryMah ?? 2400),
      })
    );
  });

  app.post("/api/v3/tests/:suite", (req, res) => {
    const suite = String(req.params.suite ?? "all");
    res.json(runV3TestSuite(suite));
  });

  // ------------------------------------------------------------------ Vite Dev / Prod Static Frontend
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      configFile: path.resolve(process.cwd(), "ui/vite.config.ts"),
      server: { middlewareMode: true, hmr: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "ui/dist");
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, "index.html"));
    });
  }

  // ------------------------------------------------------------------ HTTP + WebSocket Server
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    if (pathname === "/live") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
    } else {
      socket.destroy();
    }
  });

  wss.on("connection", (ws) => {
    const hello = {
      type: "hello",
      state: { ...hub.city.state(), speed: hub.speed, paused: hub.paused },
    };
    ws.send(JSON.stringify(hello));
    hub.watchers.add(ws);
    ws.on("close", () => hub.watchers.delete(ws));
    ws.on("error", () => hub.watchers.delete(ws));
  });

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`[SilentShield] Server listening on http://0.0.0.0:${PORT}`);
    // Prepare the demo city, recorded Proof stories, and Phase 6b benchmarks without blocking port 3000 startup
    setTimeout(async () => {
      try {
        const bundle = await buildDemoAsync((m) => console.log(m));
        hub.city = bundle.city;
        hub.recorded = bundle.recorded;
        hub.preparedReady = true;
        hub.broadcast({
          type: "hello",
          state: { ...hub.city.state(), speed: hub.speed, paused: hub.paused },
        });
        hub.startTicker();
        await hub.bench.ensurePhase6bSummary();
        console.log("[SilentShield] Demo city, recorded stories, and benchmarks ready.");
      } catch (err) {
        console.error("[SilentShield] Background prep error:", err);
        hub.startTicker();
      }
    }, 150);
  });

  return server;
}

startServer().catch((err) => {
  console.error("[SilentShield] Fatal startup error:", err);
  process.exit(1);
});
