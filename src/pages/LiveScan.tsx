// Organize → Files: every indexed file, the ones to organize, duplicates and large files. The Duplicates tab lives here
// too (same page and address), so both keep their place while the other is on show.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown, Search, X, XCircle } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { CategorizePreviewRequest } from "@bindings/CategorizePreviewRequest";
import type { CleanupAction } from "@bindings/CleanupAction";
import type { DuplicateGroup } from "@bindings/DuplicateGroup";
import type { FileDetail } from "@bindings/FileDetail";
import type { FileItem } from "@bindings/FileItem";
import type { FileKind } from "@bindings/FileKind";
import type { FileListRequest } from "@bindings/FileListRequest";
import type { FileSortKey } from "@bindings/FileSortKey";
import type { PlannedAction } from "@bindings/PlannedAction";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { onBackendEvent, track } from "../backend/events";
import { hasCommand } from "../backend/features";
import { forgetScan, knownScan, useKnownScans } from "../backend/knownScans";
import { changes, refreshOrganizeCounts, useConflictPolicy, useOrganizeCounts } from "../backend/organizeCounts";
import { useChangedBetween, useDuplicateList, useFileList, useOrganizePlan } from "../backend/organizeLists";
import { feedBrain, useBrainFeed } from "../brain/feed";
import { DupDetails } from "../components/DuplicateParts";
import { FilePreview } from "../components/FileVisuals";
import { ProtectedNotice, isAllProtected } from "../components/ProtectedNotice";
import { agoText, dayText } from "../components/organize/ago";
import { CATEGORY_LABELS, createThumbnailLoader, fileDate, fileType, inferFileKind } from "../lib/categoryFiles";
import { cx } from "../lib/cx";
import { fmt } from "../lib/format";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { LARGE_FILE_BYTES, withContextSort, type OrganizeFocus, type ScanFilter } from "../lib/navigation";
import { KIND_SQUARES, folderOf, kindOfFolder, lastName, tilde } from "../components/organize/planText";
import { staleScanMessages } from "../lib/scanStaleness";
import { useApp } from "../state/AppContext";
import { createCell, useCell } from "../state/cell";
import { duplicatesAsList } from "../state/organizeView";
import { useScanProgress, useScope } from "../state/scope";
import { LiveDuplicates, checkEnded } from "./LiveDuplicates";
import { PlanScreen, PlanStatus, usePlanFlow, type MakePlan } from "./LivePlan";

const KINDS = ["document", "image", "video", "audio", "archive", "code", "other"] as const;
const PILLS: [OrganizeFocus, string][] = [["organise", "To organize"], ["duplicates", "Duplicates"], ["large", "Large"]];
const SORTS: [string, string][] = [["modified:desc", "Newest"], ["modified:asc", "Oldest"], ["name:asc", "Name"], ["name:desc", "Name, Z to A"], ["largest:asc", "Largest"], ["size:asc", "Smallest"], ["kind:asc", "Type"], ["location:asc", "Location"]];
/** Rows drawn at once in "To organize"; the counts always cover the whole list. */
const ROWS = 100;

/** A file of the organize preview, with where it goes. */
interface TodoFile { action: PlannedAction; file: FileItem; to: string }
function todoFile(action: PlannedAction): TodoFile {
  const to = lastName(folderOf(action.to ?? ""));
  return { action, to, file: { id: action.fileId, name: action.name, path: action.from, location: [], sizeBytes: action.sizeBytes,
    fileKind: kindOfFolder(to) ?? inferFileKind(action.name), isPlaceholder: false, isSymlink: false } };
}

