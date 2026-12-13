// Mode 01 · Story. Bengaluru at dusk, explained by scrolling, then "Enter the control room".
//
//   page 0  a real smart meter on a house wall: live kWh, blinking LED, wire seal
//   page 1  same meter, camera holds: the cover opens slowly → tamper switch → key wiped
//   page 2  why not HTTPS? (measured bytes per design, from /bench)
//   page 3  16 bytes assemble; a flat map explains every byte, AES-CCM, nonce, risk-sized seal
//   page 4  the secret key: own key per meter, new every day, token numbers, power cuts
//   page 5  the ward gateway's 7 checks, cheapest first: a fake is stopped at the seal
//   page 6  suppose he HAS the key: the transformer witness (energy can't vanish)
//   page 7  enter the control room

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Html, Line, RoundedBox, Scroll, ScrollControls, Sparkles, Text, useScroll } from "@react-three/drei";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import * as THREE from "three";
import { useStore } from "../store";
import { prefetch } from "../panels/SmartHackers";
import { AutoDpr, MAX_DPR, FONT_MONO, GatewayTower, HouseProp, PoleTransformer, SkyDome, Skyline, Stars, StreetLamp,
         WALL_COLORS, glow } from "../three/props";

const FOG = "#4a3552";
const SPACING = 26;                       // distance between scenes along x
const PAGES = 8;
// which 3D scene the camera looks at on each page (several text pages share one scene)
const SCENE_AT = [0, 0, 1, 1, 1, 2, 3, 4];
const pg = (page: number) => page / (PAGES - 1);       // page number → scroll offset (0..1)

const SCENE_NAMES = ["The meter", "Tamper switch", "Why not HTTPS", "The packet", "Secret key", "7 checks", "Physics", "Live city"];

// The scene dots keep their own state: if Story re-rendered, <Canvas> would re-render too, and
// R3F re-configuring the root unhooks drei's scroll listener (the page would stop moving).
function StoryDots() {
  const [page, setPage] = useState(0);
  useEffect(() => {
    const on = (e: Event) => setPage((e as CustomEvent<number>).detail);
    window.addEventListener("ss:story-page", on);
    return () => window.removeEventListener("ss:story-page", on);
  }, []);
  const goto = (p: number) => window.dispatchEvent(new CustomEvent("ss:story-goto", { detail: p }));
  return (
    <nav className="story-dots" aria-label="Story scenes">
      {SCENE_NAMES.map((n, i) => (
        <button key={n} className={`sdot-btn ${i === page ? "on" : ""}`} onClick={() => goto(i)} title={n}>
          <i /><span className="mono">{n}</span>
        </button>
      ))}
      <div className="mono small dim story-keys">↑ ↓ or swipe: one scene per step</div>
    </nav>
  );
}

export function Story() {
  return (
    <div className="story">
      <StoryDots />
      <Canvas dpr={MAX_DPR} camera={{ fov: 32, position: [0, 2.2, 14] }} gl={{ antialias: false, stencil: false }}>
        <AutoDpr />
        <fog attach="fog" args={[FOG, 26, 120]} />
        <SkyDome top="#0a1230" mid="#3a2b5e" horizon="#ff8d5c" />
        <Stars count={350} />
        <hemisphereLight args={["#8b9bea", "#3a2436", 0.55]} />
        <directionalLight position={[30, 7, -18]} intensity={1.5} color="#ffb184" />
        <directionalLight position={[-8, 6, 10]} intensity={0.55} color="#aebcff" />
        <ScrollControls pages={PAGES} damping={0.1}>
          <Snap />
          <Rig />
          <Ground />
          <Skyline line={{ x0: -80, x1: SPACING * 4 + 80, z: -85 }} count={120} color="#1b1530" seed={3} dim={0.45} />
          {/* 3D text loads its font asynchronously (it "suspends"): keep that away from ScrollControls,
              or its scroll listener gets unhooked and the page stops scrolling */}
          <Suspense fallback={null}>
            <MeterScene />
            <PacketBytes />
            <Rings />
            <Witness />
          </Suspense>
          <Sparkles count={160} scale={[SPACING * 5, 10, 16]} position={[SPACING * 2, 4, 0]} size={2}
                    speed={0.25} color="#ffd9b0" opacity={0.5} />
          <Scroll html style={{ width: "100%" }}>
            <Overlay />
          </Scroll>
        </ScrollControls>
        <EffectComposer multisampling={2}>
          <Bloom mipmapBlur luminanceThreshold={1.05} intensity={0.85} radius={0.6} />
          <Vignette offset={0.3} darkness={0.55} />
        </EffectComposer>
      </Canvas>
    </div>
  );
}

// ---------------------------------------------------------------- camera glides from scene to scene
function Rig() {
  const scroll = useScroll();
  const target = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, pointer }, dt) => {
    // look a little LEFT of each object so it sits on the right, next to the headline
    const shift = camera instanceof THREE.PerspectiveCamera && camera.aspect > 1.2 ? 2.4 : 0;
    // hold on each scene for the first 35% of its page (its animation plays), then glide to the next
    const seg = scroll.offset * (PAGES - 1);
    const p = Math.min(PAGES - 1, Math.floor(seg)), f = seg - p;
    const u = f < 0.35 ? 0 : (f - 0.35) / 0.65;
    const from = SCENE_AT[p], to = SCENE_AT[Math.min(PAGES - 1, p + 1)];
    const x = (from + (to - from) * u * u * (3 - 2 * u)) * SPACING - shift;
    target.set(x + pointer.x * 0.8, 2.2 + pointer.y * 0.4, 14);
    camera.position.lerp(target, 1 - Math.pow(0.001, dt));
    camera.lookAt(x, 1.2, 0);
  });
  return null;
}

