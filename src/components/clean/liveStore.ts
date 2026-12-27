// Desktop data for Clean: suggestions and rebuildable folders of every indexed location, the selection, and the
// "Scan again" run. Module state, so the landing and the review share one load and survive tab switches.
import { useSyncExternalStore } from "react";
import type { AppError } from "@bindings/AppError";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import type { PingResponse } from "@bindings/PingResponse";
import type { ScanSummary } from "@bindings/ScanSummary";
import type { SuggestionItem } from "@bindings/SuggestionItem";
import type { SuggestionKind } from "@bindings/SuggestionKind";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { onBackendEvent, track } from "../../backend/events";
import { hasCommand } from "../../backend/features";
import { forgetScan, recordScan } from "../../backend/knownScans";
import { orphanItems, ruleItems, systemItems } from "./junkData";
import { buildCleanData, preselection, totalsOf, type CleanData, type CleanItem, type ScanResult } from "./model";

export interface ScanFolder {
  id: string;
  name: string;
  status: "waiting" | "scanning" | "copies" | "done" | "failed" | "stopped";
  /** Files checked so far. */
  files: number;
  /** Real share of the current step (0 to 1), when the backend knows the total. */
  share?: number;
  /** Why it failed. */
  reason?: string;
}

/** Folders are scanned one after another; `index` is the one being worked on. */
export interface ScanRun {
  folders: ScanFolder[];
  index: number;
  operationId?: string;
  stopping?: boolean;
}

export interface LiveSnapshot {
  key: string;
  status: "idle" | "loading" | "ready" | "error";
  data: CleanData | null;
  error: AppError | null;
  run: ScanRun | null;
  runError: AppError | null;
  /** Locations a finished run couldn't scan, while others succeeded. */
  runFailed: string[];
  /** How each folder ended when the whole run failed. */
  runFolders: ScanFolder[];
  /** A scan has just finished and its results are being counted. */
  preparing: boolean;
  /** Every part (files, rebuildable folders, junk) has been counted, so the total can be shown. Stays true while the same
      results are read again: what is on screen is complete and is replaced in one go. */
  settled: boolean;
  /** Which parts are counted while `settled` is false. */
  counted: { files: boolean; folders: boolean };
  selection: ReadonlySet<string>;
  /** Junk measuring problems that didn't stop the rest of Clean (e.g. protected folders). */
  junkNote: string | null;
  /** Newest junk measurement and whether every row came from the saved index, for "Measured … from the last scan". */
  junkMeasured: { at: string; cached: boolean } | null;
  /** True while the junk measuring (or its refresh) is running, so the screen can say "Updating…" and offer Cancel. */
  junkBusy: boolean;
  /** Rebuildable folders couldn't be looked for, so they are missing from the total. */
  foldersMissed: boolean;
}

let snap: LiveSnapshot = { key: "", status: "idle", data: null, error: null, run: null, runError: null, runFailed: [], runFolders: [], preparing: false, settled: false, counted: { files: false, folders: false }, selection: new Set(), junkNote: null, junkMeasured: null, junkBusy: false, foldersMissed: false };
const listeners = new Set<() => void>();
/** The one place that decides whether a total may be shown: never a part of it first and the rest later. */
const settle = (next: LiveSnapshot): LiveSnapshot => {
  if (!next.data) return next.settled ? { ...next, settled: false } : next;
  return next.status === "ready" && !next.junkBusy && (!next.settled || next.preparing) ? { ...next, settled: true, preparing: false } : next;
};
const set = (patch: Partial<LiveSnapshot>) => { snap = settle({ ...snap, ...patch }); listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); startWatching(); return () => { listeners.delete(listener); }; };

export const useLiveClean = () => useSyncExternalStore(subscribe, () => snap);

/** Kinds asked for one by one. Copies are all listed, up to what one clean-up takes (10,000), so their total is exact. */
const KINDS: SuggestionKind[] = ["duplicates", "temporary", "installer", "large", "old"];
const pagesOf = (kind: SuggestionKind) => kind === "duplicates" ? { most: 10, limit: 1000 } : { most: 4, limit: 200 };

let generation = 0;
let lastScans: ScanSummary[] = [];
let lastPing: PingResponse | null | undefined;
let lastResults: ScanResult[] = [];
/** Junk the backend measured outside any scan (caches, leftovers, system locations), merged into the same categories. */
let extras: CleanItem[] = [];
const knownExtras = new Set<string>();

