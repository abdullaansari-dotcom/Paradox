"""Phase 9: the web server, the UI's window into the simulation.

Two ways in:

  HTTP API (ask -> answer, like ordering from a menu)
    GET  /health                 server alive?
    GET  /state                  the whole live city: meters, trust, relays, transformers, alerts
    GET  /events?limit=&device=  the gateway's logbook, every decision with its reason code
    GET  /alerts                 only the alerts meant for a human
    POST /attack/{code}          run lab attack A1..A10 or CONTROL on a fresh city -> card
    GET  /attacks                list of lab attacks
    POST /command                send ON/OFF to a house (through breaker + safety rules)
    POST /breaker/release        supervisor approves the OFFs the breaker held
    POST /live/steal             live attack: a house starts hiding part of its usage
    POST /live/hook              live attack: illegal unmetered wire on a transformer
    POST /demo/slow-thieves      Proof demo: 5 homes on one street hide 20% each (GET = graph data, /stop)
    POST /live/cover/{id}        live attack: open a meter's cover
    POST /link/outage            cut / restore the radio network
    POST /gateway/{ward}         {"up": false} kills one ward's gateway (the other wards keep working)
    POST /link/weather           "perfect" or "rain"
    POST /sim/speed              slots (15 sim-minutes each) per real second
    POST /sim/pause | /sim/resume | /sim/step?n= | /sim/reset
    GET  /bench                  proof numbers (bench/out/summary.json) + chart links

  WebSocket /live (a phone call that stays open: the server talks whenever something happens)
    first message  {"type": "hello", "state": ...}
    then           {"type": "tick", ...}    every slot: verdicts, new events, alerts, changed meters
                   {"type": "attack", ...}  when a lab attack finishes
                   {"type": "control", ...} when someone sends a command or flips a knob

Run it:  uvicorn silentshield.api.app:app --reload
Docs:    http://127.0.0.1:8000/docs  (FastAPI builds a clickable page for every endpoint)
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import sys
import time
from collections import Counter
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from silentshield.api.live import LiveCity, card_message
from silentshield.attacks.lab import ATTACKS, run
from silentshield.bench.steps import STEPS as BENCH_STEPS
from silentshield.crypto.packet import Action
from silentshield.commands.emergency import OFFICIALS

ROOT = Path(__file__).resolve().parents[2]
BENCH_DIR = ROOT / "bench" / "out"
BASELINE_DIR = ROOT / "bench" / "baseline-before-6b"     # frozen "before 6b" numbers: read only, never written
DEFAULT_SPEED = 2.0            # slots per real second: 1 simulated day in 48 s
EMERGENCY_HOLD_S = 300.0       # real seconds the clock waits while 3 officials sign an emergency order
SECOND_KEY_HOLD_S = 90.0       # real seconds the clock waits for a hospital's second officer
MIN_SPEED, MAX_SPEED = 0.25, 50.0


# ---------------------------------------------------------------- request bodies
class CommandIn(BaseModel):
    device_id: int
    action: Literal["ON", "OFF"]
    approver: int = Field(1, ge=1, le=65535, description="operator id (two-person rule for critical sites)")
    confirm: bool = Field(False, description="True = this is the SECOND key for a critical OFF")


class SwitchOffIn(BaseModel):
    ids: list[int] | None = Field(None, max_length=200)


class SlowThievesIn(BaseModel):
    transformer_id: int | None = None
    homes: int = Field(5, ge=1, le=14)
    fraction: float = Field(0.2, gt=0.0, le=0.9)


class StealIn(BaseModel):
    house_id: int
    fraction: float = Field(0.7, ge=0.0, le=1.0, description="share of real usage the meter hides")


class HookIn(BaseModel):
    transformer_id: int
    kw: float = Field(1.5, ge=0.0, le=50.0)


class OutageIn(BaseModel):
    down: bool


class GatewayIn(BaseModel):
    up: bool


class WeatherIn(BaseModel):
    weather: Literal["perfect", "rain"]


class SpeedIn(BaseModel):
    slots_per_second: float = Field(DEFAULT_SPEED, ge=MIN_SPEED, le=MAX_SPEED)


# ---------------------------------------------------------------- the app
class BenchJob:
    """Re-runs `python -m silentshield.bench` in a separate process (it takes minutes).

    The bench only ever writes to bench/out/. The frozen baseline in
    bench/baseline-before-6b/ is read, never written.
    """

    def __init__(self) -> None:
        self.cmd = [sys.executable, "-m", "silentshield.bench"]
        self.running = False
        self.started: float | None = None
        self.finished: float | None = None
        self.ok: bool | None = None
        self.lines: list[str] = []
        self.times: list[tuple[float, str]] = []        # (arrival time, line) for step timings

    def status(self) -> dict:
        """A checklist: every step with waiting / running / done / failed, its seconds and its result."""
        now = self.finished or time.time()
        info: dict[str, dict] = {}
        for t, line in self.times:
            parts = line.split(" ", 3)
            if len(parts) < 3 or parts[0] != "STEP":
                continue
            key, what = parts[1], parts[2]
            d = info.setdefault(key, {})
            if what == "start":
                d["start"] = t
            elif what == "done":
                d["end"] = t
                d["result"] = line.split("|", 1)[1].strip() if "|" in line else ""
        steps = []
        for key, title, what in BENCH_STEPS:
            d = info.get(key, {})
            state = ("done" if "end" in d else
                     "running" if "start" in d and self.running else
                     "failed" if "start" in d else "waiting")
            secs = round(d.get("end", now) - d["start"], 1) if "start" in d else None
            steps.append({"key": key, "title": title, "what": what, "state": state,
                          "seconds": secs, "result": d.get("result")})
        done = sum(s["state"] == "done" for s in steps)
        return {"running": self.running, "ok": self.ok, "steps": steps,
                "steps_done": done, "steps_total": len(steps),
                "seconds": round(now - self.started, 1) if self.started else None,
                "log_tail": [line for line in self.lines if not line.startswith("STEP ")][-4:]}

    async def run(self) -> None:
        self.running, self.ok, self.lines, self.times = True, None, [], []
        self.started, self.finished = time.time(), None
        try:
            proc = await asyncio.create_subprocess_exec(
                *self.cmd, cwd=str(ROOT), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT)
            assert proc.stdout is not None
            async for raw in proc.stdout:
                line = raw.decode("utf-8", "replace").rstrip()
                self.lines.append(line)
                self.times.append((time.time(), line))
            self.ok = await proc.wait() == 0
        except Exception as e:                  # never let a failed run kill the server
            self.lines.append(f"failed to start: {e}")
            self.ok = False
        finally:
            self.running, self.finished = False, time.time()


class Hub:
    """Holds the live city and everyone watching it."""

    def __init__(self, weather: str = "perfect"):
        self.city = LiveCity(weather=weather)
        self.lock = asyncio.Lock()           # one thing touches the city at a time
        self.speed = DEFAULT_SPEED
        self.paused = False
        self.watchers: set[WebSocket] = set()
        self.hold_since: float | None = None   # real time when a second-key hold started
        self.bench = BenchJob()
        self.bench_task: asyncio.Task | None = None
        self.recorded: dict = {}             # the Proof stories' prepared answers (demo_prep.py)

    async def broadcast(self, message: dict) -> None:
        text = json.dumps(message)
        dead = []
        for ws in list(self.watchers):
            try:
                await ws.send_text(text)
            except Exception:                # browser tab closed mid-send
                dead.append(ws)
        for ws in dead:
            self.watchers.discard(ws)

    async def step(self, n: int = 1) -> dict:
        async with self.lock:
            before = self.city.scoreboard() if n > 1 else None
            msgs = [self.city.tick() for _ in range(n)]
        last = msgs[-1]
        if before is not None:              # "While you skipped": what changed during the jump
            after = last["scoreboard"]
            last = {**last, "skipped": {"slots": n, "before": before, "after": after}}
        if n > 1:                            # merge: keep every alert and report, newest events
            last = {**last,
                    "alerts": [a for m in msgs for a in m["alerts"]],
                    "reports": [r for m in msgs for r in m["reports"]],
                    "changed": list({c["id"]: c for m in msgs for c in m["changed"]}.values()),
                    "events_total": sum(m["events_total"] for m in msgs), "slots": n,
                    # every tick's verdicts, so the UI's running counters stay exact after a jump
                    "verdicts": dict(sum((Counter(m["verdicts"]) for m in msgs), Counter()))}
        await self.broadcast(last)
        return last

    async def control(self, what: str, result: dict) -> dict:
        async with self.lock:
            news = self.city.news()
        await self.broadcast({"type": "control", "what": what, "result": result, **self.city.clock(), **news})
        return result

    def holding(self) -> bool:
        """True while a critical OFF waits for its second key (max SECOND_KEY_HOLD_S real seconds).

        The 10-minute two-person window is city time; at live speed that is a
        fraction of a real second. Holding the clock lets a real person approve.
        After the cap the clock moves on and the request simply expires.
        """
        emergency = self.city.emergency_waiting()           # also: an emergency order waits for signatures
        if not self.city.second_key_wait() and not emergency:
            self.hold_since = None
            return False
        loop_now = asyncio.get_running_loop().time()
        if self.hold_since is None:
            self.hold_since = loop_now
        return loop_now - self.hold_since < (EMERGENCY_HOLD_S if emergency else SECOND_KEY_HOLD_S)

    async def ticker(self) -> None:
        while True:
            await asyncio.sleep(1 / self.speed)
            if not self.paused and not self.holding():
                await self.step()


def create_app(autostart: bool = True, weather: str = "perfect", prepared: bool | None = None) -> FastAPI:
    """autostart=False: the city only moves on POST /sim/step (used by tests).
    prepared (default: same as autostart): start from the prepared demo city and serve the Proof
    stories' recorded answers instantly (demo_prep.py; built once, about a minute, if missing)."""
    hub = Hub(weather)
    use_prepared = autostart if prepared is None else prepared

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        if use_prepared:
            from silentshield.api.demo_prep import load_or_build
            hub.city, hub.recorded = await asyncio.to_thread(load_or_build)
        task = asyncio.create_task(hub.ticker()) if autostart else None
        yield
        if task:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task

    app = FastAPI(title="SilentShield", version="0.9.0", lifespan=lifespan,
                  description="Live smart-meter security simulation (Team PARADOX)")
    app.state.hub = hub
    # the UI dev server (e.g. Vite on :5173) runs on another port, so the browser needs permission
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    if BENCH_DIR.exists():
        app.mount("/bench/files", StaticFiles(directory=BENCH_DIR), name="bench-files")

    def city() -> LiveCity:
        return hub.city

    # ------------------------------------------------------------ read
    @app.get("/health")
    async def health() -> dict:
        """Return a tiny status message so we can check the server is alive."""
        return {"status": "ok", "project": "SilentShield", "version": "v5"}

    @app.get("/state")
    async def state() -> dict:
        async with hub.lock:
            s = city().state()
        return s | {"speed": hub.speed, "paused": hub.paused, "second_key_hold_s": SECOND_KEY_HOLD_S}

    @app.get("/events")
    async def events(limit: int = 50, device: int | None = None, after: int | None = None) -> list[dict]:
        limit = max(1, min(limit, 1000))
        async with hub.lock:
            log = city().gateway.log
            if after is not None:
                return log.events_since(after, limit, device)
            return log.latest_events(limit, device)

    @app.get("/cases")
    async def cases() -> list[dict]:
        async with hub.lock:
            return city().cases()

    @app.get("/alerts")
    async def alerts() -> list[dict]:
        async with hub.lock:
            return city().gateway.log.alerts_since(0)

    # ------------------------------------------------------------ attack lab (fresh city each)
    @app.get("/attacks")
    async def attacks() -> list[dict]:
        return [{"code": code, "name": fn.__name__} for code, fn in ATTACKS.items()]

    @app.post("/attack/{code}")
    async def attack(code: str) -> dict:
        if code.upper() not in ATTACKS:
            raise HTTPException(404, f"unknown attack {code}; try one of {list(ATTACKS)}")
        card = await asyncio.to_thread(run, code)    # takes up to ~2 s: don't freeze the live feed
        await hub.broadcast(card_message(card))
        return card.to_dict()

    # ------------------------------------------------------------ commands
    @app.get("/caught")
    async def caught() -> dict:
        async with hub.lock:
            return city().caught_view()

    @app.post("/caught/switch-off")
    async def caught_switch_off(body: SwitchOffIn | None = None) -> dict:
        """Operator: switch off blocked homes (all, or only `ids`), as many as the blackout rules allow now."""
        ids = body.ids if body else None
        return await _knob("switch_off_caught", lambda: city().switch_off_caught(ids))

    # ------------------------------------------------------------ national emergency (3 of 3)
    @app.get("/emergency")
    async def emergency_get() -> dict:
        async with hub.lock:
            return city().emergency_view()

    @app.get("/casefiles")
    async def casefiles() -> dict:
        """Proof -> case files: Ukraine 2015 and Caracas 2026 replayed against our city (recorded at startup)."""
        rec = hub.recorded or {}
        if "cases" not in rec:
            raise HTTPException(503, "case files are still being recorded")
        return rec["cases"]

    @app.post("/emergency/order")
    async def emergency_order() -> dict:
        """The control room writes a new order: black out every ward, valid 5 minutes."""
        return await _knob("emergency_order", lambda: city().emergency_new())

    @app.post("/emergency/sign/{official}")
    async def emergency_sign(official: str) -> dict:
        """SIMULATION: one official signs the open order with their own key."""
        if official not in OFFICIALS:
            raise HTTPException(404, f"unknown official; try one of {list(OFFICIALS)}")
        return await _knob("emergency_sign", lambda: city().emergency_sign(official))

    @app.post("/emergency/execute")
    async def emergency_execute(forge: str | None = None, replay: bool = False, sneak_critical: bool = False) -> dict:
        """Send the order to every ward gateway; each checks all 3 signatures itself.
        forge=OFFICIAL: a hacked control room fakes that signature. replay=true: re-send the last order.
        sneak_critical=true: the control room also tries to switch off hospitals/pumps/signals (gateways refuse)."""
        if forge is not None and forge not in OFFICIALS:
            raise HTTPException(404, f"unknown official; try one of {list(OFFICIALS)}")
        return await _knob("emergency_execute", lambda: city().emergency_execute(forge, replay, sneak_critical))

    @app.post("/emergency/lift")
    async def emergency_lift() -> dict:
        """End the emergency: power comes back in batches."""
        return await _knob("emergency_lift", lambda: city().emergency_lift())

    @app.post("/caught/block/{house_id}")
    async def caught_block(house_id: int) -> dict:
        """Operator blocks (quarantines) one meter by hand. Not for critical buildings."""
        try:
            return await _knob("block", lambda: city().block(house_id))
        except PermissionError as e:
            raise HTTPException(403, str(e)) from e

    @app.post("/caught/unblock/{house_id}")
    async def caught_unblock(house_id: int) -> dict:
        """Operator lifts a block. A switched-off meter stays off until switched ON."""
        return await _knob("unblock", lambda: city().unblock(house_id))

    @app.post("/demo/clone-live")
    async def demo_clone_live() -> dict:
        """Simulation: a clone of meter W1-T4-H02 sends its next message number first (live city)."""
        return await _knob("clone_live", lambda: city().clone_live())

    # ------------------------------------------------------------ v5: change a stolen key
    @app.post("/keys/change/{house_id}")
    async def keys_change(house_id: int) -> dict:
        """v5: send one meter a new key in a sealed command; the old key is retired once confirmed."""
        async with hub.lock:
            try:
                result = city().change_key(house_id)
            except KeyError as e:
                raise HTTPException(404, str(e.args[0])) from e
            except PermissionError as e:
                raise HTTPException(409, str(e)) from e
        return await hub.control("change_key", result)

    @app.post("/demo/clone-retry")
    async def demo_clone_retry() -> dict:
        """v5 simulation: the thief tries again with the key copied before the change."""
        return await _knob("clone_retry", lambda: city().clone_retry())

    @app.get("/final")
    async def final() -> dict:
        """The closing slide: every attack's recorded result + the design numbers, read from the code."""
        from silentshield.crypto import keys, packet
        from silentshield.devices import meter
        from silentshield.gateway import breaker, replay
        rec = hub.recorded
        if not rec.get("attack_lab"):
            raise HTTPException(404, "no recorded attack results (start the API normally to prepare the demo)")
        return {
            "made_at": rec["made_at"],
            "attack_lab": rec["attack_lab"],
            "stories": {k: rec.get(k) for k in ("thieves", "blackout", "stolen_key", "clone", "emergency")},
            "design": {
                "header_bytes": packet.HEADER.size, "nonce_bytes": packet.NONCE_BYTES,
                "tag_bytes": {c.name: n for c, n in packet.TAG_BYTES.items()},
                "key_bytes": keys.KEY_BYTES, "epoch_messages": keys.EPOCH_LEN,
                "save_every": meter.SAVE_EVERY, "replay_window": replay.WINDOW,
                "fingerprint_bytes": replay.FINGERPRINT_BYTES,
                "off_limit": breaker.OFF_LIMIT, "slow_limit": breaker.SLOW_LIMIT, "dark_cap": breaker.DARK_CAP,
            },
        }

    @app.get("/demo/recorded/pattern")
    async def demo_recorded_pattern() -> dict:
        """3 homes' 24-hour usage on the learning days, as the gateway saw it (prepared demo)."""
        r = recorded("pattern")
        if r is None:
            raise HTTPException(404, "no recorded pattern (start the API normally to prepare the demo)")
        return r

    @app.post("/command")
    async def command(body: CommandIn) -> dict:
        async with hub.lock:
            try:
                result = city().command(body.device_id, Action[body.action], body.approver, body.confirm)
            except KeyError as e:
                raise HTTPException(404, str(e.args[0])) from e
        if not result["issued"]:
            raise HTTPException(409, result["why"])
        return await hub.control("command", result)

    @app.post("/breaker/release")
    async def breaker_release() -> dict:
        async with hub.lock:
            result = city().release_held()
        return await hub.control("breaker_release", result)

    # ------------------------------------------------------------ live attacks
    @app.post("/live/steal")
    async def live_steal(body: StealIn) -> dict:
        return await _knob("steal", lambda: city().steal(body.house_id, body.fraction))

    # Proof tab demo: several homes on one street quietly hide a little each (simulation only)
    @app.post("/demo/slow-thieves")
    async def demo_slow_thieves(body: SlowThievesIn) -> dict:
        return await _knob("slow_thieves", lambda: city().start_slow_thieves(body.transformer_id, body.homes, body.fraction))

    @app.post("/demo/slow-thieves/stop")
    async def demo_slow_thieves_stop() -> dict:
        return await _knob("slow_thieves_stop", lambda: city().stop_slow_thieves())

    def recorded(*path: str) -> dict | None:
        """A prepared answer (instant), tagged with when it was made. None if there is none."""
        node = hub.recorded
        for key in path:
            node = node.get(key) if isinstance(node, dict) else None
        return {**node, "recorded": hub.recorded["made_at"]} if isinstance(node, dict) else None

    @app.get("/demo/recorded/thieves")
    async def demo_recorded_thieves(homes: int = 5) -> dict:
        """The slow-thieves story as it was recorded when the demo was prepared."""
        r = recorded("thieves", str(homes))
        if r is None:
            raise HTTPException(404, "no recorded run (start the API normally to prepare the demo)")
        return r

    @app.get("/demo/creeping-blackout")
    async def demo_creeping_blackout(pace: str = "limit", hours: float = 4.0, live: bool = False) -> dict:
        """Smart blackout attacker on two fresh copies of the city: old fuse vs new rules (~1 s)."""
        from silentshield.attacks.smart import creeping_blackout
        if not live and hours == 4.0 and (r := recorded("blackout", pace)):
            return r
        try:
            return await asyncio.to_thread(creeping_blackout, pace, max(1.0, min(hours, 8.0)))
        except KeyError as e:
            raise HTTPException(404, str(e.args[0])) from e

    @app.get("/demo/stolen-key")
    async def demo_stolen_key(live: bool = False) -> dict:
        """A hacker with a copied key tries to send a LOWER running total (fresh city)."""
        from silentshield.attacks.smart import stolen_key_lower
        if not live and (r := recorded("stolen_key")):
            return r
        return await asyncio.to_thread(stolen_key_lower)

    @app.get("/demo/clone")
    async def demo_clone(order: str = "late", live: bool = False) -> dict:
        """A hacker with a copied key fills a rain-delayed slot with his own message (fresh city)."""
        from silentshield.attacks.smart import clone_in_gap
        if not live and (r := recorded("clone", order)):
            return r
        try:
            return await asyncio.to_thread(clone_in_gap, order)
        except KeyError as e:
            raise HTTPException(404, str(e.args[0])) from e

    @app.get("/demo/slow-thieves")
    async def demo_slow_thieves_view() -> dict:
        async with hub.lock:
            return city().slow_thieves_view()

    @app.post("/live/hook")
    async def live_hook(body: HookIn) -> dict:
        return await _knob("hook", lambda: city().hook(body.transformer_id, body.kw))

    @app.post("/live/cover/{device_id}")
    async def live_cover(device_id: int) -> dict:
        return await _knob("open_cover", lambda: city().open_cover(device_id))

    # ------------------------------------------------------------ network
    @app.post("/gateway/{ward}")
    async def gateway_power(ward: int, body: GatewayIn) -> dict:
        try:
            return await _knob("gateway", lambda: city().set_gateway(ward, body.up))
        except KeyError as e:
            raise HTTPException(404, str(e)) from None

    @app.post("/link/outage")
    async def link_outage(body: OutageIn) -> dict:
        return await _knob("outage", lambda: city().set_outage(body.down))

    @app.post("/link/weather")
    async def link_weather(body: WeatherIn) -> dict:
        return await _knob("weather", lambda: city().set_weather(body.weather))

    async def _knob(what: str, fn) -> dict:
        async with hub.lock:
            try:
                result = fn()
            except KeyError as e:
                raise HTTPException(404, str(e.args[0])) from e
        return await hub.control(what, result)

    # ------------------------------------------------------------ simulation clock
    @app.post("/sim/speed")
    async def sim_speed(body: SpeedIn) -> dict:
        hub.speed = body.slots_per_second
        return {"slots_per_second": hub.speed, "sim_minutes_per_second": hub.speed * 15}

    @app.post("/sim/pause")
    async def sim_pause() -> dict:
        hub.paused = True
        return {"paused": True}

    @app.post("/sim/resume")
    async def sim_resume() -> dict:
        hub.paused = False
        return {"paused": False}

    @app.post("/sim/step")
    async def sim_step(n: int = 1) -> dict:
        """Jump ahead n slots (n=96 = one day). Handy for tests and 'fast-forward' on stage."""
        return await hub.step(max(1, min(n, 96 * 7)))

    @app.post("/sim/reset")
    async def sim_reset(prepared: bool = False) -> dict:
        """A brand-new city, or (prepared=true) a fresh copy of the prepared demo city."""
        ready = None
        if prepared:
            from silentshield.api.demo_prep import fresh_city
            ready = await asyncio.to_thread(fresh_city)
            if ready is None:
                raise HTTPException(409, "no prepared demo city for this code: restart the API to prepare it")
        async with hub.lock:
            hub.city = ready if ready is not None else LiveCity(weather=hub.city.weather)
        await hub.broadcast({"type": "hello", "state": hub.city.state()})
        return {"reset": True}

    # ------------------------------------------------------------ proof numbers
    @app.get("/bench")
    async def bench() -> dict:
        summary = BENCH_DIR / "summary.json"
        if not summary.exists():
            raise HTTPException(404, "run `python -m silentshield.bench` first")
        charts = sorted(p.name for p in BENCH_DIR.glob("*.png"))
        base = BASELINE_DIR / "summary.json"
        return {"summary": json.loads(summary.read_text(encoding="utf-8")),
                "baseline": json.loads(base.read_text(encoding="utf-8")) if base.exists() else None,
                "updated": summary.stat().st_mtime,
                "charts": {Path(c).stem: f"/bench/files/{c}" for c in charts}}

    @app.post("/bench/run")
    async def bench_run() -> dict:
        """Re-run every measurement in the background. Poll GET /bench/status, then GET /bench."""
        if hub.bench.running:
            raise HTTPException(409, "measurements are already running")
        hub.bench_task = asyncio.create_task(hub.bench.run())
        return hub.bench.status() | {"running": True}

    @app.get("/bench/status")
    async def bench_status() -> dict:
        return hub.bench.status()

    # ------------------------------------------------------------ live feed
    @app.websocket("/live")
    async def live(ws: WebSocket) -> None:
        await ws.accept()
        async with hub.lock:
            hello = {"type": "hello", "state": hub.city.state() | {"speed": hub.speed, "paused": hub.paused}}
        await ws.send_text(json.dumps(hello))
        hub.watchers.add(ws)
        try:
            while True:
                await ws.receive_text()      # we don't need input; this just notices the tab closing
        except WebSocketDisconnect:
            pass
        finally:
            hub.watchers.discard(ws)

    return app


app = create_app()
