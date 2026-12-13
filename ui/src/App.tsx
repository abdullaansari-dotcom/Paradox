import { AnimatePresence, motion } from "framer-motion";
import { lazy, Suspense, useEffect } from "react";
import { useStore } from "./store";
import { Inspector, LeftRail, RightRail, Toast, TopBar } from "./panels/ControlRoom";
import { AttackCard, SimStrip } from "./panels/SimStrip";
import { Proof } from "./panels/Proof";
import { DemoPage } from "./panels/Demo";
import { FinalSlide } from "./panels/Final";
import { EmergencyPage } from "./panels/Emergency";
import { WhatsNew } from "./panels/WhatsNew";
import { V3Lab } from "./panels/v3/V3Lab";
import { CaseFile, SkipSummary } from "./panels/Cases";
import { GodBanner, MapKey, Skipping } from "./panels/Overlays";

const Scene = lazy(() => import("./three/Scene").then((m) => ({ default: m.Scene })));
const Story = lazy(() => import("./story/Story").then((m) => ({ default: m.Story })));

export function App() {
  const mode = useStore((s) => s.mode);
  const ready = useStore((s) => s.ready);
  useEffect(() => {
    // Esc closes whatever is on top: card, proof, then the inspector
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const s = useStore.getState();
      if (s.card) s.closeCard();
      else if (s.caseOpen !== null) useStore.setState({ caseOpen: null });
      else if (s.skipped) useStore.setState({ skipped: null });
      else if (s.v3Open) s.setV3(false);
      else if (s.whatsNewOpen) s.setWhatsNew(false);
      else if (s.finalOpen) s.setFinal(false);
      else if (s.emergencyOpen) s.setEmergency(false);
      else if (s.demoOpen) window.dispatchEvent(new Event("ss:demo-back"));
      else if (s.proofOpen) s.setProof(false);
      else if (s.selected !== null) { s.select(null); window.dispatchEvent(new Event("ss:overview")); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className={`app mode-${mode}`}>
      <Suspense fallback={<Boot />}>
        <AnimatePresence mode="wait">
          {mode === "story" ? (
            <motion.div key="story" className="layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.8 }}>
              <Story />
            </motion.div>
          ) : (
            <motion.div key="control" className="layer" initial={{ opacity: 0, scale: 1.04 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }} transition={{ duration: 1.1 }}>
              {ready ? <Scene /> : <Boot />}
              <LeftRail />
              <RightRail />
              <Inspector />
              <MapKey />
              <GodBanner />
              <SimStrip />
            </motion.div>
          )}
        </AnimatePresence>
      </Suspense>
      <TopBar />
      <Toast />
      <AttackCard />
      <CaseFile />
      <SkipSummary />
      <Skipping />
      <DemoPage />
      <Proof />
      <FinalSlide />
      <EmergencyPage />
      <WhatsNew />
      <V3Lab />
    </div>
  );
}

function Boot() {
  return <div className="boot mono"><span className="dot packet" /> connecting to the gateway…</div>;
}
