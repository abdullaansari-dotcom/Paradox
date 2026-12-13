// V3 IoT Telemetry Lab: Creative motion-graphic & 3D interactive walkthrough + live implementation tests
// for every concept in "Low-Power IoT Secure Telemetry: Build Plan (Version 3)".
// Styled natively in SilentShield's blueprint modal system (.modal-veil + .panel + .tabs).

import { AnimatePresence, motion } from "framer-motion";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { useStore } from "../../store";

const V3Scene3D = lazy(() => import("./V3Scene3D").then((m) => ({ default: m.V3Scene3D })));

type Chapter = "evolution" | "ascon" | "counter" | "frame" | "radio" | "ota" | "tests";

const CHAPTERS: { id: Chapter; num: string; label: string; sec: string }[] = [
  { id: "evolution", num: "01", label: "Evolution & Tiers", sec: "Sec 1–4" },
  { id: "ascon", num: "02", label: "Ascon-AEAD128", sec: "Sec 5" },
  { id: "counter", num: "03", label: "Counter & Flash", sec: "Sec 7" },
  { id: "frame", num: "04", label: "Frame & Batching", sec: "Sec 8–9.1" },
  { id: "radio", num: "05", label: "Radio, Limiter & PUF", sec: "Sec 6, 9, 13" },
  { id: "ota", num: "06", label: "Secure Boot & OTA", sec: "Sec 10–12" },
  { id: "tests", num: "07", label: "Energy, Tests & Plan", sec: "Sec 14–20" },
];

const DESIGN_CHANGES = [
  { idea: "Custom 4-bit nibble permutation (160-bit)", decision: "Dropped", tone: "bad", reason: "No public cryptanalysis. A new permutation needs years of review before anyone should trust it." },
  { idea: "Column-parallel datapath, sleep precompute, preamble pipelining", decision: "Dropped from core", tone: "bad", reason: "They cut CPU cycles, but radio time draws 10–50× more current. Pipelining also risks TX underrun." },
  { idea: "Epoch key ratchet", decision: "Dropped", tone: "bad", reason: "Invertible, incompatible with a PUF root, and a forged frame could desync the receiver." },
  { idea: "Two-pass SIV for telemetry", decision: "Dropped", tone: "bad", reason: "The replay filter drops reused counters anyway. Optional for rare commands only." },
  { idea: "Delta coding chain", decision: "Dropped", tone: "bad", reason: "One lost delta corrupts later readings, and on 1–2 B payloads the saving is only ~1 byte." },
  { idea: "8-bit on-air counter", decision: "Changed → 16 bits", tone: "warn", reason: "8 bits becomes ambiguous after ~127 missed frames; 16 bits handles long rain/outage gaps." },
  { idea: "Per-ID leaky bucket before crypto", decision: "Changed → Per-Link", tone: "warn", reason: "A spoofed ID could lock out the real device. Limit verified tag failures per radio link instead." },
  { idea: "SRAM PUF key root", decision: "Optional profile", tone: "info", reason: "Needs ECC, helper data, dark-bit screening & KCV. A per-device key in protected flash is simpler." },
  { idea: "Batching, sync frames, signed OTA, failure telemetry", decision: "Added", tone: "ok", reason: "These are where real energy savings (68%+) and operational security gains live." },
];

const THREATS = [
  { threat: "Eavesdropping", scope: "Yes", tone: "ok", defense: "Ascon-AEAD128 encryption with per-device keys" },
  { threat: "Forgery and injection", scope: "Yes", tone: "ok", defense: "Authentication tag + per-link failure limiting at the gateway" },
  { threat: "Replay", scope: "Yes", tone: "ok", defense: "32-bit counter bound into AD + 32-bit sliding-window bitmask" },
  { threat: "Fleet compromise from 1 captured node", scope: "Yes", tone: "ok", defense: "K_dev = HKDF-SHA256(K_master, device_id); K_master stays offline / in HSM" },
  { threat: "Denial of sleep", scope: "Yes", tone: "ok", defense: "Short receive window opened ONLY immediately after node's own TX" },
  { threat: "Traffic analysis by frame length", scope: "Partly", tone: "warn", defense: "Pad payloads into 2–3 length classes (8, 16, 32 B)" },
  { threat: "Physical key extraction", scope: "Optional", tone: "info", defense: "Flash read-out protection, tamper zeroization, optional vetted masked S-box" },
  { threat: "Forward secrecy", scope: "Out of scope", tone: "bad", defense: "Impossible with static/PUF root. Rotate keys via authenticated downlink command." },
];

const TIERS = {
  A: {
    name: "Tier A: 32-bit MCU or Radio SoC (Recommended Default)",
    hw: "Cortex-M0+/M4 class · 16–64 KB flash · 4–16 KB RAM",
    crypto: "Ascon-AEAD128 in software, or hardware AES-CCM if the radio already has it.",
    note: "Best engineering balance: short AEAD completes in <1 ms; focus effort on batching & RX discipline.",
  },
  B: {
    name: "Tier B: 8-bit MCU",
    hw: "AVR / 8051 class · 8–32 KB flash · 1–2 KB RAM",
    crypto: "Ascon-AEAD128, constant-time bitsliced, 40-byte state kept strictly on stack.",
    note: "Zero dynamic allocation; tiny fixed buffer for AD and 128-bit implicit nonce assembly.",
  },
  C: {
    name: "Tier C: Custom ASIC (Section 14 Extension)",
    hw: "Gate-count constrained silicon · Open PDK synthesis required",
    crypto: "Serialized Ascon core; column-parallel datapath belongs only here.",
    note: "Reality check: 128 state + 128 key flops alone ≈ 1,300 GE unmasked — earlier 1,350 GE 3-share masking claims did not add up.",
  },
} as const;

const FW_MODULES = [
  { mod: "crypto", resp: "Ascon-AEAD128, HKDF, constant-time bitsliced helpers", notes: "40 B state on stack · KAT verified" },
  { mod: "keystore", resp: "Read K_dev, authenticated rotation, tamper zeroize", notes: "Flash read-out protection enabled" },
  { mod: "counter", resp: "32-bit counter, 1,024-msg block reserve, boot jump", notes: "Atomic dual-page alternating flash" },
  { mod: "frame", resp: "Encode/decode, 8/16/32 B padding, sync-every-16", notes: "Pure functions · easy to unit test" },
  { mod: "sched", resp: "Wake, sample, batch, ALOHA jitter, sleep", notes: "Owns the µJ/reading energy budget" },
  { mod: "radio", resp: "TX + short post-TX RX window only", notes: "Denial-of-sleep hardware defense" },
  { mod: "ota", resp: "Chunked, Ed25519 signed, resumable updates", notes: "Dual slots + anti-rollback + fallback" },
  { mod: "diag", resp: "Failure counters, reset reason, battery voltage", notes: " piggybacked in periodic sync frames" },
];