function Ground() {
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2} position={[SPACING * 2, -1.4, -10]}>
        <planeGeometry args={[320, 120]} />
        <meshStandardMaterial color="#231d2e" roughness={0.95} />
      </mesh>
      {/* the street in front of everything */}
      <mesh rotation-x={-Math.PI / 2} position={[SPACING * 2, -1.39, 3.2]}>
        <planeGeometry args={[320, 3.4]} />
        <meshStandardMaterial color="#17141d" roughness={0.9} />
      </mesh>
      <Dashes />
    </group>
  );
}

/** 70 road dashes in ONE draw call (instancing) instead of 70. */
function Dashes() {
  const ref = useRef<THREE.InstancedMesh>(null!);
  useEffect(() => {
    const o = new THREE.Object3D();
    for (let i = 0; i < 70; i++) {
      o.position.set(-20 + i * 2.2, -1.38, 3.2);
      o.rotation.set(-Math.PI / 2, 0, 0);
      o.updateMatrix();
      ref.current.setMatrixAt(i, o.matrix);
    }
    ref.current.instanceMatrix.needsUpdate = true;
  }, []);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, 70]} frustumCulled={false}>
      <planeGeometry args={[1, 0.08]} />
      <meshBasicMaterial color="#8a7f70" />
    </instancedMesh>
  );
}

// ---------------------------------------------------------------- one swipe / one arrow = one scene
// Free scrolling made the camera crawl between scenes. Snap: each wheel flick, swipe or key press
// moves exactly one scene, smoothly, and the dots show where you are.
function Snap() {
  const scroll = useScroll();
  useEffect(() => {
    const el = scroll.el;
    let page = 0, lockUntil = 0, touchY = 0;
    const pageH = () => (el.scrollHeight - el.clientHeight) / (PAGES - 1);
    const tell = () => window.dispatchEvent(new CustomEvent("ss:story-page", { detail: page }));
    const go = (p: number) => {
      page = Math.max(0, Math.min(PAGES - 1, p));
      lockUntil = performance.now() + 650;
      el.scrollTo({ top: page * pageH(), behavior: "smooth" });
      tell();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (performance.now() < lockUntil || Math.abs(e.deltaY) < 4) return;
      go(page + Math.sign(e.deltaY));
    };
    const onKey = (e: KeyboardEvent) => {
      if (["ArrowDown", "PageDown", " ", "ArrowRight"].includes(e.key)) { e.preventDefault(); go(page + 1); }
      else if (["ArrowUp", "PageUp", "ArrowLeft"].includes(e.key)) { e.preventDefault(); go(page - 1); }
      else if (e.key === "Home") go(0);
      else if (e.key === "End") go(PAGES - 1);
    };
    const onTouchStart = (e: TouchEvent) => { touchY = e.touches[0].clientY; };
    const onTouchMove = (e: TouchEvent) => e.preventDefault();
    const onTouchEnd = (e: TouchEvent) => {
      const dy = touchY - e.changedTouches[0].clientY;
      if (Math.abs(dy) > 40) go(page + Math.sign(dy));
    };
    const onGoto = (e: Event) => go((e as CustomEvent<number>).detail);
    // dragging the scrollbar still works: settle on the nearest scene
    const onScroll = () => {
      if (performance.now() < lockUntil) return;
      const p = Math.round(el.scrollTop / pageH());
      if (p !== page) { page = p; tell(); }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("ss:story-goto", onGoto);
    tell();
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("scroll", onScroll);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("ss:story-goto", onGoto);
    };
  }, [scroll.el]);
  return null;
}

// ---------------------------------------------------------------- scene 1 · the smart meter on a wall
// A typical Bengaluru independent house: 2 floors, flat roof with a parapet and the black water tank,
// sunshades (chajjas) over the windows, a wooden door, a porch lamp, a compound wall. The meter hangs
// on the front wall beside the door, where Indian meters actually sit.
const FRONT = -0.575;                    // z of the front wall (the meter board is mounted on it)
const WALL = "#a58c72", WALL_SIDE = "#7e6a57", TRIM = "#d8c7ae";

function Win({ x, y, w = 1.3, h = 1.4, lit = true }: { x: number; y: number; w?: number; h?: number; lit?: boolean }) {
  return (
    <group position={[x, y, FRONT]}>
      <mesh position-z={0.02}><boxGeometry args={[w + 0.16, h + 0.16, 0.06]} /><meshStandardMaterial color="#4a3a2c" /></mesh>
      <mesh position-z={0.055}><planeGeometry args={[w, h]} />
        <meshBasicMaterial color={lit ? glow("#ffbf73", 1.2) : new THREE.Color("#1d1a22")} toneMapped={false} /></mesh>
      <mesh position-z={0.06}><boxGeometry args={[0.05, h, 0.02]} /><meshStandardMaterial color="#4a3a2c" /></mesh>
      <mesh position-z={0.06}><boxGeometry args={[w, 0.05, 0.02]} /><meshStandardMaterial color="#4a3a2c" /></mesh>
      {/* grill bars, like every Indian window */}
      {[-0.32, 0.32].map((k) => (
        <mesh key={k} position={[k * w, 0, 0.07]}><boxGeometry args={[0.025, h, 0.02]} /><meshStandardMaterial color="#2a2a2e" /></mesh>
      ))}
      {/* chajja: concrete sunshade over the window */}
      <mesh position={[0, h / 2 + 0.2, 0.3]}><boxGeometry args={[w + 0.6, 0.1, 0.62]} /><meshStandardMaterial color={TRIM} roughness={0.9} /></mesh>
    </group>
  );
}

