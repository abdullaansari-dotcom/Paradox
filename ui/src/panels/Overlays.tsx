// Small overlays on the 3D city: map key, God-view banner, "skipping days" veil.

import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { useStore } from "../store";

export function MapKey() {
  const [open, setOpen] = useState(false);
  return (
    <div className={`mapkey panel ${open ? "" : "shut"}`}>
      <button className="label mk-head" onClick={() => setOpen(!open)}>Map key {open ? "▾" : "▸"}</button>
      {open && (
        <ul className="mk-list">
          <li><i className="mk win" /> Lit windows: power ON</li>
          <li><i className="mk dark" /> Dark windows: switched OFF</li>
          <li><i className="mk band ok" /> Roof band: meter trusted</li>
          <li><i className="mk band warn" /> Amber: suspect, inspector needed</li>
          <li><i className="mk band bad" /> Red: quarantined</li>
          <li><i className="mk pkt" /> Flying light: a sealed reading</li>
          <li><i className="mk pkt bad" /> Red flash: a message refused</li>
          <li><i className="mk tower" /> Tower: ward gateway (7 checks)</li>
        </ul>
      )}
    </div>
  );
}

export function GodBanner() {
  const god = useStore((s) => s.godView);
  const meters = useStore((s) => s.meters);
  if (!god) return null;
  const all = Object.values(meters);
  const thieves = all.filter((m) => m.role === "house" && (m.truth.hides ?? 0) > 0);
  const hooks = all.filter((m) => m.role === "transformer" && (m.truth.hook_kw ?? 0) > 0);
  const covers = all.filter((m) => m.truth.cover_open);
  const none = !thieves.length && !hooks.length && !covers.length;
  return (
    <div className="godbanner">
      <div className="label sim">Show the truth · audience only</div>
      <div className="gb-text">Showing what the guard cannot see.</div>
      {none ? (
        <div className="mono small">No hidden attacks right now. Click a building and press "Rig meter", "Open cover" or "Add illegal hook".</div>
      ) : (
        <div className="mono small gb-list">
          {thieves.length > 0 && <span><b className="bad">{thieves.length}</b> rigged meter{thieves.length > 1 ? "s" : ""} (red beam)</span>}
          {hooks.length > 0 && <span><b className="bad">{hooks.length}</b> illegal hook{hooks.length > 1 ? "s" : ""} (on the pole)</span>}
          {covers.length > 0 && <span><b className="bad">{covers.length}</b> open cover{covers.length > 1 ? "s" : ""}</span>}
        </div>
      )}
    </div>
  );
}

export function Skipping() {
  const days = useStore((s) => s.skipping);
  return (
    <AnimatePresence>
      {days > 0 && (
        <motion.div className="skipping" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
          <div className="panel sk-box">
            <span className="dot packet" /> Simulating {days} day{days > 1 ? "s" : ""} of city life ({days * 96 * 192} sealed readings)…
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