const SCHEDULE = [
  { phase: "0. Decisions", weeks: 1, deliverables: "Tier, radio, traffic profile, threat model sign-off", exit: "Written decisions" },
  { phase: "1. Crypto baseline", weeks: 2, deliverables: "Ascon port, KAT pass, size & cycle measurement", exit: "All vectors pass" },
  { phase: "2. Frame & counter lib", weeks: 3, deliverables: "Codec, counter reconstruction, sync frames, persistence", exit: "Unit & sim tests pass" },
  { phase: "3. Gateway verifier", weeks: 3, deliverables: "Window logic, per-link failure limiting, metrics", exit: "Handles target rate" },
  { phase: "4. Node integration", weeks: 3, deliverables: "Scheduler, radio, batching, post-TX RX window", exit: "µJ/msg measured" },
  { phase: "5. OTA & secure boot", weeks: 4, deliverables: "Signed images, chunk resume, rollback protection", exit: "Fault-injection pass" },
  { phase: "6. Hardening (opt.)", weeks: 3, deliverables: "ROP, debug lock, tamper wipe, vetted masking", exit: "Checklist signed" },
  { phase: "7. Field pilot", weeks: 4, deliverables: "Small fleet, telemetry, loss & battery tuning", exit: "Targets met" },
  { phase: "8. Review & release", weeks: 2, deliverables: "Independent third-party security review & fixes", exit: "0 critical findings" },
];

const RISKS = [
  { risk: "Tag truncation judged unacceptable", like: "Medium", mit: "Use 8-byte tags, or enforce per-link failure monitoring" },
  { risk: "Flash wear or power loss corrupts counter", like: "Low", mit: "Two-page alternating storage + power-loss fault injection" },
  { risk: "Batching causes unacceptable latency", like: "Medium", mit: "Tune batch size + priority-send on threshold events" },
  { risk: "Transmit-only nodes lose sync", like: "Medium", mit: "Frequent sync frames (every 16th + first post-boot)" },
  { risk: "OTA fails on poor links", like: "Medium", mit: "Chunked, indexed, resumable, scheduled on good signal/battery" },
  { risk: "HW AES-CCM & Ascon diverge", like: "Low", mit: "Pick one profile per product and test end-to-end" },
  { risk: "Physical attack more serious than assumed", like: "Unknown", mit: "Revisit Section 13 hardening profile early" },
];

const DELIVERABLES = [
  "Signed-off threat model and tier decision",
  "Ascon implementation with passing known-answer tests",
  "Frame codec and counter library with test vectors",
  "Gateway verifier with metrics and alerting",
  "Node firmware with measured energy per message",
  "Key provisioning procedure and master-key handling policy",
  "Secure boot and signed OTA",
  "Simulation and fuzzing reports",
  "Field pilot report",
  "Independent security review",
];

async function postJson<T = any>(url: string, body: unknown = {}): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.detail || `${url} failed (${res.status})`);
  return data as T;
}

