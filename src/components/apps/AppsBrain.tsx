import type { SampleApp } from "../../data/apps";
import { fiveApps, useBrainFeed } from "../../brain/feed";
import { fmt } from "../../lib/format";
import { letterOf } from "./parts";
import { shares, useRemoval } from "./removal";
import { useAppsState } from "./store";

/** The apps the brain shows, by id. Kept between visits so an app that was swapped in stays. */
let slots: string[] = [];

/** The five largest, except that a ticked app takes the place of one that isn't. */
function nextSlots(prev: string[], apps: SampleApp[], ticked: string[]): string[] {
  const next = prev.filter((id) => apps.some((a) => a.id === id));
  for (const a of [...apps].sort((x, y) => y.size - x.size)) {
    if (next.length >= 5) break;
    if (!next.includes(a.id)) next.push(a.id);
  }
  for (const id of ticked) {
    if (next.includes(id) || !apps.some((a) => a.id === id)) continue;
    const free = next.findIndex((x) => !ticked.includes(x));
    if (free >= 0) next[free] = id;
  }
  return next;
}

/** Tells the 3D brain about this tab. Draws nothing, so progress doesn't redraw the page. Null: the list isn't known yet. */
export function AppsBrain({ installed }: { installed: SampleApp[] | null }) {
  const { sel } = useAppsState();
  const run = useRemoval();
  const lines = run?.lines ?? [];
  // Apps that were just removed keep their place until the result is closed.
  const apps = installed ? [...installed, ...lines.map((l) => l.app).filter((a) => !installed.some((i) => i.id === a.id))] : lines.map((l) => l.app);
  const running = run?.stage === "running";
  const ticked = running ? lines.map((l) => l.app.id) : sel;
  if (installed || running) slots = nextSlots(slots, apps, [...ticked, ...lines.map((l) => l.app.id)]);
  const done = run ? shares(run) : [];
  const off = (id: string) => {
    const i = lines.findIndex((l) => l.app.id === id);
    if (i < 0 || !run) return 0;
    const outcome = run.result?.apps.find((o) => o.id === id);
    if (outcome) return outcome.state === "removed" && !installed?.some((a) => a.id === id) ? 1 : 0;
    // Only an app that is really going falls away, and it is not gone until that has been checked.
    const { app } = lines[i];
    return app.files.some((f) => f.kind === "Application" && run.chk[f.key]) ? Math.min(0.95, done[i]) : 0;
  };
  const shown = slots.map((id) => apps.find((a) => a.id === id)).filter((a): a is SampleApp => !!a);
  const pad = <T,>(list: T[], empty: T) => Array.from({ length: 5 }, (_, i) => list[i] ?? empty);
  useBrainFeed("apps", shown.length || installed ? {
    list: fiveApps(shown.map((a) => ({ name: a.name, size: fmt(a.size), tint: a.color, mono: letterOf(a.name), busy: a.running }))),
    sel: pad(shown.map((a) => ticked.includes(a.id)), false),
    off: pad(shown.map((a) => off(a.id)), 0),
  } : null);
  return null;
}
