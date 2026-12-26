// The Apps page on the desktop: installed apps come from the backend (apps_list), removal goes through
// apps_preview → junk_apply (the same pipeline as junk clean-up), and Undo through junk_undo.
import { useSyncExternalStore } from "react";
import type { AppError } from "@bindings/AppError";
import type { InstalledApp } from "@bindings/InstalledApp";
import type { JunkApplyResult } from "@bindings/JunkApplyResult";
import type { JunkHandling } from "@bindings/JunkHandling";
import type { JunkOperation } from "@bindings/JunkOperation";
import type { JunkPlan } from "@bindings/JunkPlan";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import type { SampleApp } from "../../data/apps";
import { sum } from "../../lib/format";
import { addRecent } from "../junk/recent";
import { bundleOf, plural, removesOf } from "./parts";
import { undoRun } from "../junk/undoRun";
import type { AppOutcome, RemoveResult, Report, UndoOutcome } from "./removal";

const COLORS = ["#5b8def", "#9b6bd8", "#8f9aa8", "#4f9fd1", "#4b78c9", "#4aa3df", "#c98a52", "#d0695f", "#6f8ba8", "#4b9be0", "#b86bb0", "#5aa869", "#7a84d6", "#d49a45", "#c4775e"];

/** A stable tile colour for an app name. */
export function colorFor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/** Maps a backend app to the shape the Apps components use. File keys are prefixed with the app id so they are unique on the page. */
export function toSampleApp(app: InstalledApp): SampleApp {
  return {
    id: app.id, name: app.name, version: app.version, size: app.bytes,
    usedDaysAgo: app.usedDaysAgo, installedDaysAgo: app.installedDaysAgo,
    color: colorFor(app.name), running: app.running, needsAdmin: app.needsAdmin, uninstaller: app.uninstaller,
    files: app.files.map((f) => ({ key: `${app.id}\u0000${f.key}`, kind: f.kind, path: f.path, size: f.bytes, ready: f.ready })),
  };
}

/** The backend key behind a page key. */
export const backendKey = (appId: string, key: string) => key.startsWith(`${appId}\u0000`) ? key.slice(appId.length + 1) : key;

export type AppsLoad =
  | { status: "loading" }
  | { status: "error"; error: AppError }
  | { status: "ready"; apps: SampleApp[]; hidden: number; supported: boolean };

