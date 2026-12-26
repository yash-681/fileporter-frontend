// The removal that is running or has just finished. Module state, so leaving the tab and coming back shows the
// progress or the result again.
import { useSyncExternalStore } from "react";
import type { JunkHandling } from "@bindings/JunkHandling";
import type { SampleApp } from "../../data/apps";
import { setAppsState } from "./store";

/** What really happened to one app. "files" means only its caches or settings were chosen, and they went. */
export interface AppOutcome {
  id: string;
  name: string;
  state: "removed" | "files" | "kept" | "unknown";
  /** The app itself was chosen, not just some of its files. */
  wanted: boolean;
  /** Items moved, when known. */
  moved?: number;
  bytes?: number;
  note?: string;
}

export interface RemoveResult {
  apps: AppOutcome[];
  freed: number;
  /** The part of `freed` that the apps' own uninstallers removed (Windows). Undo can't bring that back. */
  uninstalled?: number;
  /** Items moved in all; absent when unknown. */
  moved?: number;
  /** Plain sentences about what was skipped or couldn't be done. */
  notes: string[];
  /** Whether Undo can bring the items back. */
  undoable: boolean;
  opId: string | null;
  /** Settings or data were left in place because they weren't ticked. */
  keptData: boolean;
  /** Set when the removal itself failed. */
  error?: string;
  /** It failed before anything was touched. */
  untouched?: boolean;
}

export interface UndoOutcome {
  restored: number;
  /** Items that couldn't be put back, and how many of those are worth another try. */
  left: number;
  retry: number;
  /** Ids of the apps that are installed again; null while that isn't known, or when it couldn't be checked. */
  back: string[] | null;
}

/** Items gone through so far. `clean` is false once something was skipped or failed. */
export interface Progress { done: number; clean: boolean; checking: boolean }
export type Report = (progress: Progress) => void;

/** One app of the run, with the items and bytes that were checked beforehand. */
export interface RunLine { app: SampleApp; items: number; bytes: number }

export interface Removal {
  lines: RunLine[];
  chk: Record<string, boolean>;
  handling: JunkHandling;
  stage: "running" | "result";
  /** Null while the backend hasn't said how far it is. */
  progress: Progress | null;
  /** Asks the backend to stop; absent when it can't. */
  stop?: () => void;
  stopping: boolean;
  result: RemoveResult | null;
  /** Puts everything back. `checked` may follow later with the apps that are installed again. */
  undo: (result: RemoveResult, checked: (back: string[] | null) => void) => Promise<UndoOutcome>;
  undoing: boolean;
  undone: UndoOutcome | null;
  undoError: string | null;
}

let run: Removal | null = null;
const listeners = new Set<() => void>();
const set = (next: Removal | null) => { run = next; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

export const useRemoval = () => useSyncExternalStore(subscribe, () => run);
/** Only the stage, so the page isn't drawn again on every bit of progress. */
export const useRemovalStage = () => useSyncExternalStore(subscribe, () => run?.stage ?? null);
export const currentRemoval = () => run;

export function startRemoval(job: Pick<Removal, "lines" | "chk" | "handling" | "stop" | "undo">, work: (report: Report) => Promise<RemoveResult>) {
  if (run?.stage === "running") return;
  const mine: Removal = { ...job, stage: "running", progress: null, stopping: false, result: null, undoing: false, undone: null, undoError: null };
  set(mine);
  const patch = (next: Partial<Removal>) => { if (run) set({ ...run, ...next }); };
  void work((progress) => patch({ progress })).then((result) => {
    // Whatever is still installed starts from its default ticks when it is chosen again.
    setAppsState((s) => ({ ...s, sel: [], chk: {} }));
    patch({ stage: "result", result });
  }, (e: unknown) => {
    const error = e instanceof Error ? e.message : "Removal didn’t finish.";
    patch({ stage: "result", result: { apps: job.lines.map(({ app }) => ({ id: app.id, name: app.name, state: "unknown", wanted: true, note: "Couldn’t check whether it is still installed" })), freed: 0, notes: [], undoable: false, opId: null, keptData: false, error } });
  });
}

export function stopRemoval() {
  if (!run?.stop || run.stopping) return;
  set({ ...run, stopping: true });
  run.stop();
}

export function closeRemoval() {
  if (run?.stage === "result" && !run.undoing) set(null);
}

export async function undoRemoval(explain: (e: unknown) => string) {
  const mine = run;
  if (!mine?.result || mine.undoing) return;
  set({ ...mine, undoing: true, undoError: null });
  let back: string[] | null = null;
  try {
    const undone = await mine.undo(mine.result, (ids) => {
      back = ids;
      if (run?.undone && run.result === mine.result) set({ ...run, undone: { ...run.undone, back } });
    });
    set({ ...mine, undoing: false, undone: { ...undone, back: undone.back ?? back }, undoError: null });
  } catch (e) {
    set({ ...mine, undoing: false, undoError: explain(e) });
  }
}

/** How far each line is, 0 to 1. The backend takes the apps in order, so the count so far says which one it is on. */
export function shares({ lines, progress }: Removal): number[] {
  let from = 0;
  return lines.map(({ items }) => {
    const share = items ? Math.min(1, Math.max(0, ((progress?.done ?? 0) - from) / items)) : progress?.checking ? 1 : 0;
    from += items;
    return share;
  });
}