export function V3Lab() {
  const open = useStore((s) => s.v3Open);
  const setV3 = useStore((s) => s.setV3);
  const [chapter, setChapter] = useState<Chapter>("evolution");
  const [tier, setTier] = useState<"A" | "B" | "C">("A");
  const [threatFilter, setThreatFilter] = useState<string>("ALL");

  // 02 Ascon interactive state
  const [plaintext, setPlaintext] = useState("T=24.6C;V=3.58V");
  const [direction, setDirection] = useState<0 | 1>(0);
  const [asconCtr, setAsconCtr] = useState(42);
  const [asconTagBytes, setAsconTagBytes] = useState<4 | 8 | 16>(4);
  const [tamperByte, setTamperByte] = useState(false);
  const [wrongDirection, setWrongDirection] = useState(false);
  const [wrongDevice, setWrongDevice] = useState(false);
  const [asconRes, setAsconRes] = useState<any>(null);
  const [traceIdx, setTraceIdx] = useState(0);

  // 03 Counter & Window interactive state
  const [msgsToSend, setMsgsToSend] = useState(1030);
  const [uncleanReboots, setUncleanReboots] = useState(1);
  const [injectPowerLoss, setInjectPowerLoss] = useState(true);
  const [nMaxProbe, setNMaxProbe] = useState(65530);
  const [low16Probe, setLow16Probe] = useState(5);
  const [counterRes, setCounterRes] = useState<any>(null);

  // 04 Frame & Batching + Lossy Protocol Sim
  const [frameCtr, setFrameCtr] = useState(16);
  const [padClass, setPadClass] = useState<0 | 8 | 16 | 32>(8);
  const [frameTagBytes, setFrameTagBytes] = useState<4 | 8 | 16>(4);
  const [batchSize, setBatchSize] = useState(8);
  const [lossPct, setLossPct] = useState(35);
  const [frameRes, setFrameRes] = useState<any>(null);
  const [batchRes, setBatchRes] = useState<any>(null);
  const [protoRes, setProtoRes] = useState<any>(null);

  // 05 Radio, Limiter & PUF
  const [spoofedCount, setSpoofedCount] = useState(60);
  const [rxWindowMs, setRxWindowMs] = useState(30);
  const [attackProbes, setAttackProbes] = useState(120);
  const [pufNoise, setPufNoise] = useState(6);
  const [pufColdBoot, setPufColdBoot] = useState(true);
  const [keyConfirm, setKeyConfirm] = useState(true);
  const [limiterRes, setLimiterRes] = useState<any>(null);
  const [dosRes, setDosRes] = useState<any>(null);
  const [pufRes, setPufRes] = useState<any>(null);
  const [rotRes, setRotRes] = useState<any>(null);

  // 06 OTA
  const [otaTargetVer, setOtaTargetVer] = useState(4);
  const [otaLoss, setOtaLoss] = useState(30);
  const [otaTamper, setOtaTamper] = useState(false);
  const [otaFailSelfTest, setOtaFailSelfTest] = useState(false);
  const [otaRes, setOtaRes] = useState<any>(null);

  // 07 Energy & Full Section 16 Test Runner
  const [reportIntervalMin, setReportIntervalMin] = useState(5);
  const [energyBatch, setEnergyBatch] = useState(8);
  const [energyRes, setEnergyRes] = useState<any>(null);
  const [testSuiteRes, setTestSuiteRes] = useState<any>(null);
  const [runningTests, setRunningTests] = useState(false);
  const [checkedDeliv, setCheckedDeliv] = useState<Record<number, boolean>>({ 0: true, 1: true, 2: true, 3: true });

  const runAscon = useCallback(async () => {
    const r = await postJson("/api/v3/ascon", {
      plaintext,
      direction,
      counter: asconCtr,
      deviceId: 10042,
      tagBytes: asconTagBytes,
      tamperByte,
      wrongDirection,
      wrongDevice,
    });
    setAsconRes(r);
    setTraceIdx(Math.max(0, (r.trace?.length ?? 1) - 1));
  }, [plaintext, direction, asconCtr, asconTagBytes, tamperByte, wrongDirection, wrongDevice]);

  const runCounter = useCallback(async () => {
    const r = await postJson("/api/v3/counter/sim", {
      messagesToSend: msgsToSend,
      uncleanReboots,
      injectPowerLoss,
      nMaxProbe,
      low16Probe,
    });
    setCounterRes(r);
  }, [msgsToSend, uncleanReboots, injectPowerLoss, nMaxProbe, low16Probe]);

  const runFrameAndBatch = useCallback(async () => {
    const [f, b] = await Promise.all([
      postJson("/api/v3/frame", {
        counter: frameCtr,
        deviceId: 10042,
        payloadHex: "09c40e10",
        tagBytes: frameTagBytes,
        padClass,
        sync: frameCtr % 16 === 0,
      }),
      postJson("/api/v3/batching", {
        batchSize,
        readingBytes: 2,
        tagBytes: frameTagBytes,
        linkOverheadBytes: 14,
        lossRate: lossPct / 100,
      }),
    ]);
    setFrameRes(f);
    setBatchRes(b);
  }, [frameCtr, frameTagBytes, padClass, batchSize, lossPct]);

  const runProtocolSim = useCallback(async () => {
    const p = await postJson("/api/v3/protocol/sim", {
      frames: 120,
      lossPct,
      reorderPct: 18,
      dupPct: 22,
      reboots: 3,
      gatewayRestarts: 1,
    });
    setProtoRes(p);
  }, [lossPct]);

  const runRadioAndPuf = useCallback(async () => {
    const [lim, dos, puf, rot] = await Promise.all([
      postJson("/api/v3/limiter", { spoofedForgeries: spoofedCount, genuineFrames: 30, threshold: 15 }),
      postJson("/api/v3/dos", { txIntervalSec: 60, rxWindowMs, attackProbesPerMin: attackProbes }),
      postJson("/api/v3/puf", { rawCells: 384, noisePct: pufNoise, coldBoot: pufColdBoot }),
      postJson("/api/v3/key-rotate", { confirmUplink: keyConfirm }),
    ]);
    setLimiterRes(lim);
    setDosRes(dos);
    setPufRes(puf);
    setRotRes(rot);
  }, [spoofedCount, rxWindowMs, attackProbes, pufNoise, pufColdBoot, keyConfirm]);

  const runOta = useCallback(async () => {
    const r = await postJson("/api/v3/ota", {
      currentVersion: 3,
      targetVersion: otaTargetVer,
      totalChunks: 12,
      lossPct: otaLoss,
      tamperChunkIndex: otaTamper ? 5 : null,
      forceSelfTestFail: otaFailSelfTest,
    });
    setOtaRes(r);
  }, [otaTargetVer, otaLoss, otaTamper, otaFailSelfTest]);

  const runEnergy = useCallback(async () => {
    const r = await postJson("/api/v3/energy", {
      tier,
      reportIntervalMin,
      batchSize: energyBatch,
      payloadBytes: 2,
      tagBytes: 4,
      rxWindowMs,
      retryRatePct: lossPct,
      batteryMah: 2400,
    });
    setEnergyRes(r);
  }, [tier, reportIntervalMin, energyBatch, rxWindowMs, lossPct]);

  const runTests = useCallback(async (suite: string = "all") => {
    setRunningTests(true);
    try {
      const r = await postJson(`/api/v3/tests/${suite}`);
      setTestSuiteRes(r);
      if (r.failed === 0 && suite === "all") {
        setCheckedDeliv((prev) => ({ ...prev, 1: true, 2: true, 3: true, 5: true, 6: true, 7: true }));
      }
    } finally {
      setRunningTests(false);
    }
  }, []);

  // Auto-run relevant real engine when switching chapters or toggling fault/mode controls
  useEffect(() => {
    if (!open || chapter !== "ascon") return;
    void runAscon();
  }, [open, chapter, direction, asconTagBytes, tamperByte, wrongDirection, wrongDevice]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || chapter !== "counter") return;
    void runCounter();
  }, [open, chapter, injectPowerLoss]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || chapter !== "frame") return;
    void runFrameAndBatch();
    void runProtocolSim();
  }, [open, chapter, padClass, frameCtr]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || chapter !== "radio") return;
    void runRadioAndPuf();
  }, [open, chapter, pufColdBoot, keyConfirm]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || chapter !== "ota") return;
    void runOta();
  }, [open, chapter, otaTargetVer, otaTamper, otaFailSelfTest]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open || chapter !== "tests") return;
    void runEnergy();
    if (!testSuiteRes) void runTests("all");
  }, [open, chapter, tier]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeTrace = asconRes?.trace?.[traceIdx] ?? asconRes?.trace?.[asconRes.trace.length - 1];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="modal-veil"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setV3(false)}
        >
          <motion.article
            className="panel v3-lab"
            initial={{ y: 36, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            exit={{ y: 20, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            <header className="v3-head">
              <div>
                <div className="label">Low-Power IoT Secure Telemetry · Build Plan (Version 3) · Interactive 3D &amp; Live Implementation Tests</div>
                <h2 className="display">V3 Telemetry Lab</h2>
              </div>
              <button className="btn insp-close" onClick={() => setV3(false)}>✕ Close</button>
            </header>

            <nav className="tabs v3-tabs" aria-label="V3 Build Plan sections">
              {CHAPTERS.map((c) => (
                <button
                  key={c.id}
                  className={`btn ${chapter === c.id ? "on" : ""}`}
                  onClick={() => setChapter(c.id)}
                >
                  <span className="mono dim">{c.num}</span> {c.label}
                  <span className="v3-sec-tag mono">{c.sec}</span>
                </button>
              ))}
            </nav>

            <div className="v3-body scroll">
                {/* ====================================================== 01 EVOLUTION & TIERS */}
                {chapter === "evolution" && (
                  <motion.section key="evolution" className="v3-section" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.16 }}>
                    <div className="v3-hero-callout">
                      <div>
                        <div className="label">Core Shift in Version 3</div>
                        <h3 className="display">Standardized Ascon-AEAD128 + Protocol, Frame &amp; Operations Engineering</h3>
                        <p className="v3-copy">
                          Radio draws <b>10 to 50× more current</b> than the CPU, real low-cost nodes use 8-bit or 32-bit MCUs (not 4-bit datapaths), and a standardized NIST SP 800-232 primitive eliminates the biggest unquantified risk.
                        </p>
                      </div>
                      <div className="v3-kpi-strip">
                        <div className="v3-kpi"><span className="display packet">7 B</span><span className="mono small">Frame overhead (4B tag)</span></div>
                        <div className="v3-kpi"><span className="display ok">68%</span><span className="mono small">Batch savings (8×2B)</span></div>
                        <div className="v3-kpi"><span className="display warn">~513/yr</span><span className="mono small">Flash writes @ 1/min</span></div>
                      </div>
                    </div>

                    <div className="v3-subhead display">What Changed from Earlier Designs (Section 2)</div>
                    <div className="v3-diff-grid">
                      {DESIGN_CHANGES.map((item, idx) => (
                        <motion.div
                          key={item.idea}
                          className={`v3-card tone-${item.tone}`}
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: idx * 0.03 }}
                        >
                          <div className="v3-card-top">
                            <b>{item.idea}</b>
                            <span className={`chip-s ${item.tone}`}>{item.decision}</span>
                          </div>
                          <p className="small dim">{item.reason}</p>
                        </motion.div>
                      ))}
                    </div>

                    <div className="v3-two-col">
                      <div className="v3-box">
                        <div className="v3-subhead display">Target Tier Selector (Section 3 &amp; 14)</div>
                        <div className="row" style={{ marginBottom: 10 }}>
                          {(["A", "B", "C"] as const).map((t) => (
                            <button key={t} className={`btn ${tier === t ? "primary" : ""}`} onClick={() => setTier(t)}>
                              Tier {t}{t === "A" ? " (Default)" : ""}
                            </button>
                          ))}
                        </div>
                        <motion.div key={tier} className="v3-tier-detail" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                          <div className="display" style={{ fontSize: 18, marginBottom: 6 }}>{TIERS[tier].name}</div>
                          <div className="mono small packet" style={{ marginBottom: 4 }}>{TIERS[tier].hw}</div>
                          <div className="small" style={{ marginBottom: 6 }}><b>Crypto:</b> {TIERS[tier].crypto}</div>
                          <div className="small dim">{TIERS[tier].note}</div>
                        </motion.div>
                        <div className="hair" />
                        <div className="label" style={{ marginBottom: 6 }}>Working Assumptions</div>
                        <ul className="v3-bullets small">
                          <li>1 uplink / min to 1 / hr per node · 1–32 B payloads</li>
                          <li>20–50% frame loss · transmit-only nodes supported</li>
                          <li>Mains-powered gateway · attackers capture, replay, inject &amp; spoof IDs</li>
                        </ul>
                      </div>

                      <div className="v3-box">
                        <div className="v3-subhead display">Threat Model Scope (Section 4)</div>
                        <div className="row" style={{ marginBottom: 8 }}>
                          {["ALL", "Yes", "Partly", "Optional", "Out of scope"].map((f) => (
                            <button key={f} className={`btn tiny ${threatFilter === f ? "primary" : ""}`} onClick={() => setThreatFilter(f)}>
                              {f}
                            </button>
                          ))}
                        </div>
                        <div className="v3-threat-list">
                          {THREATS.filter((t) => threatFilter === "ALL" || t.scope === threatFilter).map((t) => (
                            <div key={t.threat} className="v3-threat-row">
                              <div>
                                <b>{t.threat}</b>
                                <div className="small dim">{t.defense}</div>
                              </div>
                              <span className={`chip-s ${t.tone}`}>{t.scope}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </motion.section>
                )}

                {/* ====================================================== 02 ASCON-AEAD128 */}
                {chapter === "ascon" && (
                  <motion.section key="ascon" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <div className="v3-split-3d">
                      <Suspense fallback={<div className="v3-canvas-wrap mono small">Loading 3D Sponge Core…</div>}>
                        <V3Scene3D
                          mode="ascon"
                          asconWeights={activeTrace?.weights ?? [32, 31, 33, 30, 34]}
                          asconPhase={activeTrace?.phase ?? "final"}
                          asconOk={asconRes?.decryptOk ?? true}
                          asconTagBytes={asconTagBytes}
                        />
                      </Suspense>

                      <div className="v3-box">
                        <div className="v3-subhead display">Live Ascon-AEAD128 Workbench (NIST SP 800-232)</div>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">Plaintext Payload</span>
                            <input className="v3-input mono" value={plaintext} onChange={(e) => setPlaintext(e.target.value)} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">32-bit Counter</span>
                            <input className="v3-input mono" type="number" min={0} value={asconCtr} onChange={(e) => setAsconCtr(Number(e.target.value) || 0)} />
                          </label>
                          <div className="v3-field">
                            <span className="mono small">Direction Bit (Sec 5.2)</span>
                            <div className="row">
                              <button className={`btn tiny ${direction === 0 ? "primary" : ""}`} onClick={() => setDirection(0)}>0 · Uplink</button>
                              <button className={`btn tiny ${direction === 1 ? "primary" : ""}`} onClick={() => setDirection(1)}>1 · Downlink</button>
                            </div>
                          </div>
                          <div className="v3-field">
                            <span className="mono small">Application Tag Length (Sec 5.3)</span>
                            <div className="row">
                              {([4, 8, 16] as const).map((tb) => (
                                <button key={tb} className={`btn tiny ${asconTagBytes === tb ? "primary" : ""}`} onClick={() => setAsconTagBytes(tb)}>
                                  {tb} B ({tb === 4 ? "monitored" : tb === 8 ? "unmonitored" : "cmd/OTA"})
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="v3-fault-row">
                          <span className="mono small warn">Fault Injection:</span>
                          <label className="v3-check"><input type="checkbox" checked={tamperByte} onChange={(e) => setTamperByte(e.target.checked)} /> Flip 1 ciphertext bit</label>
                          <label className="v3-check"><input type="checkbox" checked={wrongDirection} onChange={(e) => setWrongDirection(e.target.checked)} /> Wrong direction bit</label>
                          <label className="v3-check"><input type="checkbox" checked={wrongDevice} onChange={(e) => setWrongDevice(e.target.checked)} /> Spoof link Device ID</label>
                        </div>

                        <div className="row" style={{ marginTop: 10 }}>
                          <button className="btn primary" onClick={() => void runAscon()}>Run Real Ascon-AEAD128 Encrypt &amp; Verify</button>
                        </div>

                        {asconRes && (
                          <div className="v3-result-box">
                            <div className="v3-verdict-row">
                              <span className={`chip-s ${asconRes.decryptOk ? "ok" : "bad"}`}>
                                {asconRes.decryptOk ? "VERIFIED · TAG MATCHED" : "REJECTED · TAG MISMATCH"}
                              </span>
                              <span className="mono small dim">
                                Enc {asconRes.encryptUs} µs · Dec {asconRes.decryptUs} µs · Forgery bound {asconRes.forgeryChance}
                              </span>
                            </div>

                            <div className="v3-nonce-strip">
                              <div className="v3-nseg gold"><span>1b Dir</span><b className="mono">{asconRes.nonceParts.directionBit}</b></div>
                              <div className="v3-nseg dim"><span>31b Zero</span><b className="mono">0x00000000</b></div>
                              <div className="v3-nseg cyan"><span>32b Counter</span><b className="mono">{asconRes.nonceParts.counter32}</b></div>
                              <div className="v3-nseg sage"><span>64b Device ID</span><b className="mono">{asconRes.nonceParts.deviceId64}</b></div>
                            </div>

                            <div className="mono small v3-kv"><span>Ciphertext:</span><span>{asconRes.ciphertextHex}</span></div>
                            <div className="mono small v3-kv"><span>Sent Tag ({asconRes.tagBytes}B):</span><span className="packet">{asconRes.tagHex}</span></div>
                            <div className="mono small v3-kv"><span>Gateway Expected:</span><span className={asconRes.decryptOk ? "ok" : "bad"}>{asconRes.expectedTagHex}</span></div>
                            <div className="mono small v3-kv"><span>Decoded Output:</span><span>{asconRes.decryptedText ?? "— (dropped, plaintext suppressed)"}</span></div>
                          </div>
                        )}
                      </div>
                    </div>

                    {asconRes?.trace && (
                      <div className="v3-box">
                        <div className="v3-card-top">
                          <span className="display" style={{ fontSize: 16 }}>320-Bit Sponge State Round Scrubber (Bitsliced S-Box — Zero Secret Table Lookups)</span>
                          <span className="mono small packet">
                            Step {traceIdx + 1} / {asconRes.trace.length} · {activeTrace?.phase?.toUpperCase()} r{activeTrace?.round} · Δ {activeTrace?.diffBits} bits
                          </span>
                        </div>
                        <input
                          type="range"
                          className="v3-slider"
                          min={0}
                          max={asconRes.trace.length - 1}
                          value={traceIdx}
                          onChange={(e) => setTraceIdx(Number(e.target.value))}
                        />
                        <div className="v3-lanes-grid mono small">
                          {(activeTrace?.lanes ?? []).map((hex: string, i: number) => (
                            <div key={i} className="v3-lane-row">
                              <span className={i < 2 ? "packet" : "warn"}>x{i} {i < 2 ? "(rate)" : "(cap) "}</span>
                              <span className="v3-hex">0x{hex}</span>
                              <span className="v3-wbar"><i style={{ width: `${((activeTrace.weights[i] ?? 32) / 64) * 100}%` }} /></span>
                              <span className="dim">{activeTrace.weights[i]}/64</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </motion.section>
                )}

                {/* ====================================================== 03 COUNTER & FLASH */}
                {chapter === "counter" && (
                  <motion.section key="counter" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <div className="v3-split-3d">
                      <Suspense fallback={<div className="v3-canvas-wrap mono small">Loading 3D Flash &amp; Window…</div>}>
                        <V3Scene3D
                          mode="counter"
                          activePage={counterRes?.pageA?.valid && (!counterRes?.pageB?.valid || counterRes.pageA.seq >= counterRes.pageB.seq) ? "A" : "B"}
                          pageACorrupt={Boolean(counterRes?.pageA?.corrupted)}
                          pageBCorrupt={Boolean(counterRes?.pageB?.corrupted)}
                          reservedBlock={counterRes?.reservedBlock ?? 1}
                          windowMaskHex="00001fff"
                        />
                      </Suspense>

                      <div className="v3-box">
                        <div className="v3-subhead display">Amortized Persistence &amp; Fault-Injection Test (Section 7)</div>
                        <p className="small dim" style={{ marginBottom: 10 }}>
                          Node persists only the high 22 bits (once per 1,024 messages = ~513 flash writes/yr @ 1/min) across two alternating flash pages. On unclean boot it jumps to <code>(B+1)×1024</code> and sends a sync frame.
                        </p>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">Messages Sent: <b>{msgsToSend}</b></span>
                            <input type="range" className="v3-slider" min={100} max={3200} step={50} value={msgsToSend} onChange={(e) => setMsgsToSend(Number(e.target.value))} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Unclean Reboots: <b>{uncleanReboots}</b></span>
                            <input type="range" className="v3-slider" min={0} max={4} step={1} value={uncleanReboots} onChange={(e) => setUncleanReboots(Number(e.target.value))} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Gateway N_max Probe</span>
                            <input className="v3-input mono" type="number" value={nMaxProbe} onChange={(e) => setNMaxProbe(Number(e.target.value) || 0)} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">On-Air 16-bit Low Probe</span>
                            <input className="v3-input mono" type="number" min={0} max={65535} value={low16Probe} onChange={(e) => setLow16Probe(Number(e.target.value) || 0)} />
                          </label>
                        </div>
                        <div className="v3-fault-row">
                          <label className="v3-check">
                            <input type="checkbox" checked={injectPowerLoss} onChange={(e) => setInjectPowerLoss(e.target.checked)} />
                            Inject sudden power loss mid-flash-write (torn page fault!)
                          </label>
                        </div>
                        <div className="row" style={{ marginTop: 10 }}>
                          <button className="btn primary" onClick={() => void runCounter()}>Run Counter &amp; Fault-Injection Test</button>
                        </div>

                        {counterRes && (
                          <div className="v3-result-box">
                            <div className="v3-verdict-row">
                              <span className={`chip-s ${counterRes.nonceReuseDetected ? "bad" : "ok"}`}>
                                {counterRes.nonceReuseDetected ? "NONCE REUSE!" : "0 NONCE REUSE · SAFE RECOVERY"}
                              </span>
                              <span className="mono small">Flash writes: <b>{counterRes.flashWrites}</b> · Counter: <b>{counterRes.counter}</b></span>
                            </div>
                            <div className="v3-two-col" style={{ marginTop: 8 }}>
                              <div className="v3-mini-card mono small">
                                <div><b>Page A:</b> seq {counterRes.pageA.seq} · B={counterRes.pageA.blockHigh22}</div>
                                <div className={counterRes.pageA.corrupted ? "bad" : "ok"}>{counterRes.pageA.corrupted ? "CORRUPTED (torn write)" : counterRes.pageA.valid ? "VALID" : "EMPTY"}</div>
                              </div>
                              <div className="v3-mini-card mono small">
                                <div><b>Page B:</b> seq {counterRes.pageB.seq} · B={counterRes.pageB.blockHigh22}</div>
                                <div className={counterRes.pageB.corrupted ? "bad" : "ok"}>{counterRes.pageB.corrupted ? "CORRUPTED (torn write)" : counterRes.pageB.valid ? "VALID" : "EMPTY"}</div>
                              </div>
                            </div>
                            <div className="hair" />
                            <div className="mono small">
                              <b>Single-Candidate Reconstruction (Sec 7.3):</b> N_max={counterRes.reconstructionDemo.nMax} + low16={counterRes.reconstructionDemo.low16} → <span className="ok">Candidate {counterRes.reconstructionDemo.candidate}</span> ({counterRes.reconstructionDemo.mode}, {counterRes.reconstructionDemo.trialDecodings} trial decode).
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    {counterRes?.history && (
                      <div className="v3-box">
                        <div className="label" style={{ marginBottom: 6 }}>Flash Page &amp; Boot Jump Event Trace</div>
                        <div className="v3-log-list mono small">
                          {counterRes.history.map((h: any, idx: number) => (
                            <div key={idx} className="v3-log-item">
                              <span className={h.action.includes("POWER_LOSS") ? "warn" : "packet"}>{h.action}</span>
                              <span>ctr={h.counter} · B={h.block} · Page {h.activePage}</span>
                              <span className="dim">{h.note}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </motion.section>
                )}

                {/* ====================================================== 04 FRAME & BATCHING */}
                {chapter === "frame" && (
                  <motion.section key="frame" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <div className="v3-split-3d">
                      <Suspense fallback={<div className="v3-canvas-wrap mono small">Loading 3D Wire Frame…</div>}>
                        <V3Scene3D
                          mode="frame"
                          batchSize={batchSize}
                          tagBytes={frameTagBytes}
                          syncFrame={Boolean(frameRes?.sync)}
                        />
                      </Suspense>

                      <div className="v3-box">
                        <div className="v3-subhead display">Frame Codec, Padding &amp; Batching (Sec 8 &amp; 9.1)</div>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">Batch Size: <b>{batchSize} readings</b> (2 B each)</span>
                            <input type="range" className="v3-slider" min={1} max={12} value={batchSize} onChange={(e) => setBatchSize(Number(e.target.value))} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Radio Link Loss: <b>{lossPct}%</b></span>
                            <input type="range" className="v3-slider" min={0} max={50} value={lossPct} onChange={(e) => setLossPct(Number(e.target.value))} />
                          </label>
                          <div className="v3-field">
                            <span className="mono small">Padding Class (Sec 8.4)</span>
                            <div className="row">
                              {([0, 8, 16, 32] as const).map((p) => (
                                <button key={p} className={`btn tiny ${padClass === p ? "primary" : ""}`} onClick={() => setPadClass(p)}>
                                  {p === 0 ? "None" : `${p} B`}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="v3-field">
                            <span className="mono small">Frame Counter (Sync every 16th)</span>
                            <div className="row">
                              <button className={`btn tiny ${frameCtr === 16 ? "primary" : ""}`} onClick={() => setFrameCtr(16)}>#16 (Sync)</button>
                              <button className={`btn tiny ${frameCtr === 17 ? "primary" : ""}`} onClick={() => setFrameCtr(17)}>#17 (Normal)</button>
                              <button className={`btn tiny ${frameTagBytes === 4 ? "on" : ""}`} onClick={() => setFrameTagBytes(frameTagBytes === 4 ? 8 : 4)}>Tag: {frameTagBytes}B</button>
                            </div>
                          </div>
                        </div>

                        <div className="row" style={{ marginTop: 10 }}>
                          <button className="btn primary" onClick={() => { void runFrameAndBatch(); void runProtocolSim(); }}>
                            Encode Frame + Run {lossPct}% Loss Protocol Sim
                          </button>
                        </div>

                        {frameRes && (
                          <div className="v3-result-box">
                            <div className="v3-wire-tiles mono small">
                              <div className="v3-tile gold"><span>Flags (1B)</span><b>0x{frameRes.flagsByte.toString(16).padStart(2, "0")}</b></div>
                              <div className="v3-tile cyan"><span>Ctr-Low (2B)</span><b>0x{frameRes.counterLow16Hex}</b></div>
                              <div className="v3-tile blue"><span>Ciphertext ({frameRes.payloadBytes}B)</span><b>{frameRes.sync ? "SYNC+DATA" : "PAYLOAD"}</b></div>
                              <div className="v3-tile sage"><span>Tag ({frameRes.tagBytes}B)</span><b>{frameRes.tagHex}</b></div>
                            </div>
                            <div className="mono small v3-kv"><span>Total On-Air Frame:</span><b>{frameRes.totalBytes} B ({frameRes.overheadBytes} B overhead)</b></div>
                            <div className="mono small v3-kv"><span>Gateway Check:</span><span className="ok">{frameRes.gatewayReason} (reconstructed #{frameRes.reconstructedCounter})</span></div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="v3-two-col">
                      {batchRes && (
                        <div className="v3-box">
                          <div className="v3-subhead display">Batching Air Savings (Section 9.1)</div>
                          <div className="v3-bar-compare">
                            <div className="v3-barrow">
                              <span className="mono small">Unbatched ({batchRes.batchSize} frames)</span>
                              <div className="v3-track"><motion.i animate={{ width: "100%" }} className="dim-bar" /></div>
                              <span className="mono small">{batchRes.unbatchedAppTotal} B app · {batchRes.unbatchedAirTotal} B air</span>
                            </div>
                            <div className="v3-barrow">
                              <span className="mono small ok">V3 Batched (1 frame)</span>
                              <div className="v3-track"><motion.i animate={{ width: `${Math.round((batchRes.batchedAppTotal / batchRes.unbatchedAppTotal) * 100)}%` }} className="ok-bar" /></div>
                              <span className="mono small ok">{batchRes.batchedAppTotal} B app · {batchRes.batchedAirTotal} B air</span>
                            </div>
                          </div>
                          <div className="mono small" style={{ marginTop: 8 }}>
                            Savings: <b className="ok">{batchRes.appSavingsPct}%</b> app bytes (<b className="ok">{batchRes.airSavingsPct}%</b> with 14 B radio preamble/MAC) · Max latency: {batchRes.maxLatencySec}s · Pure ALOHA cap ~18% (use TX jitter).
                          </div>
                        </div>
                      )}

                      {protoRes && (
                        <div className="v3-box">
                          <div className="v3-card-top">
                            <span className="v3-subhead display">Section 16.3 Lossy Protocol Simulation</span>
                            <span className={`chip-s ${protoRes.pass ? "ok" : "bad"}`}>{protoRes.pass ? "PASS · 0 REPLAYS · 0 LOCKOUTS" : "FAIL"}</span>
                          </div>
                          <div className="v3-stat-mini-grid mono small">
                            <div><b className="packet">{protoRes.sentFrames}</b><span>Sent</span></div>
                            <div><b className="warn">{protoRes.droppedByLoss}</b><span>Lost ({lossPct}%)</span></div>
                            <div><b className="ok">{protoRes.validAccepted}</b><span>Valid OK</span></div>
                            <div><b className="ok">{protoRes.replaysAccepted}</b><span>Replays OK</span></div>
                            <div><b className="packet">{protoRes.replaysBlockedBeforeAead}</b><span>Pre-AEAD Drop</span></div>
                            <div><b className="ok">{protoRes.syncRecoveries}</b><span>Sync Resyncs</span></div>
                          </div>
                          <div className="small dim" style={{ marginTop: 6 }}>
                            Includes {protoRes.reorderedInjected} reordered frames, {protoRes.duplicatesInjected} duplicates, {protoRes.rebootsSimulated} node reboots (with torn flash), and {protoRes.gatewayRestarts} gateway restart.
                          </div>
                        </div>
                      )}
                    </div>
                  </motion.section>
                )}

                {/* ====================================================== 05 RADIO, LIMITER & PUF */}
                {chapter === "radio" && (
                  <motion.section key="radio" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <div className="v3-split-3d">
                      <Suspense fallback={<div className="v3-canvas-wrap mono small">Loading 3D Radio &amp; Shield…</div>}>
                        <V3Scene3D
                          mode="radio"
                          rxWindowMs={rxWindowMs}
                          attackProbes={attackProbes}
                          limiterAlarm={Boolean(limiterRes?.v3PerLink?.alarmRaised)}
                        />
                      </Suspense>

                      <div className="v3-box">
                        <div className="v3-subhead display">Denial-of-Sleep &amp; Per-Link Failure Limiter (Sec 9.2–9.3)</div>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">Spoofed-ID Forgeries: <b>{spoofedCount}</b></span>
                            <input type="range" className="v3-slider" min={10} max={200} step={10} value={spoofedCount} onChange={(e) => setSpoofedCount(Number(e.target.value))} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Attacker Wake Probes/min: <b>{attackProbes}</b></span>
                            <input type="range" className="v3-slider" min={0} max={300} step={15} value={attackProbes} onChange={(e) => setAttackProbes(Number(e.target.value))} />
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Post-TX RX Window: <b>{rxWindowMs} ms</b></span>
                            <input type="range" className="v3-slider" min={10} max={150} step={5} value={rxWindowMs} onChange={(e) => setRxWindowMs(Number(e.target.value))} />
                          </label>
                        </div>
                        <div className="row" style={{ marginTop: 8 }}>
                          <button className="btn primary" onClick={() => void runRadioAndPuf()}>Run DoS, Limiter, Key-Rotate &amp; PUF Tests</button>
                        </div>

                        {limiterRes && dosRes && (
                          <div className="v3-two-col" style={{ marginTop: 10 }}>
                            <div className="v3-mini-card">
                              <div className="label">Spoofed-ID Attack (Sec 9.3)</div>
                              <div className="mono small bad">Old Per-ID bucket: {limiterRes.legacyPerId.deliveryPct}% delivered ({limiterRes.legacyPerId.genuineLockedOut} locked out!)</div>
                              <div className="mono small ok">V3 Per-Link limiter: {limiterRes.v3PerLink.deliveryPct}% delivered · Alarm: {limiterRes.v3PerLink.alarmRaised ? "RAISED" : "OK"}</div>
                              <div className="mono small dim">4B tag risk: {limiterRes.v3PerLink.forgeryRiskBound}</div>
                            </div>
                            <div className="v3-mini-card">
                              <div className="label">Denial-of-Sleep Defense (Sec 9.2)</div>
                              <div className="mono small bad">Naive Wake-on-Radio: {dosRes.naiveWakeOnRadio.batteryDays} days ({dosRes.naiveWakeOnRadio.rxDutyPct}% RX)</div>
                              <div className="mono small ok">V3 RX-after-TX only: {dosRes.v3AfterTxOnly.batteryDays} days ({dosRes.v3AfterTxOnly.batteryGainX}× life)</div>
                              <div className="mono small dim">Attacker wakeups/min: 0</div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="v3-two-col">
                      <div className="v3-box">
                        <div className="v3-subhead display">Optional SRAM PUF + ECC + KCV (Section 6)</div>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">SRAM Thermal/Voltage Noise: <b>{pufNoise}%</b></span>
                            <input type="range" className="v3-slider" min={0} max={28} value={pufNoise} onChange={(e) => setPufNoise(Number(e.target.value))} />
                          </label>
                          <div className="v3-field">
                            <span className="mono small">Boot Mode</span>
                            <div className="row">
                              <button className={`btn tiny ${pufColdBoot ? "primary" : ""}`} onClick={() => setPufColdBoot(true)}>Cold Power-Down</button>
                              <button className={`btn tiny ${!pufColdBoot ? "danger" : ""}`} onClick={() => setPufColdBoot(false)}>Warm Sleep Retention</button>
                            </div>
                          </div>
                        </div>
                        {pufRes && (
                          <div className="v3-result-box mono small">
                            <div className={pufRes.kcvMatched ? "ok" : "warn"}><b>{pufRes.status}</b></div>
                            <div>Cells: {pufRes.rawCells} raw → {pufRes.darkBitsScreened} dark bits screened → {pufRes.repetitionFactor}× ECC</div>
                            <div>Raw flips: {pufRes.rawBitErrors} · KCV expected {pufRes.kcvExpected} vs {pufRes.kcvActual}</div>
                            <div className="dim">{pufRes.note}</div>
                          </div>
                        )}
                      </div>

                      <div className="v3-box">
                        <div className="v3-subhead display">Two-Step Key Rotation &amp; Hardening (Sec 6 &amp; 13)</div>
                        <div className="row" style={{ marginBottom: 8 }}>
                          <button className={`btn tiny ${keyConfirm ? "primary" : ""}`} onClick={() => setKeyConfirm(true)}>Gateway Confirms New Key</button>
                          <button className={`btn tiny ${!keyConfirm ? "warn" : ""}`} onClick={() => setKeyConfirm(false)}>Confirmation Uplink Lost</button>
                          <button className="btn tiny" onClick={() => void runRadioAndPuf()}>Test</button>
                        </div>
                        {rotRes && (
                          <div className="v3-result-box mono small">
                            <div>Old key: {rotRes.oldKeyPrefix} → New key: {rotRes.newKeyPrefix} ({rotRes.downlinkTagBytes}B tag)</div>
                            <div className={rotRes.oldKeyZeroized ? "ok" : "warn"}>Old key zeroized: <b>{rotRes.oldKeyZeroized ? "YES" : "NO (dual fallback kept)"}</b></div>
                            <div className="dim">{rotRes.note}</div>
                          </div>
                        )}
                        <div className="hair" />
                        <div className="small dim">
                          <b>Hardening (Sec 13):</b> ROP + debug lock + tamper wipe + vetted masked S-box (degree-3 S-box cannot use naive 3-share without fresh TRNG &amp; extra stages) + never keep derived key state in retention RAM. <b>Optional Standards (Sec 9.4):</b> SCHC (RFC 8724), OSCORE (RFC 8613) + EDHOC (RFC 9528).
                        </div>
                      </div>
                    </div>
                  </motion.section>
                )}

                {/* ====================================================== 06 SECURE BOOT & OTA */}
                {chapter === "ota" && (
                  <motion.section key="ota" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    <div className="v3-split-3d">
                      <Suspense fallback={<div className="v3-canvas-wrap mono small">Loading 3D Dual-Slot OTA…</div>}>
                        <V3Scene3D
                          mode="ota"
                          otaActiveSlot={otaRes?.activeSlot ?? "A"}
                          otaVerdict={otaRes?.verdict ?? "ACTIVATED_SLOT_B"}
                          otaReceivedRatio={otaRes?.allChunksArrived ? 1 : 0.65}
                        />
                      </Suspense>

                      <div className="v3-box">
                        <div className="v3-subhead display">Chunked Ed25519 Signed OTA Test (Section 12)</div>
                        <div className="v3-form-grid">
                          <label className="v3-field">
                            <span className="mono small">Target Image Version (Current = v3)</span>
                            <div className="row">
                              <button className={`btn tiny ${otaTargetVer === 4 ? "primary" : ""}`} onClick={() => setOtaTargetVer(4)}>v4 (Upgrade)</button>
                              <button className={`btn tiny ${otaTargetVer === 2 ? "danger" : ""}`} onClick={() => setOtaTargetVer(2)}>v2 (Rollback Attack!)</button>
                            </div>
                          </label>
                          <label className="v3-field">
                            <span className="mono small">Link Chunk Loss: <b>{otaLoss}%</b></span>
                            <input type="range" className="v3-slider" min={0} max={50} value={otaLoss} onChange={(e) => setOtaLoss(Number(e.target.value))} />
                          </label>
                        </div>
                        <div className="v3-fault-row">
                          <label className="v3-check"><input type="checkbox" checked={otaTamper} onChange={(e) => setOtaTamper(e.target.checked)} /> Corrupt Chunk #5 in transit</label>
                          <label className="v3-check"><input type="checkbox" checked={otaFailSelfTest} onChange={(e) => setOtaFailSelfTest(e.target.checked)} /> Trigger post-swap self-test failure</label>
                        </div>
                        <div className="row" style={{ marginTop: 10 }}>
                          <button className="btn primary" onClick={() => void runOta()}>Run Real Ed25519 Chunked OTA</button>
                        </div>

                        {otaRes && (
                          <div className="v3-result-box mono small">
                            <div className="v3-verdict-row">
                              <span className={`chip-s ${otaRes.verdict === "ACTIVATED_SLOT_B" ? "ok" : otaRes.verdict === "REVERTED_SELF_TEST_FAIL" ? "warn" : "bad"}`}>
                                {otaRes.verdict}
                              </span>
                              <span>Active Slot: <b>{otaRes.activeSlot}</b> (v{otaRes.runningVersion})</span>
                            </div>
                            <div className="v3-kv"><span>Ed25519 Signature:</span><span className={otaRes.ed25519Valid ? "ok" : "bad"}>{otaRes.ed25519Valid ? "VALID" : "INVALID"} ({otaRes.signatureHex})</span></div>
                            <div className="v3-kv"><span>Anti-Rollback Gate:</span><span className={otaRes.antiRollbackPassed ? "ok" : "bad"}>{otaRes.antiRollbackPassed ? `v${otaRes.targetVersion} > v${otaRes.currentVersion} OK` : "BLOCKED"}</span></div>
                            <div className="v3-kv"><span>Resumed Transfer:</span><span>{otaRes.totalChunks} chunks in {otaRes.resumeRounds} rounds ({otaRes.totalTransmissions} TXs)</span></div>
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="v3-box">
                      <div className="v3-card-top">
                        <span className="v3-subhead display">8-Module Embedded Firmware Stack (Section 10 &amp; 11)</span>
                        <span className="mono small packet">40 B Ascon State on Stack · Zero malloc · Dual Flash Slots</span>
                      </div>
                      <div className="v3-fw-grid">
                        {FW_MODULES.map((m) => (
                          <div key={m.mod} className="v3-mini-card">
                            <div className="mono packet"><b>{m.mod}</b></div>
                            <div className="small">{m.resp}</div>
                            <div className="mono small dim" style={{ marginTop: 4 }}>{m.notes}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </motion.section>
                )}

                {/* ====================================================== 07 ENERGY, TESTS & PLAN */}
                {chapter === "tests" && (
                  <motion.section key="tests" className="v3-section" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
                    {/* Section 16 One-Click Live Test Runner */}
                    <div className="v3-box">
                      <div className="v3-card-top">
                        <div>
                          <div className="label">Section 16 Automated Implementation Verification</div>
                          <h3 className="display" style={{ fontSize: 22 }}>Live Verification Suite (KAT · Fault Injection · 40% Loss Sim · Fuzzer · Negative · OTA)</h3>
                        </div>
                        <button className="btn primary" disabled={runningTests} onClick={() => void runTests("all")}>
                          {runningTests ? "Running Tests…" : "▶ Run All Section 16 Tests"}
                        </button>
                      </div>

                      {testSuiteRes && (
                        <>
                          <div className="v3-verdict-row" style={{ margin: "10px 0" }}>
                            <span className={`chip-s ${testSuiteRes.failed === 0 ? "ok" : "bad"}`}>
                              {testSuiteRes.passed} / {testSuiteRes.total} PASSED
                            </span>
                            <span className="mono small dim">Completed in {testSuiteRes.durationMs} ms on live Node.js crypto engine</span>
                          </div>
                          <div className="v3-test-grid">
                            {testSuiteRes.tests.map((t: any) => (
                              <motion.div
                                key={t.id}
                                className={`v3-mini-card v3-test-card ${t.pass ? "pass" : "fail"}`}
                                initial={{ opacity: 0, scale: 0.98 }}
                                animate={{ opacity: 1, scale: 1 }}
                              >
                                <div className="v3-card-top">
                                  <span className="mono small packet">Sec {t.section}</span>
                                  <span className={`chip-s ${t.pass ? "ok" : "bad"}`}>{t.pass ? "PASS" : "FAIL"} · {t.durationMs}ms</span>
                                </div>
                                <b>{t.name}</b>
                                <div className="small">{t.summary}</div>
                                <div className="mono small dim">{t.details}</div>
                              </motion.div>
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Section 14 & 15 Energy Profiler */}
                    <div className="v3-box">
                      <div className="v3-card-top">
                        <span className="v3-subhead display">Energy Budget Profiler &amp; Battery Life (Section 15)</span>
                        <div className="row">
                          {(["A", "B", "C"] as const).map((t) => (
                            <button key={t} className={`btn tiny ${tier === t ? "primary" : ""}`} onClick={() => { setTier(t); void postJson("/api/v3/energy", { tier: t, reportIntervalMin, batchSize: energyBatch, payloadBytes: 2, tagBytes: 4, rxWindowMs, retryRatePct: lossPct, batteryMah: 2400 }).then(setEnergyRes); }}>
                              Tier {t}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="v3-form-grid" style={{ marginTop: 8 }}>
                        <label className="v3-field">
                          <span className="mono small">Report Interval: <b>{reportIntervalMin} min</b></span>
                          <input type="range" className="v3-slider" min={1} max={60} value={reportIntervalMin} onChange={(e) => setReportIntervalMin(Number(e.target.value))} />
                        </label>
                        <label className="v3-field">
                          <span className="mono small">Batch Size: <b>{energyBatch} readings</b></span>
                          <input type="range" className="v3-slider" min={1} max={12} value={energyBatch} onChange={(e) => setEnergyBatch(Number(e.target.value))} />
                        </label>
                      </div>
                      <div className="row" style={{ marginTop: 6 }}>
                        <button className="btn" onClick={() => void runEnergy()}>Recalculate µJ / Reading</button>
                      </div>
                      {energyRes && (
                        <div className="v3-result-box">
                          <div className="v3-kpi-strip" style={{ marginBottom: 10 }}>
                            <div className="v3-kpi"><span className="display packet">{energyRes.ujPerReading} µJ</span><span className="mono small">Energy / reading</span></div>
                            <div className="v3-kpi"><span className="display ok">{energyRes.batteryYears} yrs</span><span className="mono small">Est. 2400 mAh AA</span></div>
                            <div className="v3-kpi"><span className="display warn">{energyRes.radioSharePct}%</span><span className="mono small">Radio TX+RX share</span></div>
                            <div className="v3-kpi"><span className="display">{energyRes.cryptoSharePct}%</span><span className="mono small">Ascon CPU share</span></div>
                          </div>
                          <div className="v3-stacked-bar">
                            <i className="seg-sleep" style={{ flex: energyRes.breakdownUj.sleep }} title={`Sleep: ${energyRes.breakdownUj.sleep} µJ`} />
                            <i className="seg-sensor" style={{ flex: energyRes.breakdownUj.sensor }} title={`Sensor: ${energyRes.breakdownUj.sensor} µJ`} />
                            <i className="seg-radio" style={{ flex: energyRes.breakdownUj.radioTx + energyRes.breakdownUj.radioRx }} title={`Radio TX+RX: ${energyRes.breakdownUj.radioTx + energyRes.breakdownUj.radioRx} µJ`} />
                            <i className="seg-cpu" style={{ flex: Math.max(20, energyRes.breakdownUj.mcuCrypto) }} title={`Ascon Crypto: ${energyRes.breakdownUj.mcuCrypto} µJ`} />
                          </div>
                          <div className="mono small dim" style={{ marginTop: 6 }}>
                            Radio TX draws <b>{energyRes.radioToCpuCurrentRatio}×</b> MCU current · Sleep {energyRes.breakdownUj.sleep} µJ · Sensor {energyRes.breakdownUj.sensor} µJ · Radio TX {energyRes.breakdownUj.radioTx} µJ + RX {energyRes.breakdownUj.radioRx} µJ · Crypto {energyRes.breakdownUj.mcuCrypto} µJ.
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Sections 17–19: Phased Schedule, Risks, Deliverables */}
                    <div className="v3-two-col">
                      <div className="v3-box">
                        <div className="v3-subhead display">Phased Schedule · 25 Weeks (Section 17)</div>
                        <div className="v3-sched-list">
                          {SCHEDULE.map((s) => (
                            <div key={s.phase} className="v3-sched-row">
                              <div>
                                <b>{s.phase}</b> <span className="mono small packet">({s.weeks}w)</span>
                                <div className="small dim">{s.deliverables}</div>
                              </div>
                              <span className="mono small ok">{s.exit}</span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div className="v3-box">
                        <div className="v3-subhead display">Deliverables Checklist (Section 19) &amp; Risks (Section 18)</div>
                        <div className="v3-checklist">
                          {DELIVERABLES.map((d, idx) => (
                            <label key={d} className="v3-check">
                              <input
                                type="checkbox"
                                checked={Boolean(checkedDeliv[idx])}
                                onChange={(e) => setCheckedDeliv((p) => ({ ...p, [idx]: e.target.checked }))}
                              />
                              <span className={checkedDeliv[idx] ? "ok" : ""}>{d}</span>
                            </label>
                          ))}
                        </div>
                        <div className="hair" />
                        <div className="label" style={{ marginBottom: 6 }}>Key Risk Register</div>
                        <div className="v3-risk-list small">
                          {RISKS.map((r) => (
                            <div key={r.risk} className="v3-risk-row">
                              <span><b>{r.risk}</b> — <span className="dim">{r.mit}</span></span>
                              <span className={`chip-s ${r.like === "Medium" ? "warn" : r.like === "Low" ? "ok" : "info"}`}>{r.like}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </motion.section>
                )}
            </div>
          </motion.article>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