async function loadKind(scanId: string, kind: SuggestionKind) {
  const items: SuggestionItem[] = [];
  let cursor: string | undefined;
  let count = 0, bytes = 0, checked = true;
  const { most, limit } = pagesOf(kind);
  for (let page = 0; page < most; page++) {
    const result = await api.suggestionsList({ scanId, kinds: [kind], limit, ...(cursor ? { cursor } : {}) });
    if (page === 0) {
      const total = result.totals.find((entry) => entry.kind === kind);
      count = total?.count ?? result.items.length;
      bytes = total?.bytes ?? 0;
      checked = result.duplicatesChecked;
    }
    items.push(...result.items.filter((item) => item.kind === kind));
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return { items, count, bytes, checked };
}

/** Folders a tool can rebuild. On a whole computer this takes far longer than all the rest. */
const loadRegenerable = (scanId: string, ping: PingResponse | null | undefined) => hasCommand(ping, "regenerable_folders_list")
  ? api.regenerableFoldersList({ scanId }).then((value) => value.items).catch(() => null)
  : Promise.resolve([]);

async function loadScan(scan: ScanSummary): Promise<ScanResult | null> {
  try {
    const kinds = await Promise.all(KINDS.map((kind) => loadKind(scan.scanId, kind)));
    return {
      scanId: scan.scanId, finishedAt: scan.finishedAt, folderName: scan.folderName, regenerable: [],
      duplicatesChecked: kinds[0].checked,
      suggestions: Object.fromEntries(KINDS.map((kind, index) => [kind, kinds[index]])),
    };
  } catch (e) {
    const error = toAppError(e);
    // The backend no longer has this scan (pruned, or the folder was removed): drop it instead of failing.
    if (error.code === "E_NOT_FOUND") { forgetScan(scan.scanId); return null; }
    throw error;
  }
}

async function load(scans: ScanSummary[], ping: PingResponse | null | undefined, key: string) {
  const id = ++generation;
  const sameKey = key === snap.key;
  set({ key, status: "loading", error: null, counted: { files: false, folders: false }, ...(sameKey ? {} : { data: null }) });
  try {
    if (!hasCommand(ping, "suggestions_list")) {
      throw { code: "E_INVALID_INPUT", message: "This version of FilePorter can’t list clean-up suggestions. Update FilePorter to use Clean.", retryable: false } satisfies AppError;
    }
    const part = (done: Partial<LiveSnapshot["counted"]>) => { if (id === generation) set({ counted: { ...snap.counted, ...done } }); };
    // Folders take the longest. The results wait for them: a total that grows afterwards looks like a mistake.
    const [folders, files] = await Promise.all([
      Promise.all(scans.map((scan) => loadRegenerable(scan.scanId, ping))).then((value) => { part({ folders: true }); return value; }),
      Promise.all(scans.map(loadScan)).then((value) => { part({ files: true }); return value; }),
    ]);
    if (id !== generation) return;
    const results = files.flatMap((result, index) => (result ? [{ ...result, regenerable: folders[index] ?? [] }] : []));
    lastResults = results;
    const data = buildCleanData(results, extras);
    const keys = new Set(data.categories.flatMap((category) => category.items.map((item) => item.key)));
    // A reload of the same results keeps the user's choices; new results start from the evidence-backed selection.
    const selection = sameKey && snap.data ? new Set([...snap.selection].filter((itemKey) => keys.has(itemKey))) : preselection(data);
    extras.forEach((item) => knownExtras.add(item.key));
    set({ status: "ready", data, selection, foldersMissed: folders.includes(null) });
  } catch (e) {
    if (id !== generation) return;
    set({ status: "error", error: toAppError(e), preparing: false });
  }
}

/** Loads the given scans' results unless they are already loaded (or loading). */
export function ensureLoaded(scans: ScanSummary[], ping: PingResponse | null | undefined) {
  lastScans = scans;
  lastPing = ping;
  // Halfway through a run the copies aren't checked yet; the run reads everything once when it ends.
  if (snap.run) return;
  const key = keyOf(scans);
  if (key === snap.key && snap.status !== "idle") return;
  if (!key) { generation++; lastResults = []; set({ key, status: "ready", data: buildCleanData([], extras), error: null, selection: new Set(), preparing: false }); return; }
  void load(scans, ping, key);
}

const keyOf = (scans: ScanSummary[]) => scans.map((scan) => scan.scanId).sort().join(",");

export function reload() {
  const key = keyOf(lastScans);
  if (key) void load(lastScans, lastPing, key);
}

export function setSelection(next: ReadonlySet<string>) { set({ selection: next }); }

/** "Not now": hides one suggestion; the backend remembers it until the file changes. */
export async function dismiss(item: CleanItem) {
  if (!item.suggestionId || !snap.data) return;
  await api.suggestionsDismiss({ suggestionIds: [item.suggestionId] });
  removeItems(new Set([item.key]));
}

export async function restore(item: CleanItem) {
  if (!item.suggestionId) return;
  await api.suggestionsRestore({ suggestionIds: [item.suggestionId] });
  reload();
}

/** Takes items out right away (after a clean-up or Not now); the next reload confirms it. */
export function removeItems(keys: ReadonlySet<string>) {
  if (!snap.data) return;
  const categories = snap.data.categories.map((category) => ({ ...category, items: category.items.filter((item) => !keys.has(item.key)) }))
    .filter((category) => category.items.length || category.more.count);
  const data = { ...snap.data, categories, ...totalsOf(categories) };
  set({ data, selection: new Set([...snap.selection].filter((key) => !keys.has(key))) });
}

let cancelled = false;
const patchRun = (patch: Partial<ScanRun>) => { const current: ScanRun | null = snap.run; if (current) set({ run: { ...current, ...patch } }); };
/** Changes the row of the folder being scanned. */
const patchFolder = (patch: Partial<ScanFolder>) => {
  const run: ScanRun | null = snap.run;
  if (run) set({ run: { ...run, folders: run.folders.map((folder, n) => (n === run.index ? { ...folder, ...patch } : folder)) } });
};
/** Remembers what Stop has to cancel. Stop may have been pressed before the job had an id. */
function running(operationId: string) {
  patchRun({ operationId });
  if (cancelled) void cancelOperation(operationId);
}

function follow(operationId: string, onEvent: (event: Parameters<Parameters<typeof track>[1]>[0]) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    let stop = () => {};
    stop = track(operationId, (event) => {
      onEvent(event);
      if (event.name === "scan://completed") { queueMicrotask(() => stop()); resolve(); }
      else if (event.name === "op://completed") {
        queueMicrotask(() => stop());
        if (event.payload.status === "completed") resolve();
        else reject(event.payload.error ?? ({ code: event.payload.status === "cancelled" ? "E_CANCELLED" : "E_INTERNAL", message: event.payload.detail || `The scan was ${event.payload.status}.`, retryable: true } satisfies AppError));
      }
    });
  });
}