const many = (count: number, one = "file", other = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : other}`;

export function LiveScan() {
  const { state, update, consumeShortcut, setScanFilter } = useApp();
  const ping = state.backend?.ping;
  const scan = state.liveScan;
  const scanning = scan.status === "scanning";
  const summary = scan.summary;
  const scanId = summary?.scanId;
  const scope = useScope("cleanup");
  const searchRef = useRef<HTMLInputElement>(null);
  const retryNewFolder = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [startError, setStartError] = useState<AppError | null>(null);

  // Kept while another page is shown (the app filter is cleared there), so this one keeps its list.
  const heldFilter = useRef(state.scanFilter);
  if (state.page === "scan") heldFilter.current = state.scanFilter;
  const scanFilter = heldFilter.current;
  const asList = useCell(duplicatesAsList);
  const focus = scanFilter?.focus;
  const duplicatesTab = focus === "duplicates" && !asList;
  useEffect(() => { if (focus !== "duplicates") duplicatesAsList.set(false); }, [focus]);
  const duplicatesOpened = useRef(false);
  if (duplicatesTab) duplicatesOpened.current = true;
  const kind: FileKind | "" = scanFilter?.kind ?? "";
  // Type, sort and focus live in one URL-backed filter, so they never disagree.
  const sort: FileSortKey = scanFilter?.sort ?? "name";
  const descending = !!scanFilter?.descending && sort !== "largest";
  const patchFilter = (patch: ScanFilter) => setScanFilter({ ...scanFilter, ...patch });

  const [query, setQuery] = useState("");
  const [minMb, setMinMb] = useState("");
  const [maxMb, setMaxMb] = useState("");
  const [after, setAfter] = useState("");
  const [before, setBefore] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [picked, setPicked] = useState<Map<string, FileItem>>(new Map());
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState(ROWS);
  const [cleanupAction, setCleanupAction] = useState<CleanupAction>("trash");
  const [archiveName, setArchiveName] = useState("");
  const [behind, setBehind] = useState(false);

  const reload = () => { refreshOrganizeCounts(); setRevision((value) => value + 1); };
  const cleanup = usePlanFlow(() => { setPicked(new Map()); setRevision((value) => value + 1); }, reload);
  const organise = usePlanFlow((result) => { setBehind(result.failed + result.skipped > 0); setRevision((value) => value + 1); }, reload);
  const planOpen = cleanup.open || organise.open;

  const megabytes = (value: string) => value.trim() && Number.isFinite(Number(value)) ? Math.round(Number(value) * 1e6) : undefined;
  const filters = useMemo(() => {
    const min = megabytes(minMb);
    const max = megabytes(maxMb);
    return {
      ...(min !== undefined ? { minSize: min } : {}),
      ...(max !== undefined ? { maxSize: max } : {}),
      ...(after ? { modifiedAfter: new Date(`${after}T00:00:00`).toISOString() } : {}),
      ...(before ? { modifiedBefore: new Date(`${before}T23:59:59.999`).toISOString() } : {}),
    };
  }, [minMb, maxMb, after, before]);
  const clearFilters = () => { setMinMb(""); setMaxMb(""); setAfter(""); setBefore(""); };
  const activeFilters = [
    ...(kind ? [{ key: "kind", label: CATEGORY_LABELS[kind], clear: () => patchFilter({ kind: undefined }) }] : []),
    ...(minMb ? [{ key: "min", label: `At least ${minMb} MB`, clear: () => setMinMb("") }] : []),
    ...(maxMb ? [{ key: "max", label: `At most ${maxMb} MB`, clear: () => setMaxMb("") }] : []),
    ...(after ? [{ key: "after", label: `After ${after}`, clear: () => setAfter("") }] : []),
    ...(before ? [{ key: "before", label: `Before ${before}`, clear: () => setBefore("") }] : []),
  ];
  const dated = !!(after || before);
  /** Searched or filtered by hand. A type isn't: the backend makes a preview for just that type. */
  const narrowed = !!query.trim() || Object.keys(filters).length > 0;

  const policy = useConflictPolicy(state.page === "settings");
  const counts = useOrganizeCounts(scanId, policy, ping);

  // All files and Large: the indexed files themselves, in the backend's order.
  const listed = !focus || focus === "large";
  const fileRequest = useMemo<FileListRequest | null>(() => !scanId || scanning || !listed ? null : {
    scanId, sort, direction: descending ? "desc" : "asc", ...(kind ? { kind } : {}), ...(query.trim() ? { query: query.trim() } : {}), ...filters,
    ...(focus === "large" ? { minSize: Math.max(filters.minSize ?? 0, LARGE_FILE_BYTES) } : {}),
  }, [scanId, scanning, listed, focus, sort, descending, kind, query, filters]);
  const files = useFileList(fileRequest, revision);
  // To organize: the preview behind the button, so the list, the count and what moves are the same thing.
  const planRequest = useMemo<CategorizePreviewRequest | null>(() => scanId && !scanning && focus === "organise" && policy
    ? { scanId, conflictPolicy: policy, ...(kind ? { kinds: [kind] } : {}) } : null, [scanId, scanning, focus, policy, kind]);
  const todo = useOrganizePlan(planRequest, narrowed || rows > ROWS, revision);
  const changed = useChangedBetween(focus === "organise" ? scanId : undefined, filters.modifiedAfter, filters.modifiedBefore);
  const duplicates = useDuplicateList(scanId && !scanning && focus === "duplicates" && asList ? scanId : null, revision);
  const list = focus === "organise" ? todo : focus === "duplicates" ? duplicates : files;

  // The backend dropped this scan (a newer one replaced it): carry on with the newer one, or ask to scan again.
  const missing = files.error?.code === "E_NOT_FOUND" || (focus === "organise" && todo.error?.code === "E_NOT_FOUND") || duplicates.error?.code === "E_NOT_FOUND";
  useEffect(() => {
    if (!missing || !summary) return;
    forgetScan(summary.scanId);
    const newer = knownScan(summary.folderId);
    if (newer) { scope.adopt(newer); return; }
    update((s) => {
      if (s.liveScan.summary?.scanId !== summary.scanId) return;
      s.liveScan.summary = null;
      s.liveScan.status = "idle";
    });
  }, [missing]);

  const order = useMemo(() => {
    const direction = descending ? -1 : 1;
    const byName = (a: FileItem, b: FileItem) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) || a.id.localeCompare(b.id);
    return (a: FileItem, b: FileItem) => {
      switch (sort) {
        case "largest": return b.sizeBytes - a.sizeBytes || byName(a, b);
        case "size": return direction * (a.sizeBytes - b.sizeBytes) || byName(a, b);
        case "kind": return direction * CATEGORY_LABELS[a.fileKind].localeCompare(CATEGORY_LABELS[b.fileKind]) || byName(a, b);
        case "modified": {
          const [left, right] = [a, b].map((file) => file.modifiedAt ? Date.parse(file.modifiedAt) : NaN);
          // Files without a modified time go last in either direction.
          if (Number.isNaN(left) || Number.isNaN(right)) return Number(Number.isNaN(left)) - Number(Number.isNaN(right)) || byName(a, b);
          return direction * (left - right) || byName(a, b);
        }
        case "location": return direction * a.path.localeCompare(b.path) || byName(a, b);
        default: return direction * byName(a, b);
      }
    };
  }, [sort, descending]);
  /** Name and size, the parts of the filter a preview's own files can answer. */
  const matches = useCallback((file: FileItem) => {
    const needle = query.trim().toLowerCase();
    return (!needle || file.name.toLowerCase().includes(needle)) && (filters.minSize === undefined || file.sizeBytes >= filters.minSize)
      && (filters.maxSize === undefined || file.sizeBytes <= filters.maxSize);
  }, [query, filters]);
  const todoFiles = useMemo(() => (todo.plan?.actions ?? []).map(todoFile), [todo.plan]);
  const shownTodo = useMemo(() => todoFiles.filter((item) => matches(item.file) && (!dated || !!changed.ids?.has(item.file.id)))
    .sort((a, b) => order(a.file, b.file)), [todoFiles, matches, dated, changed.ids, order]);
  const shownGroups = useMemo(() => {
    const inDates = (file: FileItem) => {
      const at = file.modifiedAt ? Date.parse(file.modifiedAt) : NaN;
      return !dated || (!Number.isNaN(at) && at >= Date.parse(filters.modifiedAfter ?? "1970-01-01") && at <= (filters.modifiedBefore ? Date.parse(filters.modifiedBefore) : Infinity));
    };
    // A group stays whole when any copy matches, so the copies can still be told apart.
    return (duplicates.page?.items ?? []).filter((group) => group.files.some((file) => matches(file) && inDates(file) && (!kind || file.fileKind === kind)))
      .sort((a, b) => sort === "largest" ? b.recoverableBytes - a.recoverableBytes || order(a.files[0], b.files[0]) : order(a.files[0], b.files[0]));
  }, [duplicates.page, matches, dated, filters, kind, sort, order]);
  const visible = focus === "organise" ? shownTodo.slice(0, rows).map((item) => item.file) : focus === "duplicates" ? shownGroups.flatMap((group) => group.files) : files.page?.items ?? [];
  const waitingForDates = focus === "organise" && dated && !changed.ids && changed.known;
  const loading = list.loading || (focus === "organise" && !policy) || waitingForDates || (focus === "organise" && narrowed && !todo.complete && !todo.error);

  // What Organize would move from here. The number on the button is the number that moves.
  const canPick = hasCommand(ping, "operation_apply_selected");
  const exact = !narrowed || (canPick && changed.known && !todo.error);
  const inTodo = focus === "organise";
  const movable = !inTodo ? counts.movable
    : narrowed ? (exact && !loading ? shownTodo.filter((item) => changes(item.action)).length : undefined)
    : todo.plan ? todo.plan.actionCount - (policy === "skip" ? todo.plan.conflictCount : 0) : isAllProtected(todo.error) ? 0 : undefined;
  const openPlan = () => {
    if (!scanId || !policy) return;
    const request = planRequest ?? { scanId, conflictPolicy: policy };
    const make: MakePlan = () => api.categorizePreview(request);
    // The plan on screen opens as it is, unless it is about to run out.
    const loaded = inTodo && todo.plan && Date.parse(todo.plan.expiresAt) - Date.now() > 120_000 ? todo.plan : undefined;
    void organise.preview(make, inTodo && narrowed ? shownTodo.map((item) => item.file.id) : undefined, loaded);
  };
  const showTodo = () => setScanFilter(withContextSort({ ...scanFilter, focus: "organise", sort: undefined }));

  // The brain shows the share of files that sit in their folder, and follows a move while it runs.
  const rest = useRef(0);
  const share = counts.pending || counts.organise === undefined ? undefined : counts.organise && summary?.filesScanned ? Math.max(0, 1 - counts.organise / summary.filesScanned) : 1;
  if (share !== undefined && !organise.operationId) rest.current = share * 40;
  useBrainFeed("org", share === undefined || organise.operationId || scanning ? null : { live: false, n: Math.round(share * 40), ...(behind ? { bad: true } : {}) });
  useEffect(() => {
    if (!organise.operationId || !organise.applied) return;
    const from = rest.current;
    const part = Math.min(40 - from, (organise.applied.actionCount / Math.max(1, summary?.filesScanned ?? 1)) * 40);
    const show = () => {
      const progress = organise.progress.get();
      feedBrain("org", { live: true, n: Math.round(from + part * (progress?.total ? progress.completed / progress.total : 0)) });
    };
    show();
    return organise.progress.subscribe(show);
  }, [organise.operationId]);
  useEffect(() => { setBehind(false); setPicked(new Map()); cleanup.setPlan(null); }, [scanId]);

  const scanFolderId = summary?.folderId;
  const [changedFolder, setChangedFolder] = useState<string | null>(null);
  useEffect(() => { setChangedFolder(null); }, [scanId]);
  useEffect(() => onBackendEvent((event) => {
    if (event.name === "folder://changed" && event.payload.folderId === scanFolderId) setChangedFolder(event.payload.folderId);
  }), [scanFolderId]);
  const stale = !!summary && (summary.stale || changedFolder === summary.folderId);

  const [kindCounts, setKindCounts] = useState<Map<FileKind, number> | null>(null);
  useEffect(() => {
    if (!scanId || scanning) return;
    let active = true;
    api.categoriesSummary({ scanId }).then((found) => { if (active) setKindCounts(new Map(found.map((row) => [row.kind, row.fileCount]))); })
      .catch(() => { if (active) setKindCounts(null); });
    return () => { active = false; };
  }, [scanId, scanning, revision]);
  const typeCount = (value: FileKind) => inTodo ? counts.byKind?.find((row) => row.kind === value)?.count : focus ? undefined : kindCounts?.get(value);
  const loadThumbnail = useMemo(() => createThumbnailLoader((id) => api.filesThumbnail({ id })), [scanId]);
  useEffect(() => { setPicked(new Map()); }, [focus, kind]);
  useEffect(() => { setRows(ROWS); }, [focus, kind, query, filters]);

  /** When this location has no large files, find indexed locations that do (e.g. Desktop indexed on its own). */
  const known = useKnownScans();
  const [largeElsewhere, setLargeElsewhere] = useState<{ folderId: string; name: string; count: number }[]>([]);
  const noLargeHere = focus === "large" && counts.large === 0;
  const otherScans = Object.values(known).filter((item) => item.scanId !== scanId).map((item) => `${item.folderId}:${item.scanId}`).join(",");
  useEffect(() => {
    setLargeElsewhere([]);
    if (!noLargeHere || !otherScans || !hasCommand(ping, "suggestions_list")) return;
    let active = true;
    const others = Object.values(known).filter((item) => item.scanId !== scanId);
    Promise.all(others.map((item) => api.suggestionsList({ scanId: item.scanId, limit: 1 })
      .then((page) => ({ folderId: item.folderId, name: item.folderName, count: page.totals.find((total) => total.kind === "large")?.count ?? 0 }))
      .catch(() => null)))
      .then((found) => { if (active) setLargeElsewhere(found.filter((row): row is { folderId: string; name: string; count: number } => !!row && row.count > 0).sort((a, b) => b.count - a.count)); });
    return () => { active = false; };
  }, [noLargeHere, otherScans, scanId, ping]);

  /** Runs the duplicate check for this location in place, then reloads the list. */
  const [checking, setChecking] = useState(false);
  const [checkProgress] = useState(() => createCell<number | null>(null));
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const checkDuplicates = async () => {
    if (!scanId || checking) return;
    setChecking(true);
    setCheckNote(null);
    checkProgress.set(null);
    try {
      const { operationId } = await api.duplicatesFind({ scanId });
      let stop = () => {};
      stop = track(operationId, (event) => {
        if (event.name === "op://progress") checkProgress.set(event.payload.total ? Math.round((event.payload.completed / event.payload.total) * 100) : null);
        if (event.name === "op://completed") {
          setChecking(false);
          if (event.payload.status !== "completed") setCheckNote(checkEnded(event.payload.status, event.payload.error));
          setRevision((value) => value + 1);
          queueMicrotask(() => stop());
        }
      });
    } catch (e) { setChecking(false); setCheckNote(checkEnded("failed", toAppError(e))); }
  };

  // Esc drops the ticks, but only here: Settings and other pages use it for themselves.
  useEffect(() => {
    if (!picked.size || state.page !== "scan" || planOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) setPicked(new Map()); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked.size, state.page, planOpen]);

  /** New folder → the shared scope picker; otherwise rescans the scope's folder. Scan state lives in the scope model. */
  const start = async (chooseNewFolder = false) => {
    if (busy || scanning) return;
    setBusy(true);
    setError(null);
    setStartError(null);
    try {
      const folderId = summary?.folderId;
      retryNewFolder.current = chooseNewFolder || !folderId;
      const failure = retryNewFolder.current ? (await scope.pickFolder()).error : await scope.scan(folderId!, includeHidden);
      if (failure) { setError(failure); setStartError(failure); }
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const request = state.shortcutRequest;
    if (!request || state.page !== "scan") return;
    if (request.action === "searchFiles") {
      if (scanning) return;
      // The Duplicates tab has no search of its own; its list among the files does.
      if (duplicatesTab) { duplicatesAsList.set(true); return; }
      consumeShortcut(request.id);
      searchRef.current?.focus();
    } else {
      consumeShortcut(request.id);
      if (request.action === "pickFolder") void start(true);
    }
  }, [state.shortcutRequest, state.page, scanning, duplicatesTab, consumeShortcut]);

  /** What would happen to the ticked files. Also opened by ⌘Delete; nothing is removed before it is approved. */
  const previewPicked = () => {
    if (!scanId || !picked.size || cleanup.busy || (cleanupAction === "archive" && !archiveName.trim())) return;
    const ids = [...picked.keys()];
    void cleanup.preview((only) => api.cleanupPreview({ scanId, fileIds: only ?? ids, action: cleanupAction, ...(cleanupAction === "archive" ? { archiveName: archiveName.trim() } : {}) }));
  };
  useRemoveShortcut(previewPicked, state.page === "scan" && !duplicatesTab && !planOpen && hasCommand(ping, "cleanup_preview"));

  const fileManager = state.backend?.capabilities.fileManagerLabel ?? "file manager";
  const place = summary?.folderName;
  const showError = error ?? scan.error;
  const togglePick = (file: FileItem, on: boolean) => setPicked((previous) => { const next = new Map(previous); if (on) next.set(file.id, file); else next.delete(file.id); return next; });
  /** One copy of a file always stays: the last one left can't be ticked. */
  const lastCopy = (group: DuplicateGroup, file: FileItem) => !picked.has(file.id) && group.files.filter((copy) => picked.has(copy.id)).length >= group.fileCount - 1;
  const selectShown = () => {
    const keep = new Set(focus === "duplicates" ? shownGroups.map((group) => group.suggestedKeepId) : []);
    setPicked((previous) => {
      const next = new Map(previous);
      keep.forEach((id) => next.delete(id));
      visible.forEach((file) => { if (!keep.has(file.id)) next.set(file.id, file); });
      return next;
    });
  };
  const row = (file: FileItem, note: string, group?: DuplicateGroup) => <FileRow key={file.id} file={file} note={note} selected={picked.has(file.id)}
    locked={!!group && lastCopy(group, file)} onSelect={(on) => togglePick(file, on)} load={loadThumbnail} fileManager={fileManager} onError={setError} />;
  const noteOf = (file: FileItem) => [
    file.sizeBytes >= LARGE_FILE_BYTES && "Large",
    counts.organiseIds && (counts.organiseIds.has(file.id) ? "To organize" : `In ${file.location[file.location.length - 1] ?? place}`),
    !counts.organiseIds && tilde(folderOf(file.path)),
    file.isPlaceholder && "In the cloud", file.isSymlink && "Link",
  ].filter(Boolean).join(", ");

  const main = <>
    {showError && <div className="scn-note err" role="alert">
      <XCircle size={16} aria-hidden="true" />
      <span>{showError.code === "E_INTERNAL" ? "Something unexpected went wrong." : showError.message}{showError.code === "E_PERMISSION_DENIED" && " Check folder permissions in your system settings."}</span>
      {showError.retryable && (showError === startError || showError === scan.error) && <button className="btn sm" disabled={busy || scanning} onClick={() => { void start(retryNewFolder.current); }}>Try Again</button>}
    </div>}
    {scanning ? <ScanLine onCancel={() => { scope.cancel().catch((e: unknown) => setError(toAppError(e))); }} /> : summary && <p className="org-sub">
      {many(summary.filesScanned)} in {place}{counts.organise !== undefined && (counts.organise ? `, ${counts.organise.toLocaleString()} to organize` : ", all in their folders")}</p>}
    {!scanning && summary && <>
      {stale && <div className="scn-note warn" role="status"><span>{staleScanMessages(summary.changedSinceScan, changedFolder === summary.folderId).scan}</span>
        <button className="btn sm" disabled={busy} onClick={() => { void start(); }}>Rescan</button></div>}
      {summary.skippedProtectedCount > 0 && <div className="scn-note" role="status"><span>
        {summary.skippedProtected.some((path) => path.reason === "cloud") && "Cloud folders were skipped, so nothing is downloaded. "}
        {summary.skippedProtected.some((path) => path.reason === "tcc" || path.reason === "permission") && "Some protected folders need access and weren’t scanned. "}
        {summary.skippedProtected.some((path) => path.reason === "unavailable") && "Some folders were unavailable and weren’t scanned. "}</span></div>}
      {scan.status === "cancelled" && <div className="scn-note" role="status"><span>Scan stopped. These are the results from before.</span></div>}
      {scan.status === "failed" && !scan.error && <div className="scn-note err" role="alert"><span>The scan failed. These are the results from before.</span></div>}
      <PlanStatus flow={organise} />
      <PlanStatus flow={cleanup} />

      <div className="scn-chips" role="group" aria-label="Show">
        <button type="button" className={cx("scn-chip", !focus && "on")} aria-pressed={!focus} onClick={() => patchFilter({ focus: undefined, kind: undefined })}>
          All files<span className="scn-chip-n">{summary.filesScanned.toLocaleString()}</span></button>
        {PILLS.map(([value, label]) => {
          const count = value === "organise" ? counts.organise : value === "duplicates" ? counts.duplicateFiles : counts.large;
          return <button key={value} type="button" className={cx("scn-chip", focus === value && "on")} aria-pressed={focus === value} onClick={() => {
            duplicatesAsList.set(value === "duplicates" && focus !== value);
            setScanFilter(focus === value ? { ...scanFilter, focus: undefined } : sort === "name" && !descending ? withContextSort({ ...scanFilter, focus: value, sort: undefined }) : { ...scanFilter, focus: value });
          }}>{label}{count !== undefined && <span className="scn-chip-n">{count.toLocaleString()}</span>}</button>;
        })}
      </div>

      <section className="org-tools" aria-label="Search and filter">
        <label className="scn-search"><Search size={18} aria-hidden="true" />
          <input ref={searchRef} type="search" aria-label="Search files" placeholder="Search files" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <label className="org-pop"><select id="scn-sort" aria-label="Sort by" value={`${sort}:${descending ? "desc" : "asc"}`} onChange={(e) => {
          const [key, direction] = e.target.value.split(":");
          patchFilter({ sort: key as FileSortKey, descending: direction === "desc" });
        }}>{SORTS.map(([value, label]) => <option key={value} value={value}>{value === "largest:asc" && focus === "duplicates" ? "Most to free" : label}</option>)}
          {!SORTS.some(([value]) => value === `${sort}:${descending ? "desc" : "asc"}`) && <option value={`${sort}:${descending ? "desc" : "asc"}`}>{`${sort[0].toUpperCase()}${sort.slice(1)}, reversed`}</option>}
        </select><ChevronsUpDown size={16} aria-hidden="true" /></label>
        <button type="button" className={cx("org-pill-btn", filtersOpen && "on")} aria-expanded={filtersOpen} aria-controls="scn-opts" onClick={() => setFiltersOpen(!filtersOpen)}>
          {filtersOpen ? "Hide" : "Filter"}{activeFilters.length > 0 && ` ${activeFilters.length}`}</button>
      </section>
      {!filtersOpen && activeFilters.length > 0 && <div className="scn-results">
        {activeFilters.map((filter) => <button type="button" key={filter.key} className="org-chip" onClick={filter.clear} aria-label={`Remove filter ${filter.label}`}>{filter.label} <X size={14} aria-hidden="true" /></button>)}
      </div>}

      <div className="org-list">
        {filtersOpen && <section id="scn-opts" className="scn-opts" aria-label="Filters">
          <h2 className="org-section">Filters</h2>
          <label className="org-field"><b>Type</b><span className="org-pop"><select id="scn-type" value={kind} onChange={(e) => patchFilter({ kind: (e.target.value as FileKind) || undefined })}>
            <option value="">All types</option>
            {KINDS.map((value) => { const count = typeCount(value); return <option key={value} value={value}>{CATEGORY_LABELS[value]}{count !== undefined ? ` (${count.toLocaleString()})` : ""}</option>; })}
          </select><ChevronsUpDown size={16} aria-hidden="true" /></span></label>
          <label className="org-field"><b>At least</b><input type="number" min={0} aria-label="Minimum size in MB" placeholder="MB" value={minMb} onChange={(e) => setMinMb(e.target.value)} /></label>
          <label className="org-field"><b>At most</b><input type="number" min={0} aria-label="Maximum size in MB" placeholder="MB" value={maxMb} onChange={(e) => setMaxMb(e.target.value)} /></label>
          <label className="org-field"><b>Changed after</b><input type="date" aria-label="Modified after" value={after} onChange={(e) => setAfter(e.target.value)} /></label>
          <label className="org-field"><b>Changed before</b><input type="date" aria-label="Modified before" value={before} onChange={(e) => setBefore(e.target.value)} /></label>
          <div className="org-field"><b id="org-hidden">Include hidden files<span>From the next scan on</span></b>
            <button type="button" className={cx("toggle", includeHidden && "on")} role="switch" aria-checked={includeHidden} aria-labelledby="org-hidden" onClick={() => setIncludeHidden(!includeHidden)} /></div>
          {activeFilters.length > 0 && <button type="button" className="org-link" onClick={() => { clearFilters(); patchFilter({ kind: undefined }); }}>Clear Filters</button>}
          <h2 className="org-section">Files</h2>
        </section>}
        {checkNote && focus === "duplicates" && <div className="scn-note err" role="alert"><span>{checkNote}</span><button className="btn sm" disabled={checking} onClick={() => { void checkDuplicates(); }}>Check Again</button></div>}
        {list.error && !isAllProtected(list.error) && !missing && <div className="scn-note err" role="alert"><XCircle size={16} aria-hidden="true" /><span>{list.error.code === "E_INTERNAL" ? "Something unexpected went wrong." : list.error.message}</span><button className="btn sm" onClick={list.reload}>Try Again</button></div>}
        {loading ? <div className="scn-skeletons" aria-label="Loading files" role="status">{Array.from({ length: 6 }, (_, index) => <i key={index} />)}</div>
          : isAllProtected(todo.error) && inTodo ? <div className="scn-empty"><ProtectedNotice className="" /></div>
          : list.error ? null : !visible.length ? <div className="scn-empty">
            {narrowed || kind
              ? <><b>{query && activeFilters.length === 0 ? `No files named “${query}”` : "No files match"}</b>
                {focus === "duplicates" && duplicates.page?.next && <><p>Only the copies loaded so far were searched.</p><ShowMore label="Show More Groups" busy={duplicates.loadingMore} onClick={duplicates.more} /></>}
                <button className="btn sm" onClick={() => { setQuery(""); clearFilters(); patchFilter({ kind: undefined }); }}>Clear Search and Filters</button></>
              : focus === "large" ? <><b>No large files</b><p>Nothing in this folder is over {fmt(LARGE_FILE_BYTES)}.</p>
                {largeElsewhere.slice(0, 3).map((item) => <button key={item.folderId} type="button" className="btn sm" onClick={() => scope.showLocation(item.folderId)}>Show {item.count.toLocaleString()} in {item.name}</button>)}</>
              : focus === "duplicates" ? <><b>No duplicate files</b><p>{counts.duplicateGroups === undefined ? "This folder hasn’t been checked for copies yet." : "Every file is one of a kind."}</p>
                <button className="btn sm" disabled={checking} onClick={() => { void checkDuplicates(); }}>{checking ? <CheckPercent cell={checkProgress} /> : counts.duplicateGroups === undefined ? "Check for Duplicates" : "Check Again"}</button></>
              : inTodo ? <><b>Nothing to organize</b><p>Every file is already in its folder.</p></>
              : <><b>This folder has no files</b><p>Choose another folder to see its files.</p></>}
          </div> : focus === "duplicates" ? <>
            {shownGroups.map((group) => <section key={group.groupId} className="scn-group" aria-label={`${group.fileCount} copies of ${group.files[0].name}`}>
              <h2 className="org-section">{group.fileCount.toLocaleString()} copies<span>{fmt(group.sizeBytes)} each</span></h2>
              <ul className="scn-rows">{group.files.map((file) => row(file, `${file.id === group.suggestedKeepId ? "Keep" : "Duplicate"}, in ${file.location[file.location.length - 1] ?? place}`, group))}</ul>
            </section>)}
            {duplicates.page?.next && <ShowMore label="Show More Groups" busy={duplicates.loadingMore} onClick={duplicates.more} />}
          </> : inTodo ? <>
            <ul className="scn-rows">{shownTodo.slice(0, rows).map((item) => row(item.file, changes(item.action) ? `Moves to ${item.to}` : `Stays, ${item.to} already has this name`))}</ul>
            {(narrowed ? shownTodo.length : todo.plan?.actionCount ?? 0) > visible.length && <ShowMore label="Show More Files" busy={rows > visible.length && !todo.complete} onClick={() => setRows(rows + 200)} />}
          </> : <>
            <ul className="scn-rows">{visible.map((file) => row(file, noteOf(file)))}</ul>
            {files.page?.next && <ShowMore label="Show More Files" busy={files.loadingMore} onClick={files.more} />}
          </>}
      </div>

      {picked.size === 0 ? <div className="org-foot" role="region" aria-label="Organize">
        <div className="org-btns">
          {!inTodo && (focus || kind || narrowed) ? <button type="button" className="btn pri" disabled={!counts.organise} onClick={showTodo}>{counts.organise === 0 ? "All Sorted" : "Show Files to Organize"}</button>
            : !exact ? <button type="button" className="btn" title="FilePorter can’t tell exactly which files match" onClick={() => { setQuery(""); clearFilters(); }}>
              {query && Object.keys(filters).length ? "Clear Search and Filters to Organize" : query ? "Clear Search to Organize" : "Clear Filters to Organize"}</button>
            : <button type="button" className="btn pri" disabled={!movable || organise.busy} onClick={openPlan}>
              {organise.busy ? "Opening the Preview…" : movable === undefined ? (list.error ? "Nothing to Organize" : "Counting…") : movable ? `Organize ${movable.toLocaleString()} ${movable === 1 ? "File" : "Files"}…`
                : counts.organise === 0 ? "All Sorted" : "Nothing to Organize"}</button>}
        </div>
        <p className="org-fact">Scanned {agoText(summary.finishedAt)}. <button type="button" className="org-link" disabled={busy} onClick={() => { void start(); }}>Rescan</button></p>
      </div> : <div className="org-foot" role="region" aria-label="Selected files">
        <div className="org-selline"><b>{many(picked.size)}, {fmt([...picked.values()].reduce((sum, file) => sum + file.sizeBytes, 0))}</b>
          {hasCommand(ping, "cleanup_preview") && <><span>, to</span>
            <label className="org-pop"><select id="scn-action" aria-label="Action for selected files" value={cleanupAction} onChange={(e) => setCleanupAction(e.target.value as CleanupAction)}>
              <option value="trash">{state.backend?.capabilities.trashLabel ?? "Trash"}</option><option value="moveToFolder">Review folder</option><option value="archive">Zip archive</option>
            </select><ChevronsUpDown size={16} aria-hidden="true" /></label>
            {cleanupAction === "archive" && <input type="text" aria-label="Archive name" placeholder="Archive name" value={archiveName} onChange={(e) => setArchiveName(e.target.value)} />}</>}
        </div>
        <div className="org-btns">
          {hasCommand(ping, "cleanup_preview") && <button className="btn pri" disabled={cleanup.busy || (cleanupAction === "archive" && !archiveName.trim())} onClick={previewPicked}>Preview…</button>}
          <button className="btn" onClick={() => setPicked(new Map())}>Clear</button>
        </div>
        <p className="org-fact"><button type="button" className="org-link" onClick={selectShown}>{focus === "duplicates" ? "Select Every Extra Copy" : "Select Every File Shown"}</button></p>
      </div>}
    </>}
  </>;

  return <div className="scn-page">
    {cleanup.open ? <PlanScreen flow={cleanup} place={place} /> : organise.open ? <PlanScreen flow={organise} place={place} /> : !duplicatesTab && main}
    {duplicatesOpened.current && <div className="org-pane" hidden={!duplicatesTab || planOpen}><LiveDuplicates shown={state.page === "scan" && duplicatesTab && !planOpen} /></div>}
  </div>;
}

function CheckPercent({ cell }: { cell: ReturnType<typeof createCell<number | null>> }) {
  const percent = useCell(cell);
  return <>{percent === null ? "Checking…" : `Checking ${percent}%…`}</>;
}

function ShowMore({ label, busy, onClick }: { label: string; busy: boolean; onClick: () => void }) {
  return <button type="button" className="btn sm org-more" disabled={busy} onClick={onClick}>{busy ? "Loading…" : label}</button>;
}

/** The running scan. A component of its own, so its many updates draw only this line. */
function ScanLine({ onCancel }: { onCancel: () => void }) {
  const progress = useScanProgress();
  const percent = progress?.total ? Math.min(100, Math.round((progress.filesScanned / progress.total) * 100)) : undefined;
  return <>
    <div className="org-sub" role="status">Scanning, {many(progress?.filesScanned ?? 0)} in {many(progress?.foldersScanned ?? 0, "folder")} so far
      <div className={cx("scn-progress", percent === undefined && "indeterminate")} role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <i style={percent === undefined ? undefined : { width: `${percent}%` }} /></div></div>
    <div className="org-foot"><div className="org-btns"><button type="button" className="btn" onClick={onCancel}>Stop Scan</button></div></div>
  </>;
}

/** One file: tick box, type colour, name and state, size and age, more below on demand. */
function FileRow({ file, note, selected, locked, onSelect, load, fileManager, onError }: {
  file: FileItem; note: ReactNode; selected: boolean; locked: boolean; onSelect: (on: boolean) => void;
  load: (id: string) => Promise<string | null>; fileManager: string; onError: (error: AppError) => void;
}) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<FileDetail | null>(null);
  useEffect(() => {
    if (!open || detail) return;
    let active = true;
    api.filesGetMetadata({ id: file.id }).then((value) => { if (active) setDetail(value); }).catch((e: unknown) => { if (active) onError(toAppError(e)); });
    return () => { active = false; };
  }, [open]);
  const Chevron = open ? ChevronUp : ChevronDown;
  const modified = detail?.file.modifiedAt ?? file.modifiedAt;
  const pictured = ["image", "video", "document"].includes(file.fileKind) && !file.isPlaceholder && !file.isSymlink;
  return <li className={cx("scn-row", selected && "selected")} data-kind={file.fileKind}>
    <div className="scn-line">
      <label className="org-check" title={locked ? "One copy always stays" : undefined}>
        <input type="checkbox" aria-label={`Select ${file.name}`} checked={selected} disabled={locked} onChange={(e) => onSelect(e.target.checked)} /></label>
      <i className="org-square" style={{ background: KIND_SQUARES[file.fileKind] }} aria-hidden="true" />
      <span className="org-row-text"><b title={file.name}>{file.name}</b><span>{note}</span></span>
      <span className="org-figs"><b>{fmt(file.sizeBytes)}</b><span>{dayText(modified)}</span></span>
      <button type="button" className="org-chev" aria-label={`Details for ${file.name}`} aria-expanded={open} onClick={() => setOpen(!open)}><Chevron size={18} aria-hidden="true" /></button>
    </div>
    {open && <div className="scn-more">
      {pictured && <FilePreview load={load} file={{ id: file.id, name: file.name, kind: file.fileKind, size: file.sizeBytes, path: file.path, thumbnailId: file.id }} />}
      <DupDetails rows={[["Type", fileType(file.name)], ["Location", tilde(folderOf(file.path)), "path"], ["Changed", fileDate(modified)],
        ...(detail?.file.createdAt ? [["Created", fileDate(detail.file.createdAt)] as [string, string]] : []),
        ...(detail?.addedAt ? [["Added", fileDate(detail.addedAt)] as [string, string]] : []),
        ...(detail ? [["Permissions", detail.isReadOnly ? "You can only read" : "You can read and write"] as [string, string]] : []),
        ...(file.isPlaceholder ? [["Storage", "In the cloud, not downloaded"] as [string, string]] : [])]} />
      <button type="button" className="btn sm" onClick={() => { api.filesReveal({ id: file.id }).catch((e: unknown) => onError(toAppError(e))); }}>Show in {fileManager}</button>
    </div>}
  </li>;
}