function MeterScene() {
  const X0 = -1.9, X1 = 7.5, D = 5, H = 6.2, BASE = -1.4;
  const cx = (X0 + X1) / 2, W = X1 - X0;
  return (
    <group>
      {/* the house body: a real box with depth, so its corner and side wall read as a building */}
      <mesh position={[cx, BASE + H / 2, FRONT - D / 2]}>
        <boxGeometry args={[W, H, D]} />
        <meshStandardMaterial color={WALL} roughness={0.9} />
      </mesh>
      {/* darker side wall (in shadow) so the corner is obvious */}
      <mesh position={[X0 - 0.002, BASE + H / 2, FRONT - D / 2]} rotation-y={-Math.PI / 2}>
        <planeGeometry args={[D, H]} /><meshStandardMaterial color={WALL_SIDE} roughness={0.95} />
      </mesh>
      {/* plinth, floor band between the storeys, parapet on the roof */}
      <mesh position={[cx, BASE + 0.18, FRONT + 0.06]}><boxGeometry args={[W + 0.2, 0.36, 0.25]} />
        <meshStandardMaterial color="#6f6052" roughness={0.95} /></mesh>
      <mesh position={[cx, BASE + 3.05, FRONT + 0.08]}><boxGeometry args={[W + 0.3, 0.16, 0.3]} />
        <meshStandardMaterial color={TRIM} roughness={0.9} /></mesh>
      <mesh position={[cx, BASE + H + 0.3, FRONT - 0.1]}><boxGeometry args={[W + 0.2, 0.6, 0.2]} />
        <meshStandardMaterial color={TRIM} roughness={0.9} /></mesh>
      <mesh position={[X0 + 0.1, BASE + H + 0.3, FRONT - D / 2]}><boxGeometry args={[0.2, 0.6, D]} />
        <meshStandardMaterial color={TRIM} roughness={0.9} /></mesh>
      {/* the black water tank on the roof, on its little stand */}
      <group position={[0.6, BASE + H, FRONT - 2.2]}>
        <mesh position-y={0.25}><boxGeometry args={[1.5, 0.5, 1.5]} /><meshStandardMaterial color="#8f8576" /></mesh>
        <mesh position-y={1.15}><cylinderGeometry args={[0.65, 0.7, 1.3, 20]} /><meshStandardMaterial color="#17181b" roughness={0.6} /></mesh>
        <mesh position-y={1.85}><cylinderGeometry args={[0.25, 0.4, 0.15, 16]} /><meshStandardMaterial color="#17181b" /></mesh>
      </group>
      {/* windows: one up, one down; the door beside the meter */}
      <Win x={0.6} y={BASE + 4.6} />
      <Win x={4.6} y={BASE + 4.6} w={1.8} />
      <Win x={5.2} y={BASE + 1.6} lit={false} />
      <group position={[2.55, BASE + 1.2, FRONT]}>
        <mesh position-z={0.02}><boxGeometry args={[1.25, 2.45, 0.06]} /><meshStandardMaterial color="#d9c8ad" /></mesh>
        <mesh position-z={0.06}><boxGeometry args={[1.05, 2.3, 0.05]} /><meshStandardMaterial color="#5a3a24" roughness={0.6} /></mesh>
        {[0.5, -0.4].map((y) => (
          <mesh key={y} position={[0, y, 0.09]}><boxGeometry args={[0.8, 0.7, 0.02]} /><meshStandardMaterial color="#4c311f" roughness={0.6} /></mesh>
        ))}
        <mesh position={[0.38, -0.05, 0.11]}><sphereGeometry args={[0.04, 10, 10]} /><meshStandardMaterial color="#c9a14a" metalness={0.8} /></mesh>
        <mesh position={[0, 1.45, 0.3]}><boxGeometry args={[1.6, 0.08, 0.6]} /><meshStandardMaterial color={TRIM} /></mesh>
      </group>
      {/* porch lamp beside the door, lighting the meter */}
      <group position={[3.55, BASE + 2.35, FRONT]}>
        <mesh position-z={0.12}><boxGeometry args={[0.06, 0.06, 0.28]} /><meshStandardMaterial color="#2c2c2c" /></mesh>
        <mesh position={[0, -0.12, 0.26]}><sphereGeometry args={[0.12, 16, 16]} />
          <meshBasicMaterial color={glow("#ffd08a", 3)} toneMapped={false} /></mesh>
        <pointLight position={[0, -0.3, 0.6]} intensity={7} distance={7} decay={1.5} color="#ffbb70" />
      </group>
      {/* compound wall + gate pillar along the pavement */}
      <mesh position={[X0 - 4.5, BASE + 0.45, 0.6]}><boxGeometry args={[9, 0.9, 0.22]} />
        <meshStandardMaterial color="#5e5248" roughness={0.95} /></mesh>
      <mesh position={[X0 - 0.2, BASE + 0.65, 0.6]}><boxGeometry args={[0.4, 1.3, 0.4]} />
        <meshStandardMaterial color={TRIM} roughness={0.9} /></mesh>
      <StreetLamp position={[6.4, -1.4, 2]} rotation={Math.PI} light />
      <SmartMeter />
    </group>
  );
}