const runningId = (e: unknown) => {
  const error = toAppError(e);
  const details = error.details;
  return error.code === "E_INVALID_INPUT" && details && typeof details === "object" && !Array.isArray(details) && typeof details.operationId === "string" ? details.operationId : null;
};

/** The folders of a scan that is running. Still there at the next start: FilePorter was closed in the middle of it. */
const RUNNING = "fileporter.scanRunning.v1";
const noteRunning = (value: { ids: string[]; resumed: boolean } | null) => {
  try { if (value) localStorage.setItem(RUNNING, JSON.stringify(value)); else localStorage.removeItem(RUNNING); } catch { /* it just isn't resumed */ }
};

/** Starts a scan again that a restart cut off. Only once, so a scan that brings the app down can't do so forever. */
export function resumeScan(folders: GrantedFolder[], ping: PingResponse | null | undefined) {
  if (snap.run) return;
  let cut: unknown = null;
  try { cut = JSON.parse(localStorage.getItem(RUNNING) ?? "null"); } catch { /* unreadable: nothing to resume */ }
  if (!cut) return;
  noteRunning(null);
  const { ids, resumed } = cut as { ids?: unknown; resumed?: unknown };
  if (resumed || !Array.isArray(ids)) return;
  void startScan(folders.filter((folder) => ids.includes(folder.id)), ping, true);
}

