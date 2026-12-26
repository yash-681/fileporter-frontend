// One clean-up from "Yes, Clean Up" to its result and undo. Kept outside React, so the run goes on (and can be shown
// again) when its screen is left, and progress doesn't re-render the page behind it.
import { useSyncExternalStore } from "react";
import type { CleanupAction } from "@bindings/CleanupAction";
import type { OpCompleted } from "@bindings/OpCompleted";
import type { OperationDetail } from "@bindings/OperationDetail";
import type { OpProgress } from "@bindings/OpProgress";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { track } from "../../backend/events";
import { collectPages } from "../../backend/paging";
import { stopJunk } from "../junk/JunkOptimize";
import { undoRun } from "../junk/undoRun";
import { SYSTEM_ASKS } from "../../lib/osWords";
import { brainRunning } from "./brain";
import { actionBytes, categoriesOf, itemsOf, type FilePlan } from "./filePlans";
import { idsOf, rememberJunk, type JunkPart, type JunkPrep } from "./junkClean";
import * as live from "./liveStore";
import { CATEGORY_BY_ID, CATEGORY_DEFS, plural, type CleanCategoryId, type CleanItem } from "./model";

export interface JobLine { id: CleanCategoryId; name: string; total: number; done: number; state: "waiting" | "working" | "done"; /** False where the backend reports no progress. */ counted: boolean }
/** What was cleaned, one row per category. `bytes` is null when only the number of items is known. */
export interface DoneRow { id: CleanCategoryId | "files"; name: string; count: number; bytes: number | null; opId?: string }
/** What was left, grouped by reason. */
export interface LeftRow { tone: "partial" | "failed" | "neutral"; count: number; names: string[]; reason: string }
export type Went = "trash" | "review" | "zip" | "kept" | "forGood" | "tool";

export interface CleanResult {
  status: "completed" | "partial" | "failed" | "cancelled";
  succeeded: number;
  bytes: number;
  rows: DoneRow[];
  left: LeftRow[];
  went: ReadonlySet<Went>;
  keptDays: number;
  /** Runs that really changed something and can be put back. */
  undoFiles: string[];
  undoJunk: string[];
  /** Why part of it can't be put back, in plain sentences. */
  noUndo: string[];
}

export interface UndoneRow { name: string; text: string; tone: "neutral" | "partial" | "failed"; note?: string }

export interface CleanJob {
  stage: "running" | "result" | "undoing" | "undone";
  method: CleanupAction;
  step: number;
  steps: number;
  /** Zipping has two passes over the same files: into the zip, then the originals to the Trash. */
  pass: "clean" | "zip" | "originals";
  /** Share finished (0 to 1), or null while nothing is known yet. */
  share: number | null;
  lines: JobLine[];
  stopping: boolean;
  /** System clean-ups can't be stopped once started. */
  canStop: boolean;
  result: CleanResult | null;
  undone: UndoneRow[] | null;
}