function SmartMeter() {
  const scroll = useScroll();
  const layer = useFixedLayer();
  const body = useRef<THREE.Group>(null!);
  const cover = useRef<THREE.Group>(null!);
  const led = useRef<THREE.MeshBasicMaterial>(null!);
  const chip = useRef<THREE.MeshBasicMaterial>(null!);
  const wave = useRef<THREE.Mesh>(null!);
  const waveMat = useRef<THREE.MeshBasicMaterial>(null!);
  const [kwh, setKwh] = useState(4217.6);
  const [wiped, setWiped] = useState(false);
  const opened = useRef(0);
  useEffect(() => {
    const id = setInterval(() => setKwh((k) => k + 0.1), 900);
    return () => clearInterval(id);
  }, []);
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    // on page 1 the cover opens SLOWLY (about 3 s, by the clock, not by the scroll), so it can be explained
    const want = scroll.offset > pg(0.6) && scroll.offset < pg(1.6) ? 1 : scroll.offset >= pg(1.6) ? opened.current : 0;
    opened.current += Math.sign(want - opened.current) * Math.min(Math.abs(want - opened.current), dt / 3);
    const open = opened.current;
    cover.current.rotation.x = open * 1.45;
    body.current.rotation.y = -0.32 + Math.sin(t * 0.4) * 0.05 + open * 0.2;
    led.current.color.copy(Math.sin(t * 9) > 0.6 ? glow("#ff3030", 3.2) : glow("#5a1010", 1));
    const isWiped = open > 0.8;
    if (isWiped !== wiped) setWiped(isWiped);
    chip.current.color.copy(isWiped ? glow("#ff4d5e", 1.6 + Math.sin(t * 8) * 0.4) : glow("#5ce1ff", 1.2 + open * 1.6));
    const w = (t % 3) / 3;                                   // radio pulse every 3 s
    wave.current.scale.setScalar(0.2 + w * 2.2);
    waveMat.current.opacity = (1 - w) * 0.8;
  });
  const BW = 1.5, BH = 2.2, BD = 0.55, front = BD / 2;
  return (
    <group position={[0.3, 0.7, -0.15]}>
      {/* meter board behind it */}
      <mesh position={[0, -0.15, -0.36]}><boxGeometry args={[2.1, 3.3, 0.06]} />
        <meshStandardMaterial color="#5d6168" metalness={0.4} roughness={0.6} /></mesh>
      <group ref={body}>
        <RoundedBox args={[BW, BH, BD]} radius={0.09} smoothness={4}>
          <meshStandardMaterial color="#eceae4" roughness={0.45} />
        </RoundedBox>
        {/* display window */}
        <mesh position={[0, 0.5, front + 0.005]}><planeGeometry args={[1.18, 0.78]} />
          <meshStandardMaterial color="#2a2f35" roughness={0.4} /></mesh>
        <mesh position={[0, 0.55, front + 0.01]}><planeGeometry args={[1.02, 0.42]} />
          <meshBasicMaterial color={glow("#b9e6a8", 0.9)} toneMapped={false} /></mesh>
        <Text font={FONT_MONO} fontSize={0.21} position={[-0.04, 0.56, front + 0.015]} color="#13240f"
              anchorX="center" anchorY="middle" letterSpacing={0.04}>
          {kwh.toFixed(1).padStart(7, "0")}
        </Text>
        <Text font={FONT_MONO} fontSize={0.075} position={[0.41, 0.4, front + 0.015]} color="#13240f" anchorX="center">kWh</Text>
        <Text font={FONT_MONO} fontSize={0.06} position={[0, 0.2, front + 0.012]} color="#c9d1d8" anchorX="center">
          {"◂ 230 V · 10–60 A · CLASS 1.0 ▸"}
        </Text>
        {/* impulse LED + optical port */}
        <mesh position={[0.42, -0.02, front + 0.01]}><circleGeometry args={[0.045, 16]} />
          <meshBasicMaterial ref={led} toneMapped={false} /></mesh>
        <Text font={FONT_MONO} fontSize={0.05} position={[0.42, -0.11, front + 0.012]} color="#5b6168" anchorX="center">imp/kWh</Text>
        <mesh position={[-0.42, -0.02, front + 0.01]}><ringGeometry args={[0.05, 0.08, 20]} />
          <meshBasicMaterial color="#3b4047" /></mesh>
        {/* nameplate + barcode */}
        <Text font={FONT_MONO} fontSize={0.075} position={[-0.02, -0.24, front + 0.012]} color="#3b4047" anchorX="center">
          SMART METER · 1φ
        </Text>
        {Array.from({ length: 14 }, (_, i) => (
          <mesh key={i} position={[-0.3 + i * 0.045, -0.38, front + 0.012]}>
            <planeGeometry args={[i % 3 ? 0.014 : 0.026, 0.1]} /><meshBasicMaterial color="#25292e" />
          </mesh>
        ))}
        {/* antenna stub + radio pulse (RF mesh) */}
        <mesh position={[0.55, BH / 2 + 0.16, 0]}><cylinderGeometry args={[0.025, 0.035, 0.32, 8]} />
          <meshStandardMaterial color="#30343a" /></mesh>
        <mesh ref={wave} position={[0.55, BH / 2 + 0.34, 0]} rotation-x={Math.PI / 2}>
          <torusGeometry args={[0.3, 0.012, 6, 40]} />
          <meshBasicMaterial ref={waveMat} color={glow("#5ce1ff", 2)} toneMapped={false} transparent />
        </mesh>
        {/* inside, behind the terminal cover: the secure chip on its board */}
        <mesh position={[0, -0.78, front - 0.04]}><planeGeometry args={[1.3, 0.5]} />
          <meshStandardMaterial color="#13361f" roughness={0.6} /></mesh>
        <mesh position={[0, -0.78, front - 0.02]}><boxGeometry args={[0.36, 0.26, 0.04]} />
          <meshBasicMaterial ref={chip} toneMapped={false} /></mesh>
        <Text font={FONT_MONO} fontSize={0.075} position={[0, -0.78, front + 0.005]} color="#06121a" anchorX="center" anchorY="middle">
          {wiped ? "WIPED" : "KEY"}
        </Text>
        {/* terminal cover (hinged at its bottom edge) with screws and the wire seal */}
        <group ref={cover} position={[0, -BH / 2 + 0.02, front + 0.02]}>
          <mesh position={[0, 0.3, 0.02]}><boxGeometry args={[BW - 0.04, 0.6, 0.06]} />
            <meshStandardMaterial color="#dddad2" roughness={0.5} /></mesh>
          {[-0.5, 0.5].map((x) => (
            <mesh key={x} position={[x, 0.32, 0.06]} rotation-x={Math.PI / 2}>
              <cylinderGeometry args={[0.045, 0.045, 0.02, 14]} /><meshStandardMaterial color="#9aa1a8" metalness={0.8} />
            </mesh>
          ))}
          <mesh position={[0.5, 0.18, 0.07]}><torusGeometry args={[0.07, 0.008, 6, 20]} />
            <meshStandardMaterial color="#b0262a" /></mesh>
          <mesh position={[0.5, 0.08, 0.07]} rotation-x={Math.PI / 2}><cylinderGeometry args={[0.04, 0.04, 0.025, 12]} />
            <meshStandardMaterial color="#8d8f93" metalness={0.7} /></mesh>
        </group>
        {/* cables down into the wall */}
        {[-0.35, 0, 0.35].map((x, i) => (
          <mesh key={x} position={[x, -BH / 2 - 0.5, -0.05]}>
            <cylinderGeometry args={[0.04, 0.04, 1.0, 8]} />
            <meshStandardMaterial color={i === 1 ? "#a3241f" : "#1b1c1f"} roughness={0.6} />
          </mesh>
        ))}
      </group>
      <Html position={[1.0, 1.25, 0]} portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }} distanceFactor={9}>
        <AnnoBody title="Smart meter" text={"mains powered · cheap chip\nsends its total every 15 min"} />
      </Html>
      <Html position={[1.0, -0.55, 0.3]} portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }} distanceFactor={9}>
        <AnnoBody accent={!wiped} warm={wiped} title={wiped ? "Cover opened → key wiped" : "Secret key"}
                  text={wiped ? "tamper switch fires, last ALARM sent\na stolen meter holds nothing to copy"
                              : "its own key, derived per device\nchanges itself every 96 messages"} />
      </Html>
    </group>
  );
}