// Module state, so coming back to the tab shows the list at once while it is read again.
let load: AppsLoad = { status: "loading" };
let turn = 0;
let pending: Promise<SampleApp[]> | null = null;
/** The read the backend is busy with. Two at once make both twice as slow, so the next one waits for it. */
let reading: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
const setLoad = (next: AppsLoad) => { load = next; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useAppsLoad = () => useSyncExternalStore(subscribe, () => load);

/** Reads the list again. `quiet` keeps the list on screen meanwhile; otherwise the loading state shows (Try Again). */
export function loadApps({ icons = false, quiet = true } = {}): Promise<SampleApp[]> {
  const mine = ++turn;
  if (!quiet && load.status !== "loading") setLoad({ status: "loading" });
  // Several changes while one read runs need one more read, not one each.
  const answer = reading.then(() => mine === turn ? api.appsList() : null);
  reading = answer.then(() => {}, () => {});
  const request = answer.then((list): SampleApp[] | Promise<SampleApp[]> => {
    if (!list) return pending ?? [];
    const known = new Map(load.status === "ready" ? load.apps.map((a) => [a.id, a.icon]) : []);
    const apps = list.apps.map((a) => ({ ...toSampleApp(a), icon: known.get(a.id) }));
    if (mine !== turn) return apps;
    setLoad({ status: "ready", apps, hidden: list.hidden, supported: list.supported });
    if (icons) loadIcons(apps.filter((a) => !a.icon).map((a) => a.id).slice(0, 100));
    return apps;
  }, (e: unknown) => {
    if (mine === turn) setLoad({ status: "error", error: toAppError(e) });
    throw e;
  });
  pending = request;
  const settled = () => { if (pending === request) pending = null; };
  request.then(settled, settled);
  return request;
}

/** Keeps the list right until it has been read again. That takes a while: the backend measures every app. */
function adjustList(change: (apps: SampleApp[]) => SampleApp[]) {
  if (load.status === "ready") setLoad({ ...load, apps: change(load.apps) });
}

/** For opening the page: joins a read that is already on its way. */
export function openApps(icons: boolean) {
  if (!pending) loadApps({ icons }).catch(() => {});
}

/** Icons arrive a moment later so the list is never held up by them; a failure keeps the letter tiles. */
function loadIcons(appIds: string[]) {
  if (!appIds.length) return;
  api.appsIcons({ appIds }).then((got) => {
    if (load.status !== "ready") return;
    const byId = new Map(got.icons.map((i) => [i.appId, i.dataUrl]));
    setLoad({ ...load, apps: load.apps.map((a) => byId.has(a.id) ? { ...a, icon: byId.get(a.id) } : a) });
  }, () => {});
}

export const previewApps = (apps: SampleApp[], chk: Record<string, boolean>, handling: JunkHandling) =>
  api.appsPreview({
    selections: apps.map((a) => ({ appId: a.id, keys: removesOf(a, chk).map((f) => backendKey(a.id, f.key)) })).filter((s) => s.keys.length),
    handling,
  });

/** Plain wording for the reasons items were skipped. */
const skipNotes = (result: JunkApplyResult) => {
  // Each app already says on its own line why it is still there.
  const said = new Set((result.appProblems ?? []).map((p) => p.reason));
  const rest = result.skippedReasons.filter((r) => !said.has(r.reason));
  return rest.length ? [`Skipped: ${rest.map((r) => `${r.reason} (${r.count})`).join(", ")}.`] : [];
};

/** Whether to offer Undo: set-aside and review-folder items always, Trash only where its place there is known.
 *  Never once an app's own uninstaller ran (Windows): its files without the app would be no real undo. */
const canUndoApply = (result: JunkApplyResult, trashUndoable: boolean) =>
  !result.uninstalled && result.moved > result.toolsRun && (result.quarantinedBytes > 0 || result.reviewedBytes > 0 || (trashUndoable && result.trashedBytes > 0));

function rememberApply(result: JunkApplyResult, plan: JunkPlan) {
  addRecent({ opId: result.opId, at: new Date().toISOString(), moved: result.moved, quarantinedBytes: result.quarantinedBytes, trashedBytes: result.trashedBytes, reviewedBytes: result.reviewedBytes, days: plan.quarantineDays });
}

const POLL_MS = 600;
const NOTHING_TOUCHED = ["E_PLAN_STALE", "E_NOT_FOUND"];

/** This run in junk_history: junk_apply sends no progress events, but the journal is written item by item. */
function runIn(operations: JunkOperation[], apps: SampleApp[], since: number) {
  const ids = new Set(apps.map((a) => `app:${a.id}`));
  return operations.find((op) => Date.parse(op.startedAt) >= since - 1000 && op.locations.some((l) => ids.has(l.id)));
}

interface LiveRemoval {
  apps: SampleApp[];
  chk: Record<string, boolean>;
  plan: JunkPlan;
  /** The system says where things went in the Trash. */
  trashUndoable: boolean;
  /** The backend has junk_history. */
  history: boolean;
  icons: boolean;
}

/** The app itself was chosen, not just some of its files. */
const bundleGoes = (app: SampleApp, chk: Record<string, boolean>) => { const bundle = bundleOf(app); return !!bundle && !!chk[bundle.key]; };

/**
 * Whether these apps are still installed, without reading the whole list again: that measures every app and can take half
 * a minute. Both questions only look the app up. An icon that comes back means it is there; a preview of the app itself is
 * refused at once when it is gone. Null means neither could tell.
 */
async function stillInstalled(apps: SampleApp[], icons: boolean): Promise<Map<string, boolean | null>> {
  const seen = icons ? await api.appsIcons({ appIds: apps.map((a) => a.id) }).then((got) => new Set(got.icons.map((i) => i.appId)), () => new Set<string>()) : new Set<string>();
  return new Map(await Promise.all(apps.map(async (app): Promise<[string, boolean | null]> => {
    const bundle = bundleOf(app);
    if (seen.has(app.id)) return [app.id, true];
    if (!bundle) return [app.id, null];
    try {
      await api.appsPreview({ selections: [{ appId: app.id, keys: [backendKey(app.id, bundle.key)] }], handling: "trash" });
      return [app.id, true];
    } catch (e) { return [app.id, toAppError(e).code === "E_INVALID_INPUT" ? false : null]; }
  })));
}

/**
 * Applies the plan. When every planned item was moved, that is the answer. Otherwise it looks at which apps are really
 * gone, because junk_apply only returns totals.
 */
export async function removeLive({ apps, chk, plan, trashUndoable, history, icons }: LiveRemoval, report: Report): Promise<RemoveResult> {
  const since = Date.now();
  let applying = true;
  const poll = async () => {
    while (applying) {
      await new Promise((r) => setTimeout(r, POLL_MS));
      if (!applying) return;
      try {
        const op = runIn((await api.junkHistory()).operations, apps, since);
        if (op && applying) report({ done: op.items + op.skipped + op.failed, clean: op.skipped + op.failed === 0, checking: false });
      } catch { /* the bar just stays where it is */ }
    }
  };
  if (history) void poll();

  let result: JunkApplyResult | null = null;
  let error: AppError | null = null;
  try { result = await api.junkApply({ planId: plan.planId }); } catch (e) { error = toAppError(e); }
  applying = false;
  const all = !!result && whole(result) && result.moved + result.toolsRun >= plan.itemCount;
  if (all) {
    const gone = new Set(apps.flatMap((app) => removesOf(app, chk).map((f) => f.key)));
    const without = new Set(apps.filter((app) => bundleGoes(app, chk)).map((app) => app.id));
    adjustList((now) => now.filter((a) => !without.has(a.id)).map((a) => a.files.some((f) => gone.has(f.key)) ? { ...a, files: a.files.filter((f) => !gone.has(f.key)) } : a));
  } else report({ done: plan.itemCount, clean: false, checking: true });
  const [installed, op] = all ? [null, undefined] : await Promise.all([
    stillInstalled(apps.filter((app) => bundleGoes(app, chk)), icons),
    // Only needed to say what happened to each app when something was left behind.
    history && !(result && whole(result)) ? api.junkHistory().then((h) => result ? h.operations.find((o) => o.opId === result.opId) : runIn(h.operations, apps, since), () => undefined) : undefined,
  ]);

  const uninstalled = result?.uninstalledBytes ?? op?.uninstalledBytes ?? 0;
  const freed = uninstalled + (result ? result.trashedBytes + result.reviewedBytes + result.quarantinedBytes : op ? op.trashedBytes + op.reviewedBytes : 0);
  const movedAll = result ? result.moved : op?.items ?? null;
  const untouched = !!error && NOTHING_TOUCHED.includes(error.code);
  const outcomes = apps.map((app): AppOutcome => {
    const files = removesOf(app, chk);
    const wanted = bundleGoes(app, chk);
    const group = plan.groups.find((g) => g.id === app.id);
    const place = op?.locations.find((l) => l.id === `app:${app.id}`);
    // Null means the backend didn't say.
    let moved: number | null = null, bytes: number | undefined;
    if (result && whole(result) && group) { moved = group.itemCount; bytes = group.bytes; }
    else if (place) { moved = place.items; bytes = place.bytes; }
    else if (movedAll === 0 || untouched) moved = 0;
    else if (op && op.locations.length < 5) moved = 0; // junk_history names at most five places
    else if (apps.length === 1 && movedAll !== null) { moved = movedAll; bytes = freed; }
    const there = all ? false : installed?.get(app.id) ?? null;
    const base = { id: app.id, name: app.name, wanted, moved: moved ?? undefined };
    if (wanted && there === null && !untouched) return { ...base, state: "unknown", note: "Couldn’t check whether it is still installed" };
    if (wanted && there) {
      const problem = result?.appProblems?.find((p) => p.appId === app.id)?.reason;
      const why = problem ? `Still installed. ${problem}` : group?.ownerBusyCount ? "It was open. Quit it, then try again"
        : result?.cancelled && !moved ? "Stopped before it was removed"
        : moved ? `Still installed, but ${moved} of its files ${moved === 1 ? "was" : "were"} moved` : "Still installed";
      return { ...base, state: "kept", bytes: moved ? bytes : undefined, note: why };
    }
    if (wanted && moved !== 0) {
      const left = moved === null ? 0 : files.length - moved;
      return { ...base, state: "removed", bytes, note: left > 0 ? `${plural(left, "item")} couldn’t be moved` : undefined };
    }
    if (moved === null) return { ...base, state: "unknown", note: "Couldn’t check what was moved" };
    if (!moved) return { ...base, state: "kept", note: group?.ownerBusyCount ? "It was open. Quit it, then try again" : "Nothing was moved" };
    return { ...base, state: "files", bytes, note: moved < files.length ? `${plural(files.length - moved, "item")} couldn’t be moved` : undefined };
  });

  // The answer is known. The list and its sizes are read again behind it.
  // Until then it must not show an app that is gone: the result screen would take that for one that was put back.
  if (installed) adjustList((now) => now.filter((a) => installed.get(a.id) !== false));
  loadApps({ icons }).catch(() => {});

  const undoable = result ? canUndoApply(result, trashUndoable) : !!op?.canUndo;
  if (result && undoable) rememberApply(result, plan);
  const notes = result ? skipNotes(result) : [];
  if (result && result.failed > (result.appProblems?.length ?? 0)) notes.push(`${plural(result.failed, "item")} couldn’t be moved. ${result.failed === 1 ? "It is" : "They are"} still where ${result.failed === 1 ? "it was" : "they were"}.`);
  if (result?.cancelled) notes.push("Removal was stopped before it finished.");
  return {
    apps: outcomes, freed, uninstalled, moved: movedAll ?? undefined, notes, undoable, opId: result?.opId ?? op?.opId ?? null,
    keptData: sum(apps.flatMap((a) => a.files.filter((f) => !f.ready && !chk[f.key]))) > 0,
    error: error ? error.message || "Removal didn’t finish." : undefined, untouched,
  };
}

/** Puts the items back and says so right away. Which apps are installed again follows in `checked`, once the list has been read. */
export async function undoLive({ opId, apps }: RemoveResult, chosen: SampleApp[], icons: boolean, checked: (back: string[] | null) => void): Promise<UndoOutcome> {
  if (!opId) throw new Error("There is nothing to put back.");
  const r = await undoRun(opId);
  // An app its own uninstaller removed was never going to come back, so it doesn't count as left behind.
  const left = r.notUndoable - (r.uninstalled ?? 0) + r.failed;
  const back = chosen.filter((a) => !a.uninstaller);
  if (!left && r.restored > 0 && back.length) adjustList((now) => [...now.filter((a) => !back.some((c) => c.id === a.id)), ...back]);
  // Nothing to ask about an uninstalled app: only the ones that were moved can be back.
  if (back.length) void stillInstalled(back, icons).then((there) => checked([...there.values()].includes(null) ? null : apps.filter((o) => there.get(o.id)).map((o) => o.id)));
  else checked([]);
  loadApps({ icons }).catch(() => {});
  return { restored: r.restored, left, retry: r.failed, back: null };
}

/** Nothing was skipped, failed or cut short. */
const whole = (r: JunkApplyResult) => !r.cancelled && r.skipped === 0 && r.failed === 0;
