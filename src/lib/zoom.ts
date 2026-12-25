// Interface size: Cmd or Ctrl with + and - makes everything bigger or smaller, with 0 goes back to normal.
// The size is a CSS variable used as `zoom` on the interface; the 3D brain keeps its own scale and is told to
// re-centre through the "fp-zoom" event.
const KEY = "fileporter.zoom";
/** The first and last steps are the limits: 80% to 150%. */
const STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.5];
const MIN = STEPS[0], MAX = STEPS[STEPS.length - 1];
/** The smallest interface, in its own pixels, that still fits without anything overlapping. */
const MIN_W = 720, MIN_H = 460;

let chosen = 1;

const cap = () => Math.max(1, Math.min(window.innerWidth / MIN_W, window.innerHeight / MIN_H));
/** The size in use: what was chosen, unless the window is too small for it. */
export const zoomLevel = () => Math.min(chosen, cap());

function apply() {
  document.documentElement.style.setProperty("--fp-zoom", String(zoomLevel()));
  window.dispatchEvent(new Event("fp-zoom"));
}

function change(dir: -1 | 0 | 1) {
  const now = zoomLevel();
  if (dir === 0) chosen = 1;
  else if (dir > 0) {
    if (now >= cap() - 0.001) return; // as big as this window allows; keep the size chosen for bigger windows
    chosen = Math.min(STEPS.find((s) => s > now + 0.001) ?? now, cap());
  }
  else chosen = [...STEPS].reverse().find((s) => s < now - 0.001) ?? now;
  try { localStorage.setItem(KEY, String(chosen)); } catch { /* the size just isn't remembered */ }
  apply();
}

export function installZoom() {
  try {
    const saved = Number(localStorage.getItem(KEY));
    if (saved > 0) chosen = Math.min(MAX, Math.max(MIN, saved));
  } catch { /* start at normal size */ }
  apply();
  window.addEventListener("resize", apply);
  // Capture, so it also works while typing in a field or with a dialog open.
  window.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const dir = e.key === "+" || e.key === "=" || e.code === "NumpadAdd" ? 1
      : e.key === "-" || e.key === "_" || e.code === "NumpadSubtract" ? -1
      : e.key === "0" || e.code === "Numpad0" ? 0 : null;
    if (dir === null) return;
    e.preventDefault();
    e.stopPropagation();
    change(dir);
  }, { capture: true });
}
