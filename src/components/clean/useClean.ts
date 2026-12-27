// One view of Clean's state for both screens: live backend data in the desktop app, sample data in the browser
// prototype. Pages only read this; they never branch on the data source themselves.
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../backend/api";
import { isDesktop, toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { useKnownScans } from "../../backend/knownScans";
import { createThumbnailLoader } from "../../lib/categoryFiles";
import { useApp } from "../../state/AppContext";
import { useActions } from "../../state/useActions";
import { useGrantedFolders } from "../../state/scope";
import { homePickerTitle } from "../ComputerAccess";
import { useIndexedBreakdown } from "../StorageBreakdown";
import { useVolumeStorage } from "../VolumeStorage";
import { brainAtRest } from "./brain";
import { saveSkippedFolders, skippedFolders } from "./choice";
import { EMPTY_DATA, ago, isInside, plural, size, type CleanData, type CleanItem } from "./model";
import * as live from "./liveStore";
import { canScanHome, scanHome } from "./scanHome";
import { stopJunk } from "../junk/JunkOptimize";
import { hideSample, resetSample, sampleData, sampleSelection, setSampleSelection, showSample, useSampleState } from "./sample";

export interface ScanView {
  detail: string;
  /** Share of all steps finished (0 to 1); left out while nothing real is known. */
  percent?: number;
  folders: live.ScanFolder[];
  stopping?: boolean;
  cancel?: () => void;
}

export interface ChooseRow { id: string; name: string; about: string; ticked: boolean; /** Can't be changed: missing, or inside a ticked folder. */ fixed: boolean }
export interface ChooseView {
  rows: ChooseRow[];
  /** Folders the scan will go through, one after another. */
  count: number;
  toggle: (id: string, on: boolean) => void;
  start: () => void;
  /** Allows another folder through the system's picker; it comes back ticked. */
  add: () => void;
  adding: boolean;
  note?: string;
}

export interface CleanView {
  phase: "loading" | "never" | "scanning" | "error" | "ready";
  /** What is being waited for while loading. `parts` are the pieces of the total, `skip` goes on without the slow one. */
  waiting: { title: string; detail: string; parts?: { name: string; done: boolean }[]; skip?: () => void };
  data: CleanData;
  /** Results are shown while a fresh copy loads. */
  refreshing: boolean;
  error: { title: string; message: string; retry: () => void; retryLabel: string; /** A permission problem may be the cause. */ access?: boolean } | null;
  scan: ScanView | null;
  /** What to scan: the folders FilePorter is allowed to read. */
  choose: ChooseView;
  /** Results exist, but a scan has just finished and is being grouped. */
  preparing: boolean;
  /** How each folder ended when a run failed. */
  failedFolders: live.ScanFolder[];
  /** Allows the home folder and scans it; null when the backend can't do that without a folder picker. */
  scanAll: (() => void) | null;
  /** Scan again (the folders ticked in "What to scan"). */
  rescan: (() => void) | null;
  /** Locations the last run couldn't scan, while others worked. */
  runNote: string | null;
  /** Some of them may only need access. */
  runAccess: boolean;
  selection: ReadonlySet<string>;
  setSelection: (next: ReadonlySet<string>) => void;
  /** Not now: hide a suggestion until the file changes. */
  dismiss: ((item: CleanItem) => void) | null;
  reveal: ((item: CleanItem) => void) | null;
  thumbnail: ((id: string) => Promise<string | null>) | null;
  /** Browser prototype: items were cleaned up, take them out. */
  removed: (keys: ReadonlySet<string>) => void;
  footer: { disk?: string; scannedAt?: string; junk?: string };
  managerLabel: string;
  trashLabel: string;
  sample: boolean;
}

export function useClean(): CleanView {
  return isDesktop() ? useDesktopClean() : useSampleClean();
}

function useDesktopClean(): CleanView {
  const { state, toast } = useApp();
  const ping = state.backend?.ping;
  const caps = state.backend?.capabilities;
  const snap = live.useLiveClean();
  const granted = useGrantedFolders();
  const breakdown = useIndexedBreakdown(granted.folders, 0);
  const known = useKnownScans();
  const volumes = useVolumeStorage(ping);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(skippedFolders);
  const folders = granted.folders ?? [];
  const available = folders.filter((folder) => folder.available);
  // Ticked folders; one inside another ticked one is read with it, not twice.
  const outer = (skip: ReadonlySet<string>) => {
    const ticked = available.filter((folder) => !skip.has(folder.id));
    return ticked.filter((folder) => !ticked.some((other) => other !== folder && isInside(folder.path, other.path)));
  };
  // Results follow the folders of the last scan; until one of those is scanned, everything scanned before is shown.
  const skipSaved = skippedFolders();
  const chosenRoots = skipSaved.size ? available.filter((folder) => known[folder.id] && !skipSaved.has(folder.id)) : [];
  const roots = chosenRoots.filter((folder) => breakdown.locations.includes(folder) || !chosenRoots.some((other) => other !== folder && isInside(folder.path, other.path)));
  const scans = (roots.length ? roots : breakdown.locations).map((folder) => known[folder.id]).filter(Boolean);
  const scansKey = scans.map((scan) => scan.scanId).join(",");
  const foldersReady = granted.folders !== null;
  useEffect(() => {
    if (foldersReady && ping) live.ensureLoaded(scans, ping);
    // scans is derived from scansKey.
  }, [scansKey, foldersReady, ping]);

  // Nothing is looked at before the first scan was asked for; after that junk is measured once per session.
  useEffect(() => { if (scansKey) void live.ensureJunk(ping, caps?.trashLabel ?? "Trash"); }, [ping, !scansKey]);

  // A restart (Full Disk Access, an update) in the middle of a scan: start it again.
  useEffect(() => { if (foldersReady && ping) live.resumeScan(available, ping); }, [foldersReady, ping]);

  const [adding, setAdding] = useState(false);
  const [chooseNote, setChooseNote] = useState<string>();
  const scan = (targets: typeof available) => {
    live.clearRunError();
    // Junk is measured alongside; once there is something to refresh, everything is measured afresh.
    void live.loadJunk(ping, caps?.trashLabel ?? "Trash", !!scansKey);
    void live.startScan(targets, ping);
  };
  const saved = outer(skipSaved);
  const targets = saved.length ? saved : outer(new Set());
  const rescan = () => scan(targets);
  const targetsNow = outer(skipped);
  const choose: ChooseView = {
    rows: folders.map((folder) => {
      const parent = targetsNow.find((other) => other !== folder && isInside(folder.path, other.path));
      const files = known[folder.id]?.filesScanned;
      return { id: folder.id, name: folder.displayName, ticked: folder.available && (!!parent || !skipped.has(folder.id)), fixed: !folder.available || !!parent,
        about: !folder.available ? "Not available right now" : parent ? `Included in ${parent.displayName}` : files === undefined ? "Not scanned yet" : plural(files, "file") };
    }),
    count: targetsNow.length,
    toggle: (id, on) => setSkipped((now) => { const next = new Set(now); if (on) next.delete(id); else next.add(id); return next; }),
    start: () => { saveSkippedFolders(skipped); scan(targetsNow); },
    add: () => {
      setAdding(true);
      setChooseNote(undefined);
      api.foldersGrant({ title: homePickerTitle() }).then(async ({ folder }) => {
        await granted.reload();
        if (folder) setSkipped((now) => new Set([...now].filter((id) => id !== folder.id)));
        else setChooseNote("No folder chosen. Nothing changed.");
      }).catch((e: unknown) => setChooseNote(toAppError(e).message)).finally(() => setAdding(false));
    },
    adding, note: chooseNote,
  };
  const thumbnail = useMemo(() => createThumbnailLoader((id) => api.filesThumbnail({ id })), [snap.key]);

  const startup = volumes.summary?.volumes.find((volume) => volume.isStartup) ?? volumes.summary?.volumes[0];
  const disk = startup?.totalBytes && (startup.availableBytes ?? startup.freeBytes) !== null
    ? `${startup.displayName} has ${size(startup.availableBytes ?? startup.freeBytes ?? 0)} available of ${size(startup.totalBytes)}.` : undefined;

  // The brain shows how much is left to clean and how much of it is ticked, once that is known.
  const measured = snap.settled && !!scansKey;
  const found = snap.data?.itemCount ?? 0;
  useEffect(() => { if (measured) brainAtRest(found, snap.selection.size); }, [measured, found, snap.selection.size]);

  const base = {
    data: snap.data ?? EMPTY_DATA, refreshing: snap.settled && (snap.status === "loading" || snap.junkBusy),
    waiting: !ping || !foldersReady ? { title: "Opening your saved data", detail: "This only takes a moment" }
      : { title: snap.preparing ? "Adding everything up" : "Opening your results", detail: "You see the total once every part of it is counted",
        parts: [{ name: "Your files", done: !!snap.data || snap.counted.files }, { name: "Folders that can be rebuilt", done: !!snap.data || snap.counted.folders },
          ...(hasCommand(ping, "junk_scan") ? [{ name: "App caches and leftovers", done: !snap.junkBusy }] : [])],
        skip: snap.junkBusy && hasCommand(ping, "junk_cancel") ? () => { void stopJunk(); } : undefined },
    scanAll: canScanHome(ping) ? () => { scanHome(ping).then(() => live.ensureJunk(ping, caps?.trashLabel ?? "Trash")).catch((e: unknown) => toast(toAppError(e).message)); } : null,
    error: null, scan: null, choose, preparing: snap.preparing, failedFolders: snap.runFolders, rescan: targets.length ? rescan : null,
    runNote: [snap.runFailed.length ? `Couldn’t scan ${snap.runFailed.join(", ")}. The results below don’t include ${snap.runFailed.length === 1 ? "it" : "them"}.` : "", snap.foldersMissed ? "Folders that can be rebuilt couldn’t be looked for, so they aren’t in this total." : "", snap.junkNote ?? ""].filter(Boolean).join(" ") || null,
    runAccess: snap.runFailed.length > 0,
    selection: snap.selection, setSelection: live.setSelection,
    dismiss: hasCommand(ping, "suggestions_dismiss") ? (item: CleanItem) => {
      live.dismiss(item).then(
        () => toast(`${item.name} won’t be suggested again unless it changes.`, hasCommand(ping, "suggestions_restore") ? "Undo" : undefined, () => { void live.restore(item); }),
        (e: unknown) => toast(`Couldn’t hide ${item.name}. ${toAppError(e).message}`),
      );
    } : null,
    reveal: (item: CleanItem) => {
      if (item.target.type !== "file") return;
      api.filesReveal({ id: item.target.fileId }).catch((e: unknown) => toast(`Couldn’t show ${item.name}. ${toAppError(e).message}`));
    },
    thumbnail, removed: (keys: ReadonlySet<string>) => live.cleaned(keys),
    footer: { disk, scannedAt: snap.data?.scannedAt, junk: snap.junkMeasured ? `Junk measured ${ago(snap.junkMeasured.at)}${snap.junkMeasured.cached ? ", from the last scan" : ""}` : undefined },
    managerLabel: caps?.fileManagerLabel ?? "your file manager", trashLabel: caps?.trashLabel ?? "Trash", sample: false,
  } satisfies Omit<CleanView, "phase">;

  const run = snap.run;
  if (run) {
    const current = run.folders[run.index];
    // Reading a folder is the first half of its share and looking for copies the second. A half counts while it runs
    // only when the backend knows its total.
    const part = (folder: live.ScanFolder) => folder.status === "waiting" ? 0 : folder.status === "scanning" ? (folder.share ?? 0) / 2 : folder.status === "copies" ? 0.5 + (folder.share ?? 0) / 2 : 1;
    const share = run.folders.reduce((sum, folder) => sum + part(folder), 0) / run.folders.length;
    return { ...base, phase: "scanning", scan: {
      detail: run.stopping ? "Stopping" : current.status === "copies" ? `Checking for identical copies in ${current.name}` : `${plural(current.files, "file")} checked in ${current.name}`,
      percent: share > 0 ? share : undefined, folders: run.folders, stopping: run.stopping, cancel: () => { void live.cancelScan(); } } };
  }
  // A scan started in Organize.
  if (state.liveScan.status === "scanning") {
    const { operationId, progress, target } = state.liveScan;
    const name = folders.find((folder) => folder.id === target)?.displayName, files = progress?.filesScanned ?? 0;
    return { ...base, phase: "scanning", scan: { detail: `${plural(files, "file")} checked${name ? ` in ${name}` : ""}`, folders: name && target ? [{ id: target, name, status: "scanning", files }] : [],
      cancel: operationId ? () => { void api.filesCancel({ operationId }).catch((e: unknown) => toast(`Couldn’t stop the scan. ${toAppError(e).message}`)); } : undefined } };
  }
  if (snap.runError) return { ...base, phase: "error", error: { title: "We couldn’t finish the scan", message: snap.runError.message, retry: rescan, retryLabel: "Try Again", access: true } };
  if (state.backendError) return { ...base, phase: "error", error: { title: "FilePorter couldn’t start", message: state.backendError, retry: () => window.location.reload(), retryLabel: "Restart FilePorter" } };
  if (!ping || !foldersReady) {
    if (granted.error) return { ...base, phase: "error", error: { title: "We couldn’t check which folders FilePorter can use", message: granted.error.message, retry: () => { void granted.reload(); }, retryLabel: "Try Again" } };
    return { ...base, phase: "loading" };
  }
  if (!scansKey) return { ...base, phase: "never" };
  if (snap.status === "error" && snap.error) return { ...base, phase: "error", error: { title: "We couldn’t load your results", message: snap.error.message, retry: live.reload, retryLabel: "Try Again" } };
  // One total, shown once: not a part of it first and the rest a moment later.
  if (!snap.settled) return { ...base, phase: "loading" };
  return { ...base, phase: "ready" };
}

/** Browser prototype: sample results, the sample scan from useActions, and the dev "Preview state" switch. */
function useSampleClean(): CleanView {
  const { state, setPreviewState, toast } = useApp();
  const actions = useActions();
  const sample = useSampleState();
  const data = useMemo(() => sampleData(state.plat, sample.hidden), [state.plat, sample.hidden, sample.scannedAt]);
  const scanning = state.scan.state === "scanning";
  const wasScanning = useRef(scanning);
  useEffect(() => {
    if (wasScanning.current && state.scan.state === "results") resetSample();
    wasScanning.current = scanning;
  }, [scanning, state.scan.state]);
  const page = state.page;
  const forced = state.states[page];
  const clearForced = () => setPreviewState(page, "live");
  const rescan = () => { clearForced(); actions.startScan("your home folder"); };
  const trashLabel = state.plat === "mac" ? "Trash" : "Recycle Bin";
  const base = {
    data: forced === "empty" ? EMPTY_DATA : data, refreshing: false, waiting: { title: "Opening your results", detail: "Reading what the last scan found" }, error: null, scan: null, preparing: false, failedFolders: [], scanAll: null, rescan, runNote: null, runAccess: false,
    choose: { rows: [{ id: "home", name: "Home folder", about: "Not scanned yet", ticked: true, fixed: true }], count: 1, toggle: () => {}, start: rescan, add: () => {}, adding: false },
    selection: sampleSelection(data), setSelection: setSampleSelection,
    dismiss: (item: CleanItem) => {
      const keys = new Set([item.key]);
      hideSample(keys);
      toast(`${item.name} won’t be suggested again unless it changes.`, "Undo", () => showSample(keys));
    },
    reveal: (item: CleanItem) => toast(`Sample file: ${item.name} would open in ${state.plat === "mac" ? "Finder" : "File Explorer"}.`),
    thumbnail: null, removed: hideSample,
    footer: { disk: state.plat === "mac" ? "Macintosh HD has 292 GB available of 994 GB." : "Local Disk (C:) has 292 GB available of 994 GB.", scannedAt: data.scannedAt },
    managerLabel: state.plat === "mac" ? "Finder" : "File Explorer", trashLabel, sample: true,
  } satisfies Omit<CleanView, "phase">;
  if (scanning || forced === "scanning") {
    const pct = forced === "scanning" ? 0.42 : state.scan.pct / 100;
    return { ...base, phase: "scanning", scan: { detail: "Looking through your home folder", percent: pct, folders: [],
      cancel: forced === "scanning" ? clearForced : actions.cancelScan } };
  }
  if (forced === "error") return { ...base, phase: "error", error: { title: "We couldn’t finish the scan", message: "FilePorter wasn’t allowed to open Documents. Allow access in your computer’s privacy settings, then try again.", retry: rescan, retryLabel: "Try Again", access: true } };
  if (forced === "loading") return { ...base, phase: "loading" };
  if (forced === "never") return { ...base, phase: "never" };
  return { ...base, phase: "ready" };
}