// ---------------------------------------------------------------- scene 2 · 16 bytes
const BYTES = ["01", "00", "00", "11", "00", "00", "03", "A2", "9F", "3C", "E1", "07", "B4", "6D", "22", "F0"];

function PacketBytes() {
  const scroll = useScroll();
  const group = useRef<THREE.Group>(null!);
  const seeds = useMemo(() => Array.from({ length: 16 }, (_, i) => new THREE.Vector3(
    -4 + Math.sin(i * 7.1) * 2, Math.cos(i * 3.3) * 2 + 2, Math.sin(i * 1.7) * 3)), []);
  const built = useRef(0);
  useFrame(({ clock }, dt) => {
    // scattered on "Why not HTTPS", assembles on "16 bytes" (about 1.2 s), stays on "Secret key"
    const want = scroll.offset > pg(2.6) ? 1 : 0;
    built.current += Math.sign(want - built.current) * Math.min(Math.abs(want - built.current), dt / 1.2);
    const k = built.current;
    const e = 1 - Math.pow(1 - k, 3);
    group.current.children.forEach((c, i) => {
      if (i >= 16) return;
      const home = new THREE.Vector3((i - 7.5) * 0.37 + (i >= 8 ? 0.1 : 0) + (i >= 12 ? 0.1 : 0), 2.0, 0);
      c.position.lerpVectors(seeds[i], home, e);
      c.rotation.set((1 - e) * i, (1 - e) * i * 0.7 + Math.sin(clock.elapsedTime + i) * 0.04, 0);
    });
  });
  return (
    <group ref={group} position={[SPACING + 0.5, 0, 0]}>
      {BYTES.map((b, i) => (
        <group key={i}>
          <mesh>
            <boxGeometry args={[0.32, 0.32, 0.32]} />
            {i < 8 ? <meshBasicMaterial color={glow("#eef2f7", 1.0)} />
                   : <meshBasicMaterial color={i < 12 ? glow("#5ce1ff", 1.6) : glow("#f47230", 1.6)} toneMapped={false} />}
          </mesh>
          <Text font={FONT_MONO} fontSize={0.13} position={[0, 0, 0.165]} color={i < 8 ? "#1b2330" : "#081018"}
                anchorX="center" anchorY="middle">{b}</Text>
        </group>
      ))}
    </group>
  );
}

// ---------------------------------------------------------------- scene 3 · the ward gateway's 7 checks
const CHECKS = ["Format", "Known meter", "Not blocked", "Rate limit", "Not a replay", "Seal (crypto)", "Makes sense"];

function Rings() {
  const scroll = useScroll();
  const good = useRef<THREE.Mesh>(null!);
  const bad = useRef<THREE.Mesh>(null!);
  const mats = useRef<THREE.MeshBasicMaterial[]>([]);
  const layer = useFixedLayer();
  useFrame(({ clock }) => {
    const k = scroll.range(pg(4.6), pg(0.6));
    const t = (clock.elapsedTime * 0.45) % 1;
    const span = 7 * 1.1;
    good.current.position.x = -span / 2 - 0.8 + (span + 1.6) * ((t + k * 0.3) % 1);
    const tb = (clock.elapsedTime * 0.45 + 0.5) % 1;
    const stopX = (5 - 3) * 1.1;                          // ring index 5 = check 6 (the seal): the fake dies here
    bad.current.position.x = Math.min(-span / 2 - 0.8 + (span + 1.6) * tb, stopX);
    bad.current.scale.setScalar(bad.current.position.x >= stopX - 0.01 ? 0.32 + Math.sin(clock.elapsedTime * 20) * 0.08 : 0.24);
    mats.current.forEach((m, i) => {
      const hit = i === 5 && bad.current.position.x >= stopX - 0.01;
      m.color.copy(hit ? glow("#ff4d5e", 2.4) : glow("#5ce1ff", 0.9 + 0.12 * i));
    });
  });
  return (
    <group position={[SPACING * 2 - 0.4, 0, 0]}>
      <GatewayTower position={[3.6, -1.4, -3.2]} scale={0.5} rings={false} />
      <group position-y={1.2}>
        {CHECKS.map((name, i) => (
          <group key={name} position={[(i - 3) * 1.1, 0, 0]}>
            <mesh rotation-y={Math.PI / 2}>
              <torusGeometry args={[1.1, 0.05, 10, 80]} />
              <meshBasicMaterial ref={(m) => { if (m) mats.current[i] = m; }} toneMapped={false} />
            </mesh>
            <Html position={[0, -1.75, 0]} center portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }}>
              <div className="ring-label mono"><b>{i + 1}</b> {name}</div>
            </Html>
          </group>
        ))}
        <mesh ref={good}><sphereGeometry args={[0.22, 20, 20]} /><meshBasicMaterial color={glow("#5ce1ff", 3)} toneMapped={false} /></mesh>
        <mesh ref={bad}><sphereGeometry args={[1, 20, 20]} /><meshBasicMaterial color={glow("#ff4d5e", 3)} toneMapped={false} /></mesh>
        <Anno position={[-3.6, 2.6, 0]} title="Ward gateway · one per ward" text={"cheapest check first: junk dies before any crypto\nthousands of messages / s on one laptop core (see Proof)"} />
      </group>
    </group>
  );
}

