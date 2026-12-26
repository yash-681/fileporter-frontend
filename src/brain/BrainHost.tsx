// One shared 3D brain behind the whole window. Created once, kept for the life of the window.
// If 3D is not available the dark sky colour stays and the app works as normal.
import { useEffect, useRef } from "react";
import { useApp } from "../state/AppContext";
import { isOrganizePage } from "../lib/navigation";
import { zoomLevel } from "../lib/zoom";
import type { PageKey } from "../types";
import { createBrainStage } from "./brain-stage.js";
import type { BrainStage, BrainState, SceneName } from "./brain-stage";
import { brainBlocks, onBrainFeed } from "./feed";

const sceneFor = (page: PageKey, last: SceneName): SceneName => {
  if (page === "overview" || page === "review") return "clean";
  if (page === "apps") return "apps";
  if (isOrganizePage(page) || page === "rules" || page === "storage") return "org";
  if (page === "transfers" || page === "send" || page === "devices") return "send";
  if (page === "history") return "hist";
  return last; // Settings keeps whatever was behind it
};

/** The part of the window the text covers. The brain is centred in the rest. */
const textPad = () => {
  const z = zoomLevel();
  return { top: 64 * z, right: 0, bottom: 24 * z, left: Math.min(540 * z, window.innerWidth - 300) };
};

const now = (scene: SceneName): BrainState => ({ scene, ...brainBlocks() });

/** `show` puts one scene up whatever page is open (the setup screen). */
export function BrainHost({ show }: { show?: SceneName }) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<BrainStage | null>(null);
  const scene = useRef<SceneName>("clean");
  const { state } = useApp();
  scene.current = show ?? sceneFor(state.page, scene.current);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let dead = false;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const off = (window as { __FP_NO_BRAIN__?: boolean }).__FP_NO_BRAIN__ === true; // set by the e2e suite
    if (!reduce && !off) createBrainStage(el, { state: now(scene.current), pad: textPad() }).then((s) => {
      if (dead) { s.destroy(); return; }
      stage.current = s;
      // The page or the size may have changed while the 3D scene was loading.
      s.update(now(scene.current)); s.pad(textPad());
      if (document.hidden) s.stop();
    }).catch((e: unknown) => console.warn("3D brain unavailable", e));
    const move = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t.closest("main, .topnav, dialog, .modal, .settings-window")) stage.current?.pointerLeave();
      else stage.current?.pointerMove(e.clientX, e.clientY);
    };
    const click = (e: MouseEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.isConnected && !t.closest("main, .topnav, dialog, .modal")) stage.current?.ripple(e.clientX, e.clientY);
    };
    const leave = () => stage.current?.pointerLeave();
    const vis = () => (document.hidden ? stage.current?.stop() : stage.current?.start());
    const pad = () => stage.current?.pad(textPad());
    const unfeed = onBrainFeed(() => stage.current?.update(now(scene.current)));
    window.addEventListener("fp-zoom", pad);
    window.addEventListener("pointermove", move);
    window.addEventListener("click", click);
    document.addEventListener("mouseleave", leave);
    document.addEventListener("visibilitychange", vis);
    return () => {
      dead = true;
      unfeed();
      window.removeEventListener("fp-zoom", pad);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("click", click);
      document.removeEventListener("mouseleave", leave);
      document.removeEventListener("visibilitychange", vis);
      stage.current?.destroy(); stage.current = null;
    };
  }, []);

  useEffect(() => { stage.current?.update(now(scene.current)); }, [state.page, show]);

  return <div className="fp-brain" ref={host} aria-hidden="true" />;
}
