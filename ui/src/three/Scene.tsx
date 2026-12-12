// The canvas: a Bengaluru night, moonlight, and the glow (bloom) that makes meaning visible.
// No downloaded HDR maps or models: everything works offline on stage.

import { Canvas } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import { City } from "./City";
import { AutoDpr, MAX_DPR } from "./props";

// Performance: the effect composer draws the scene into its own buffer, so the canvas's own
// antialiasing is wasted work (off). Pixel density starts at 1.25 and drops to 1 if frames get slow.
export function Scene() {
  return (
    <Canvas
      className="scene"
      dpr={MAX_DPR}
      camera={{ fov: 38, near: 0.5, far: 900, position: [0, 140, 170] }}
      gl={{ antialias: false, powerPreference: "high-performance", stencil: false }}
    >
      <AutoDpr />
      <color attach="background" args={["#0b1028"]} />
      <fog attach="fog" args={["#141a3a", 95, 280]} />
      <ambientLight intensity={0.3} />
      <hemisphereLight args={["#aab8ff", "#1a1420", 0.75]} />
      <directionalLight position={[-40, 60, 30]} intensity={1.0} color="#d6e2ff" />
      <directionalLight position={[50, 14, -40]} intensity={0.45} color="#ffb184" />
      <City />
      <EffectComposer multisampling={2}>
        <Bloom mipmapBlur luminanceThreshold={1} luminanceSmoothing={0.2} intensity={1.15} radius={0.72} />
        <Vignette offset={0.25} darkness={0.75} />
      </EffectComposer>
    </Canvas>
  );
}