// ---------------------------------------------------------------- scene 4 · transformer witness
const LIAR = 2;

function Witness() {
  const scroll = useScroll();
  const band = useRef<THREE.MeshBasicMaterial>(null!);
  const gap = useRef<THREE.Mesh>(null!);
  const beam = useRef<THREE.Mesh>(null!);
  const ring = useRef<THREE.Mesh>(null!);
  useFrame(({ clock }) => {
    const k = scroll.range(pg(5.7), pg(0.4));          // the gap opens as the camera arrives on page 6
    const t = clock.elapsedTime;
    band.current.color.copy(glow("#ff4d5e", 0.6 + k * 2.6 * (0.7 + 0.3 * Math.sin(t * 5))));
    gap.current.scale.y = Math.max(0.001, k);
    gap.current.position.y = 1.4 + k / 2;
    beam.current.scale.y = Math.max(0.001, k);
    beam.current.position.y = 0.6 + (3 * k) / 2;
    const m = ring.current.material as THREE.MeshBasicMaterial;
    m.color.copy(k > 0.5 ? glow("#ff4d5e", 1 + Math.abs(Math.sin(t * 4))) : glow("#5ce1ff", 1.4));
  });
  const houses = useMemo(() => {
    const out: { pos: THREE.Vector3; rot: number; size: [number, number, number]; flat: boolean; wall: string }[] = [];
    const arc = (n: number, r: number, inner: boolean) => {
      for (let i = 0; i < n; i++) {
        const a = Math.PI + 0.42 + (i / (n - 1)) * (Math.PI - 0.84);
        const pos = new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r * 0.75);
        out.push({ pos, rot: Math.atan2(-Math.cos(a), -Math.sin(a)),
                   size: inner ? [0.62, 0.55, 0.6] : [0.7, 0.85 + (i % 3) * 0.25, 0.65], flat: !inner,
                   wall: WALL_COLORS[(i * 3 + (inner ? 0 : 2)) % WALL_COLORS.length] });
      }
    };
    arc(7, 2.7, true);
    arc(8, 4.1, false);
    return out;
  }, []);
  const top = new THREE.Vector3(0, 5.1 * 0.62, 0);
  return (
    <group position={[SPACING * 3 + 0.6, -1.4, -1]} scale={0.95}>
      <PoleTransformer scale={0.62} ringRef={ring} />
      {houses.map((h, i) => (
        <group key={i}>
          <HouseProp position={[h.pos.x, 0, h.pos.z]} rotation={h.rot} size={h.size} flat={h.flat} wall={h.wall}
                     band={i === LIAR ? glow("#ff4d5e", 1) : glow("#5ce1ff", 1.1)}
                     bandRef={i === LIAR ? band : undefined} />
          <Line points={sag(top, new THREE.Vector3(h.pos.x, h.size[1] - 0.05, h.pos.z))} color="#20242b" lineWidth={1} />
        </group>
      ))}
      <mesh ref={beam} position={[houses[LIAR].pos.x, 0.6, houses[LIAR].pos.z]}>
        <cylinderGeometry args={[0.04, 0.04, 3, 8]} />
        <meshBasicMaterial color={glow("#ff4d5e", 2.4)} toneMapped={false} transparent opacity={0.85} />
      </mesh>
      {/* the witness gauge: energy SENT by the transformer vs energy the houses REPORTED */}
      <group position={[2.3, 0, 1.9]} scale={0.85}>
        <mesh position={[0, 1.2, 0]}><boxGeometry args={[0.3, 2.4, 0.3]} />
          <meshBasicMaterial color={glow("#257de0", 1.6)} toneMapped={false} /></mesh>
        <mesh position={[0.42, 0.7, 0]}><boxGeometry args={[0.3, 1.4, 0.3]} />
          <meshBasicMaterial color={glow("#5ce1ff", 1.5)} toneMapped={false} /></mesh>
        <mesh ref={gap} position={[0.42, 1.4, 0]}><boxGeometry args={[0.32, 1.0, 0.32]} />
          <meshBasicMaterial color={glow("#ff4d5e", 2.2)} toneMapped={false} /></mesh>
        <Text font={FONT_MONO} fontSize={0.13} position={[0, -0.18, 0.2]} color="#9cc7ff" anchorX="center">SENT</Text>
        <Text font={FONT_MONO} fontSize={0.13} position={[0.5, -0.38, 0.2]} color="#a6f0ff" anchorX="center">REPORTED</Text>
      </group>
      <Anno position={[-0.5, 4.3, 0]} title="Transformer = witness" text={"energy SENT vs energy the houses REPORT\nthe gap points at the liar, hour after hour"} />
      <Anno position={[-3.9, 3.3, 0]} title="Meter #17 · valid key" text={"every seal genuine · every token fresh\nstays below its own usual → named → blocked"} warm />
    </group>
  );
}