let job: CleanJob | null = null;
const listeners = new Set<() => void>();
const set = (next: CleanJob | null) => { job = next; listeners.forEach((listener) => listener()); };
const patch = (change: Partial<CleanJob>) => { if (job) set({ ...job, ...change }); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useCleanJob = () => useSyncExternalStore(subscribe, () => job);
/** Only whether there is a job, for pages that must not re-render on every step. */
export const useHasCleanJob = () => useSyncExternalStore(subscribe, () => job !== null);
export const closeCleanJob = () => { if (job && (job.stage === "result" || job.stage === "undone")) set(null); };

let stopped = false;
let currentOp: string | null = null;

export function stopClean() {
  if (!job || job.stage !== "running") return;
  stopped = true;
  patch({ stopping: true });
  if (currentOp) void api.operationCancel({ operationId: currentOp }).catch(() => {});
  void stopJunk();
}

/** Resolves with the final event of an operation; progress goes to `onProgress`. */
const finished = (operationId: string, onProgress: (event: OpProgress) => void) => new Promise<OpCompleted>((resolve) => {
  let stop = () => {};
  stop = track(operationId, (event) => {
    if (event.name === "op://progress") onProgress(event.payload);
    if (event.name === "op://completed") { queueMicrotask(() => stop()); resolve(event.payload); }
  });
});

const LEFT_ALONE = "Left as it was";
const OWNER_OPEN = /app that owns it is open/i;
/** The folder was already gone when its turn came. A removed app's caches are in System junk and in Leftovers, so choosing both does this. */
const GONE = /already gone/i;

/** Collects what happened over every step, then turns it into the result screen's rows. */
function collector() {
  const rows = new Map<string, DoneRow>();
  const left = new Map<string, LeftRow>();
  const out = {
    keys: new Set<string>(), went: new Set<Went>(), undoFiles: [] as string[], undoJunk: [] as string[], noUndo: new Set<string>(), keptDays: 0, junkTouched: false, alreadyGone: 0,
    done(id: DoneRow["id"], count: number, bytes: number | null, opId?: string) {
      if (!(count > 0)) return;
      const row = rows.get(id);
      rows.set(id, { id, name: id === "files" ? "Files" : CATEGORY_BY_ID[id].name, count: (row?.count ?? 0) + count, bytes: bytes === null || row?.bytes === null ? null : (row?.bytes ?? 0) + bytes, opId: opId ?? row?.opId });
    },
    // Counts are often "the total minus the rest", which is below zero when the backend counted more than it planned.
    leave(tone: LeftRow["tone"], count: number, names: string[], reason: string) {
      if (!(count > 0)) return;
      const text = reason.trim().replace(/\.$/, "") || LEFT_ALONE;
      const row = left.get(tone + text) ?? { tone, count: 0, names: [], reason: text };
      left.set(tone + text, { ...row, count: row.count + count, names: [...row.names, ...names] });
    },
    result(): CleanResult {
      const order = (id: DoneRow["id"]) => (id === "files" ? -1 : CATEGORY_DEFS.findIndex((def) => def.id === id));
      const list = [...rows.values()].sort((a, b) => order(a.id) - order(b.id));
      const succeeded = list.reduce((sum, row) => sum + row.count, 0);
      // Gone is what was asked for, so it is only worth a line when nothing else happened.
      if (!succeeded && !left.size) out.leave("neutral", out.alreadyGone, [], "Already gone");
      const rest = [...left.values()];
      return {
        status: rest.length === 0 && succeeded > 0 ? "completed" : stopped ? "cancelled" : succeeded === 0 ? "failed" : "partial",
        succeeded, bytes: list.reduce((sum, row) => sum + (row.bytes ?? 0), 0), rows: list, left: rest,
        went: out.went, keptDays: out.keptDays, undoFiles: out.undoFiles, undoJunk: out.undoJunk, noUndo: [...out.noUndo],
      };
    },
  };
  return out;
}
type Collector = ReturnType<typeof collector>;

const STOPPED = "You stopped the clean-up";

/** Adds one finished file plan. The per-file record is read only when something was left, to name it and say why. */
async function collectFiles(part: FilePlan, method: CleanupAction, operationId: string, event: OpCompleted, out: Collector) {
  const { plan } = part;
  const owners = itemsOf(part);
  const categories = categoriesOf(part);
  const allDone = event.succeeded === plan.actionCount;
  let detail: OperationDetail | null = null;
  if (event.succeeded > 0 || !allDone) {
    try {
      detail = await api.operationDetail({ id: operationId, limit: 500 });
      if (!allDone) detail = { ...detail, items: await collectPages(detail, (cursor) => api.operationDetail({ id: operationId, limit: 500, cursor })) };
    } catch { /* the totals of the final event still hold */ }
  }
  if (event.succeeded > 0) {
    out.went.add(part.folders ? "trash" : method === "trash" ? "trash" : method === "archive" ? "zip" : "review");
    if (detail && detail.summary.undoable === false) out.noUndo.add(detail.summary.undoUnavailableReason ?? "The files can’t be put back from here.");
    else out.undoFiles.push(operationId);
  }

  const outcomes = new Map(detail?.items.map((item) => [item.from, item]));
  const gone = new Set(plan.actions.filter((action) => allDone || outcomes.get(action.from)?.outcome === "done"));
  const exact = gone.size === event.succeeded;
  if (exact) {
    plan.actions.forEach((action, n) => { const item = owners[n]; if (item && gone.has(action)) out.keys.add(item.key); });
    for (const id of new Set(categories)) {
      const mine = plan.actions.filter((action, n) => categories[n] === id && gone.has(action));
      out.done(id, mine.length, actionBytes(mine));
    }
  } else out.done("files", event.succeeded, null); // The record doesn't match the totals: say only what is certain.
  if (allDone) return;
  let skipped = event.skipped, failed = event.failed;
  if (exact) for (const action of plan.actions) {
    const item = outcomes.get(action.from);
    if (gone.has(action) || !item) continue;
    if (item.outcome === "skipped" && skipped > 0) { skipped--; out.leave("partial", 1, [action.name], item.error?.message ?? LEFT_ALONE); }
    if (item.outcome === "failed" && failed > 0) { failed--; out.leave("failed", 1, [action.name], item.error?.message ?? "Couldn’t be changed"); }
  }
  const everyName = event.succeeded === 0 && plan.actions.length === event.failed + event.skipped ? plan.actions.map((action) => action.name) : [];
  // A stopped zip counts every file as failed although none was touched.
  if (event.status === "cancelled" && event.succeeded === 0) { out.leave("neutral", plan.actionCount, plan.actions.map((action) => action.name), STOPPED); return; }
  out.leave("partial", skipped, failed ? [] : everyName, LEFT_ALONE);
  out.leave("failed", failed, skipped ? [] : everyName, event.error?.message ?? "Couldn’t be changed");
  out.leave("neutral", plan.actionCount - event.succeeded - event.skipped - event.failed, [], event.status === "cancelled" ? STOPPED : LEFT_ALONE);
}

async function runJunk({ category, plan, own }: JunkPart, items: CleanItem[], trashUndoable: boolean, out: Collector) {
  out.junkTouched = true;
  const result = await api.junkApply({ planId: plan.planId });
  const done = result.moved + result.toolsRun;
  out.done(category, done, result.quarantinedBytes + result.trashedBytes + result.reviewedBytes, result.opId);
  if (result.quarantinedBytes > 0) { out.went.add("kept"); out.keptDays = plan.quarantineDays; }
  if (result.trashedBytes > 0) out.went.add("trash");
  if (result.reviewedBytes > 0) out.went.add("review");
  if (result.toolsRun > 0) { out.went.add("tool"); out.noUndo.add(`${plural(result.toolsRun, "step")} ran a clean-up tool, which can’t be undone.`); }
  if (rememberJunk(result, plan, trashUndoable)) out.undoJunk.push(result.opId);
  else if (result.moved > 0) out.noUndo.add(`${CATEGORY_BY_ID[category].name} can’t be put back from here. Look in the Recycle Bin.`);
  const busy = plan.groups.flatMap((group) => group.busy ?? []);
  // FilePorter's own items were left out of the plan's numbers, so leave them out here too.
  const mine = Math.min(own, result.skippedReasons.find((entry) => OWNER_OPEN.test(entry.reason))?.count ?? 0);
  const skipped = result.skipped - mine;
  let gone = 0;
  for (const { reason, count } of result.skippedReasons) {
    if (GONE.test(reason)) { gone += count; continue; }
    if (!OWNER_OPEN.test(reason)) { out.leave("partial", count, [], reason); continue; }
    const held = count - mine;
    const apps = [...new Set(busy.map((entry) => entry.appName ?? entry.app))];
    if (apps.length) out.leave("partial", held, busy.length === held ? busy.map((entry) => entry.name) : [], `${apps.length > 2 ? `${apps.slice(0, 2).join(", ")} and other apps` : apps.join(" and ")} ${apps.length === 1 ? "is" : "are"} open`);
    else out.leave("partial", held, [], reason);
  }
  out.leave("partial", result.skipped - result.skippedReasons.reduce((sum, entry) => sum + entry.count, 0), [], LEFT_ALONE);
  out.leave("failed", result.failed, [], "Couldn’t be moved");
  out.leave("neutral", plan.itemCount - done - skipped - result.failed, [], result.cancelled ? STOPPED : LEFT_ALONE);
  out.alreadyGone += gone;
  if (result.cancelled) stopped = true;
  else if (skipped === gone && !result.failed) items.filter((item) => item.category === category).forEach((item) => out.keys.add(item.key));
}

async function runSystem(system: CleanItem[], out: Collector) {
  out.junkTouched = true;
  const result = await api.junkSystemClean({ ids: idsOf(system, "system") });
  out.done("system", result.removed, result.removedBytes);
  if (result.removed > 0) { out.went.add("forGood"); if (!result.skipped) system.forEach((item) => out.keys.add(item.key)); }
  if (result.cancelled) { out.leave("partial", system.length, system.map((item) => item.name), SYSTEM_ASKS.closed); return; }
  for (const { reason, count } of result.skippedReasons) out.leave("partial", count, [], `System-wide files: ${reason}`);
  if (!result.removed && !result.skipped) out.leave("partial", system.length, system.map((item) => item.name), "Nothing old enough to remove");
}

export interface CleanRequest { items: CleanItem[]; files: FilePlan[]; junk: JunkPrep | null; method: CleanupAction; confirmReplace: boolean; mac: boolean; canStopJunk: boolean }

/** Runs every previewed plan, one after another. Never throws: problems end up in the result. */
export async function runClean({ items, files, junk, method, confirmReplace, mac, canStopJunk }: CleanRequest) {
  if (job) return;
  stopped = false;
  currentOp = null;
  const totals = new Map<CleanCategoryId, number>();
  const add = (id: CleanCategoryId, count: number) => totals.set(id, (totals.get(id) ?? 0) + count);
  files.forEach((part) => categoriesOf(part).forEach((id) => add(id, 1)));
  junk?.plans.forEach(({ category, plan }) => add(category, plan.itemCount));
  if (junk?.system.length) add("system", junk.system.length);
  const total = Math.max(1, [...totals.values()].reduce((sum, count) => sum + count, 0));
  const uncounted = new Set<CleanCategoryId>(["junk", "leftovers", "system"]);
  const doneBefore = new Map<CleanCategoryId, number>();
  const out = collector();
  let before = 0; // items of the steps already over

  set({ stage: "running", method, step: 1, steps: files.length + (junk?.plans.length ?? 0) + (junk?.system.length ? 1 : 0), pass: "clean", share: null, stopping: false, canStop: true, result: null, undone: null,
    lines: CATEGORY_DEFS.filter((def) => totals.get(def.id)).map((def) => ({ id: def.id, name: def.name, total: totals.get(def.id)!, done: 0, state: "waiting", counted: !uncounted.has(def.id) })) });
  brainRunning(0);
  const show = (share: number | null, lines: (line: JobLine) => Partial<JobLine>, change: Partial<CleanJob> = {}) => {
    if (!job) return;
    const next = share === null ? job.share : Math.min(1, share);
    patch({ ...change, share: next, lines: job.lines.map((line) => ({ ...line, ...lines(line) })) });
    brainRunning(next ?? 0);
  };
  /** Ends a step of `counts` items per category. */
  const stepOver = (counts: Map<CleanCategoryId, number>) => {
    for (const [id, count] of counts) { doneBefore.set(id, (doneBefore.get(id) ?? 0) + count); before += count; }
    show(before / total, (line) => { const done = doneBefore.get(line.id) ?? 0; return { done, state: done >= line.total ? "done" : "waiting" }; }, { step: Math.min((job?.step ?? 0) + 1, job?.steps ?? 1), pass: "clean" });
  };

  for (const part of files) {
    const { plan } = part;
    const categories = categoriesOf(part);
    const counts = new Map<CleanCategoryId, number>();
    categories.forEach((id) => counts.set(id, (counts.get(id) ?? 0) + 1));
    if (stopped) { out.leave("neutral", plan.actionCount, plan.actions.map((action) => action.name), STOPPED); continue; }
    const zip = method === "archive" && !part.folders;
    const progress = (completed: number, pass: CleanJob["pass"]) => {
      const so = new Map<CleanCategoryId, number>();
      categories.slice(0, completed).forEach((id) => so.set(id, (so.get(id) ?? 0) + 1));
      const share = plan.actionCount ? completed / plan.actionCount : 1;
      show((before + (pass === "zip" ? share / 2 : pass === "originals" ? 0.5 + share / 2 : share) * plan.actionCount) / total, (line) => {
        if (!counts.has(line.id)) return {};
        const done = (doneBefore.get(line.id) ?? 0) + (so.get(line.id) ?? 0);
        return { done, state: done >= line.total && pass !== "zip" ? "done" : categories[completed] === line.id || pass === "zip" ? "working" : done ? "working" : "waiting" };
      }, { pass });
    };
    try {
      progress(0, zip ? "zip" : "clean");
      const { operationId } = await api.operationApply({ planId: plan.planId, confirmReplace: plan.needsReplaceConfirmation && confirmReplace });
      currentOp = operationId;
      if (stopped) void api.operationCancel({ operationId }).catch(() => {});
      const event = await finished(operationId, (e) => progress(e.completed, !zip ? "clean" : e.phase === "archiving" ? "zip" : "originals"));
      currentOp = null;
      if (event.status === "cancelled") stopped = true;
      await collectFiles(part, method, operationId, event, out);
    } catch (e) {
      currentOp = null;
      out.leave("failed", plan.actionCount, plan.actions.map((action) => action.name), toAppError(e).message);
    }
    stepOver(counts);
  }
  for (const part of junk?.plans ?? []) {
    if (stopped) { out.leave("neutral", part.plan.itemCount, part.plan.groups.map((group) => group.label), STOPPED); continue; }
    show(null, (line) => line.id === part.category ? { state: "working" } : {}, { canStop: canStopJunk });
    try { await runJunk(part, items, mac, out); }
    catch (e) { out.leave("failed", part.plan.itemCount, part.plan.groups.map((group) => group.label), toAppError(e).message); }
    stepOver(new Map([[part.category, part.plan.itemCount]]));
  }
  if (junk?.system.length) {
    if (stopped) out.leave("neutral", junk.system.length, junk.system.map((item) => item.name), STOPPED);
    else {
      show(null, (line) => line.id === "system" ? { state: "working" } : {}, { canStop: false });
      try { await runSystem(junk.system, out); }
      catch (e) { out.leave("failed", junk.system.length, junk.system.map((item) => item.name), toAppError(e).message); }
      stepOver(new Map([["system", junk.system.length]]));
    }
  }

  const result = out.result();
  brainRunning(null);
  if (result.succeeded > 0 || out.junkTouched) live.cleaned(out.keys, out.junkTouched);
  patch({ stage: "result", result });
}

/** Puts back everything the finished run moved: every file operation and every junk run, never an older one. */
export async function undoClean() {
  const result = job?.stage === "result" ? job.result : null;
  if (!result) return;
  patch({ stage: "undoing", share: null });
  const steps = result.undoFiles.length + result.undoJunk.length;
  let over = 0;
  const rows: UndoneRow[] = [];
  const fileRows = result.rows.filter((row) => !["junk", "leftovers", "system"].includes(row.id));
  let restored = 0, problems = 0;
  const reasons = new Set<string>();
  // Newest first, so a file moved twice goes back the way it came.
  for (const id of [...result.undoFiles].reverse()) {
    try {
      const { operationId } = await api.operationUndo({ id });
      const event = await finished(operationId, (e) => { if (e.total) patch({ share: (over + e.completed / e.total) / steps }); });
      restored += event.succeeded;
      problems += event.failed + event.skipped;
      if (event.failed + event.skipped > 0 || event.status === "failed" || event.status === "cancelled") { reasons.add(event.error?.message ?? event.detail); if (!event.failed && !event.skipped) problems++; }
    } catch (e) { problems++; reasons.add(toAppError(e).message); }
    patch({ share: ++over / steps });
  }
  if (result.undoFiles.length) {
    if (!problems && !result.noUndo.length) fileRows.forEach((row) => rows.push({ name: row.name, text: "Restored", tone: "neutral" }));
    else rows.push({ name: "Files", text: `${plural(restored, "file")} restored`, tone: problems ? (restored ? "partial" : "failed") : "neutral", note: [...reasons].join(" ") || undefined });
  }
  for (const opId of result.undoJunk) {
    const name = result.rows.find((row) => row.opId === opId)?.name ?? "System junk";
    try {
      const back = await undoRun(opId);
      const note = [back.failed ? `${plural(back.failed, "item")} couldn’t be put back right now. Try again in History.` : "", back.notUndoable ? `${plural(back.notUndoable, "item")} can’t be put back.` : ""].filter(Boolean).join(" ");
      rows.push({ name, text: note ? `${plural(back.restored, "item")} restored` : "Restored", tone: note ? (back.restored ? "partial" : "failed") : "neutral", note: note || undefined });
    } catch (e) { rows.push({ name, text: "Not restored", tone: "failed", note: toAppError(e).message }); }
    patch({ share: ++over / steps });
  }
  if (result.rows.some((row) => row.id === "system")) rows.push({ name: CATEGORY_BY_ID.system.name, text: "Deleted for good", tone: "partial" });
  if (result.undoJunk.length) live.junkCleaned(new Set());
  live.reload();
  patch({ stage: "undone", undone: rows, share: null });
}