/** Scans each location with the existing scan job, one after another, then checks it for identical copies. */
export async function startScan(folders: GrantedFolder[], ping: PingResponse | null | undefined, resumed = false) {
  if (snap.run || !folders.length) return;
  noteRunning({ ids: folders.map((folder) => folder.id), resumed });
  cancelled = false;
  set({ runError: null, runFailed: [], runFolders: [], run: { index: 0, folders: folders.map((folder) => ({ id: folder.id, name: folder.displayName, status: "waiting", files: 0 })) } });
  const failed: { name: string; error: AppError }[] = [];
  for (const [index, folder] of folders.entries()) {
    if (cancelled) break;
    patchRun({ index, operationId: undefined });
    patchFolder({ status: "scanning" });
    try {
      let summary: ScanSummary | null = null;
      const onEvent = (event: Parameters<Parameters<typeof track>[1]>[0]) => {
        if (event.name === "scan://progress") patchFolder({ files: event.payload.filesScanned, share: event.payload.total ? Math.min(1, event.payload.filesScanned / event.payload.total) : undefined });
        if (event.name === "scan://completed") summary = event.payload.summary;
      };
      let operationId: string;
      try { operationId = (await api.filesScan({ folderId: folder.id, includeHidden: false })).operationId; }
      catch (e) { const joined = runningId(e); if (!joined) throw e; operationId = joined; }
      running(operationId);
      await follow(operationId, onEvent);
      const finished = summary as ScanSummary | null;
      if (finished) { recordScan(finished); patchFolder({ files: finished.filesScanned, share: undefined }); }
      if (finished && !cancelled && hasCommand(ping, "duplicates_find")) {
        patchRun({ operationId: undefined });
        patchFolder({ status: "copies" });
        try {
          let checkId: string;
          try { checkId = (await api.duplicatesFind({ scanId: finished.scanId })).operationId; }
          catch (e) { const joined = runningId(e); if (!joined) throw e; checkId = joined; }
          running(checkId);
          await follow(checkId, (event) => {
            if (event.name === "op://progress" && event.payload.total) patchFolder({ share: Math.min(1, event.payload.completed / event.payload.total) });
          });
        } catch { /* The scan itself finished; copies can be checked again later. */ }
      }
      patchFolder({ status: "done", share: undefined });
    } catch (e) {
      const error = toAppError(e);
      if (cancelled) patchFolder({ status: "stopped" });
      else { failed.push({ name: folder.displayName, error }); patchFolder({ status: "failed", reason: error.message }); }
    }
  }
  noteRunning(null);
  const all = failed.length === folders.length;
  const ended = snap.run as ScanRun | null;
  const read = !all && !cancelled;
  set({ run: null, ...(read ? { status: "loading" as const } : {}), runError: all && failed[0] ? failed[0].error : null, runFailed: all ? [] : failed.map((entry) => entry.name), runFolders: all && ended ? ended.folders : [], preparing: read });
  // Same scan IDs (e.g. a cancelled first scan) don't change the key, so refresh explicitly.
  reload();
}

const cancelOperation = (operationId: string) => api.operationCancel({ operationId }).catch(() => api.filesCancel({ operationId }).catch(() => {}));

export async function cancelScan() {
  cancelled = true;
  const run = snap.run;
  if (!run) return;
  patchRun({ stopping: true });
  if (run.operationId) await cancelOperation(run.operationId);
}

export const clearRunError = () => set({ runError: null, runFailed: [], runFolders: [] });

/** Anything that changes files (clean-ups, undo, duplicate checks elsewhere) refreshes the results. */
let watching = false;
let timer = 0;
function startWatching() {
  if (watching) return;
  watching = true;
  onBackendEvent((event) => {
    if (event.name !== "op://completed" || snap.run || !snap.key) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(reload, 400);
  });
}

// ---- Junk: measured by the backend's junk commands, independent of folders and scans ----

let junkGeneration = 0;
let junkPing: PingResponse | null | undefined;
let junkLoaded = false;
let junkTrash = "Trash";

/** Rebuilds the results with the latest junk, keeping the user's choices and preselecting only junk they haven't seen. */
function applyExtras() {
  if (!snap.data || snap.status === "error") return;
  const data = buildCleanData(lastResults, extras);
  const keys = new Set(data.categories.flatMap((category) => category.items.map((item) => item.key)));
  const selection = new Set([...snap.selection].filter((key) => keys.has(key)));
  for (const item of extras) {
    if (!knownExtras.has(item.key) && item.preselect) selection.add(item.key);
    knownExtras.add(item.key);
  }
  set({ data, selection });
}