function sag(a: THREE.Vector3, b: THREE.Vector3): THREE.Vector3[] {
  const mid = a.clone().lerp(b, 0.5);
  mid.y -= 0.3;
  return new THREE.QuadraticBezierCurve3(a, mid, b).getPoints(10);
}

// ---------------------------------------------------------------- 3D annotation
/** Html labels must live in the canvas's FIXED wrapper. Inside ScrollControls drei would
 *  otherwise mount them in the scroll container, and they would scroll away with the text. */
function useFixedLayer() {
  const gl = useThree((s) => s.gl);
  return useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
}

function AnnoBody({ title, text, accent, warm }: { title: string; text: string; accent?: boolean; warm?: boolean }) {
  return (
    <div className={`anno ${accent ? "accent" : ""} ${warm ? "warm" : ""}`}>
      <div className="anno-line" />
      <div className="anno-title mono">{title}</div>
      <div className="anno-text mono">{text}</div>
    </div>
  );
}

function Anno({ position, ...rest }: { position: [number, number, number]; title: string; text: string; accent?: boolean; warm?: boolean }) {
  const layer = useFixedLayer();
  return (
    <Html position={position} portal={layer} zIndexRange={[6, 0]} style={{ pointerEvents: "none" }} distanceFactor={9}>
      <AnnoBody {...rest} />
    </Html>
  );
}

// ---------------------------------------------------------------- scroll text
interface Design { header_bytes: number; nonce_bytes: number; tag_bytes: Record<string, number>; key_bytes: number; epoch_messages: number; save_every: number; replay_window: number }
interface Sizes { design: string; bytes_per_reading: number; gb_per_day_1crore: number }
interface MsgSize { message: string; payload_bytes: number; seal_bytes: number; total_bytes: number }
interface BenchLite { summary: { bytes_vs_other_designs: Sizes[]; bytes_per_message?: MsgSize[]; gateway_speed: { seal_check_microseconds: number; microseconds_per_message: number } } }

/** Numbers on the story pages come from the code (/final) and the measurements (/bench), never typed in. */
function useNumbers() {
  const [d, setD] = useState<Design | null>(null);
  const [b, setB] = useState<BenchLite | null>(null);
  useEffect(() => {
    prefetch<{ design: Design }>("/final").then((f) => setD(f.design)).catch(() => {});
    prefetch<BenchLite>("/bench").then(setB).catch(() => {});
  }, []);
  return { d, b };
}

function Card({ t, children, tone }: { t: string; children: React.ReactNode; tone?: string }) {
  return (
    <div className={`scard ${tone ?? ""}`}>
      <div className="scard-t mono">{t}</div>
      <div className="scard-b">{children}</div>
    </div>
  );
}

function ByteMap({ d }: { d: Design | null }) {
  const cells: { n: number; t: string; s: string; c: string }[] = [
    { n: 1, t: "ver", s: "version", c: "hdr" }, { n: 1, t: "class", s: "reading / alarm / command / ack", c: "hdr" },
    { n: 2, t: "meter id", s: "which meter", c: "hdr" }, { n: 4, t: "token", s: "message number, used once", c: "hdr" },
    { n: 4, t: "total", s: "kWh so far · LOCKED", c: "lock" }, { n: d?.tag_bytes.READING ?? 4, t: "seal", s: "proves nobody changed a bit", c: "seal" },
  ];
  return (
    <div className="bytemap">
      {cells.map((x) => (
        <div key={x.t} className={`bm ${x.c}`} style={{ flexGrow: x.n }}>
          <div className="bm-cells">{Array.from({ length: x.n }, (_, i) => <i key={i} />)}</div>
          <b className="mono">{x.t} · {x.n} B</b>
          <span>{x.s}</span>
        </div>
      ))}
      <div className="bm-legend mono">
        <span><i className="hdr" /> header {d?.header_bytes ?? 8} B: readable, but sealed (can't be changed)</span>
        <span><i className="lock" /> encrypted</span><span><i className="seal" /> seal</span>
      </div>
    </div>
  );
}

function HttpsBars({ b }: { b: BenchLite | null }) {
  const designs = b?.summary.bytes_vs_other_designs ?? [];
  const max = Math.max(1, ...designs.map((x) => x.bytes_per_reading));
  if (!designs.length) return <div className="mono small dim">Loading the measured sizes…</div>;
  return (
    <div className="sbars">
      {designs.map((x, i) => (
        <div key={x.design} className={`sbar ${i === 0 ? "ours" : ""}`}>
          <span className="mono">{x.design}</span>
          <span className="sbar-track"><i style={{ width: `${(x.bytes_per_reading / max) * 100}%` }} /></span>
          <b className="mono">{x.bytes_per_reading} B</b>
        </div>
      ))}
      <div className="mono small dim">Measured from the real packets · DTLS shown without its handshake</div>
    </div>
  );
}

const CHECK_COST = ["count the bytes", "look up a table", "look up a list", "8 tickets per meter, +1 every 5 min", "64 tick boxes per meter", "the only crypto", "a subtraction"];

function Overlay() {
  const setMode = useStore((s) => s.setMode);
  const { d, b } = useNumbers();
  const sizes = b?.summary.bytes_vs_other_designs;
  const ours = sizes?.[0], https = sizes?.find((x) => x.design.toLowerCase().includes("https"));
  const size = (m: string, dflt: number) => b?.summary.bytes_per_message?.find((x) => x.message === m)?.total_bytes ?? dflt;
  return (
    <div className="story-pages">
      <section className="spage">
        <div className="kicker mono">////// SilentShield · v2 · Team PARADOX · Bengaluru</div>
        <h1 className="display hero">Every meter<br />keeps a secret.</h1>
        <p className="mono lede">A city's smart meters, protected on a ₹-per-byte budget.<br />Scroll to follow one reading.</p>
        <div className="scroll-hint mono">Scroll, swipe or press ↓</div>
      </section>
      <section className="spage">
        <div className="kicker mono">////// 01 · The meter</div>
        <h2 className="display h2">Open the box.<br />The key is gone.</h2>
        <p className="mono lede">Under the cover sits a <b>tamper switch</b>. The moment the cover opens, the meter seals one last
          ALARM to the gateway, then wipes its secret keys. The gateway blocks that meter at once.<br />A stolen meter holds nothing to copy.</p>
      </section>
      <section className="spage">
        <div className="kicker mono">////// 02 · Sending it</div>
        <h2 className="display h2">Why not HTTPS?</h2>
        <HttpsBars b={b} />
        <p className="mono lede">HTTPS = TCP + TLS: a handshake with certificates before the first byte, then constant back-and-forth.
          A meter on a low-power radio wakes up, sends, and sleeps.<br />So we keep the <b>standard cipher</b> (AES-CCM) and drop the heavy envelope.
          {ours && https ? ` 1 crore meters: ${ours.gb_per_day_1crore} GB a day instead of ${https.gb_per_day_1crore}.` : ""}</p>
      </section>
      <section className="spage wide">
        <div className="kicker mono">////// 03 · The packet</div>
        <h2 className="display h2">A reading: {ours?.bytes_per_reading ?? 16} bytes.<br />Locked and sealed.</h2>
        <ByteMap d={d} />
        <div className="sgrid">
          <Card t="AES-CCM">A standard cipher (also inside TLS, DTLS and Zigbee). One pass locks the total <b>and</b> seals the whole message.</Card>
          <Card t={`Nonce · ${d?.nonce_bytes ?? 13} B · 0 B sent`}>A never-repeated number AES-CCM needs. Both sides build it from meter id + token + class, so it is never sent.</Card>
          <Card t="Seal sized by risk" tone="warm">Not a full 16 B seal on every message. Reading: {d?.tag_bytes.READING ?? 4} B seal, {size("READING", 16)} B message ({(d?.tag_bytes.READING ?? 4) * 8} bits: 1 guess in 4.3 billion, and guessing raises an alert). Alarm: {d?.tag_bytes.ALARM ?? 8} B seal, {size("ALARM", 20)} B. Acknowledgement: {d?.tag_bytes.ACK ?? 8} B seal, {size("ACK", 24)} B. ON/OFF command: full {d?.tag_bytes.COMMAND ?? 16} B seal, {size("COMMAND", 32)} B, the largest message.</Card>
          <Card t={`Key · ${d?.key_bytes ?? 32} B · 0 B sent`}>The key never travels. It lives only inside the meter and the gateway.</Card>
        </div>
      </section>
      <section className="spage wide">
        <div className="kicker mono">////// 04 · The secret key</div>
        <h2 className="display h2">One key per meter.<br />A new one every day.</h2>
        <div className="sgrid">
          <Card t="Its own key">Each meter's key is made from a master key + its meter id (HKDF). Steal one meter's key: you have one meter, not the city.</Card>
          <Card t={`New every ${d?.epoch_messages ?? 96} messages (1 day)`}>Meter and gateway both turn the key forward by themselves, and the old one is deleted. 0 extra messages. A key stolen today can't unlock yesterday.</Card>
          <Card t="A token number on every message">It only goes up and is used once. A replay or a copy is spotted at the gateway (it remembers the last {d?.replay_window ?? 64}).</Card>
          <Card t="Power cut?" tone="warm">The token lives in RAM, which a power cut wipes. Flash keeps a copy every {d?.save_every ?? 50} messages (≈2 writes a day, so flash doesn't wear out). After the cut: saved + {d?.save_every ?? 50}, saved at once. A number is <b>never reused</b>: that would break AES-CCM.</Card>
        </div>
      </section>
      <section className="spage">
        <div className="kicker mono">////// 05 · The ward gateway</div>
        <h2 className="display h2">Seven checks.<br />Cheapest first.</h2>
        <ol className="schecks mono">
          {CHECKS.map((c, i) => (
            <li key={c} className={i === 5 ? "crypto" : ""}><b>{i + 1}</b><span>{c}</span><em>{CHECK_COST[i]}{i === 5 && b ? ` · ${b.summary.gateway_speed.seal_check_microseconds} µs` : ""}</em></li>
          ))}
        </ol>
        <p className="mono lede">Junk dies before any crypto is spent. A fake dies at the seal, a replay at the token.<br />Every decision is written down with its reason.</p>
      </section>
      <section className="spage">
        <div className="kicker mono">////// 06 · The weak spot, closed</div>
        <h2 className="display h2">Suppose he<br />has the key.</h2>
        <p className="mono lede">Then every seal is genuine and all 7 checks say yes. <b>Crypto said yes.</b><br />But energy can't vanish: what the
          street's transformer sends = what the homes use + a little lost in the wires.</p>
        <div className="seq mono">
          <span>transformer sent <b>100 kWh</b></span><span>=</span><span>homes reported <b>80</b></span><span>+</span><span>wire loss <b>~4</b></span><span>+</span><span className="bad">missing <b>16</b></span>
        </div>
        <p className="mono lede"><b>Physics said no.</b> The gap says someone on this street is stealing; each home's own pattern says who. (Example numbers; the Demo shows real ones.)</p>
      </section>
      <section className="spage final">
        <div className="kicker mono">////// 07 · Live · Jayanagar · Koramangala · Indiranagar</div>
        <h2 className="display h2">180 homes. 12 transformers.<br />3 ward gateways. Watching.</h2>
        <button className="btn primary enter" onClick={() => setMode("control")}>Enter the control room →</button>
      </section>
    </div>
  );
}