/** Measures junk once per session; `refresh` re-measures everything (the "Scan again" button). */
export async function loadJunk(ping: PingResponse | null | undefined, trashLabel: string, refresh = false) {
  junkPing = ping;
  junkTrash = trashLabel;
  if (!hasCommand(ping, "junk_scan")) return;
  junkLoaded = true;
  const id = ++junkGeneration;
  const trash = trashLabel;
  set({ junkBusy: true });
  const [rules, orphans, system] = await Promise.allSettled([
    refresh && hasCommand(ping, "junk_index_refresh") ? api.junkIndexRefresh() : api.junkScan(),
    hasCommand(ping, "junk_orphans_scan") ? api.junkOrphansScan() : Promise.resolve(null),
    hasCommand(ping, "junk_system_scan") ? api.junkSystemScan() : Promise.resolve(null),
  ]);
  if (id !== junkGeneration) return;
  const notes: string[] = [];
  const next: CleanItem[] = [];
  // A source that was stopped or failed keeps the rows it had: stopping a refresh must not make junk disappear.
  const before = (kind: "rule" | "orphan" | "system") => extras.filter((item) => item.target.type === "junk" && item.target.kind === kind);
  const stopped = (reason: unknown) => toAppError(reason).code === "E_CANCELLED";
  // Stopped before anything was measured: say what the total leaves out.
  if ([[rules, "rule"], [orphans, "orphan"], [system, "system"]].some(([result, kind]) => (result as PromiseSettledResult<unknown>).status === "rejected" && stopped((result as PromiseRejectedResult).reason) && !before(kind as "rule").length)) notes.push("Measuring app caches and leftovers was stopped, so this total may leave some out");
  if (rules.status === "fulfilled") {
    next.push(...ruleItems(rules.value, trash));
    if (rules.value.supported && !rules.value.complete) notes.push(`Some app caches couldn’t be fully measured, so sizes may be larger${ping?.os === "macos" ? ". Allow Full Disk Access to see everything" : ""}`);
  } else {
    next.push(...before("rule"));
    if (!stopped(rules.reason)) notes.push(`Couldn’t measure app caches: ${toAppError(rules.reason).message}`);
  }
  if (orphans.status === "fulfilled" && orphans.value) next.push(...orphanItems(orphans.value, trash));
  else if (orphans.status === "rejected") {
    next.push(...before("orphan"));
    if (!stopped(orphans.reason)) notes.push(`Couldn’t look for leftovers of removed apps: ${toAppError(orphans.reason).message}`);
  }
  if (system.status === "fulfilled" && system.value) next.push(...systemItems(system.value));
  else if (system.status === "rejected") {
    next.push(...before("system"));
    if (!stopped(system.reason)) notes.push(`Couldn’t measure system-wide junk: ${toAppError(system.reason).message}`);
  }
  extras = next;
  const rows = rules.status === "fulfilled" && rules.value.supported ? rules.value.items.filter((item) => item.status !== "unavailable") : [];
  const newest = rows.map((item) => item.measuredAt).sort().pop();
  set({ junkBusy: false, junkNote: notes.length ? `${notes.map((note) => note.replace(/\.$/, "")).join(". ")}.` : null,
    junkMeasured: newest ? { at: newest, cached: rows.every((item) => item.cached) } : rules.status === "rejected" ? snap.junkMeasured : null });
  applyExtras();
}

export function ensureJunk(ping: PingResponse | null | undefined, trashLabel: string) {
  return junkLoaded || !ping ? Promise.resolve() : loadJunk(ping, trashLabel);
}

/** After a junk clean-up: drop what was cleaned right away, then measure again (the backend marks its index stale). */
export function junkCleaned(keys: ReadonlySet<string>) {
  extras = extras.filter((item) => !keys.has(item.key));
  removeItems(keys);
  void loadJunk(junkPing, junkTrash);
}

/** Clean-up finished: what is really gone leaves the list; when junk was touched it is measured again. */
export function cleaned(keys: ReadonlySet<string>, junkTouched = [...keys].some((key) => key.startsWith("junk:"))) {
  if (junkTouched) junkCleaned(keys);
  else removeItems(keys);
}
