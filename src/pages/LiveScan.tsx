// Organize → Files: every scanned file, the ones to organize and the large ones. Ticked files move into the folder for
// their type unless another place is chosen. The Duplicates tab lives here too (same page and address), so both keep
// their place while the other is on show.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown, Search, X, XCircle } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { CategorizePreviewRequest } from "@bindings/CategorizePreviewRequest";
import type { CleanupAction } from "@bindings/CleanupAction";
import type { FileDetail } from "@bindings/FileDetail";
import type { FileItem } from "@bindings/FileItem";
import type { FileKind } from "@bindings/FileKind";
import type { FileListRequest } from "@bindings/FileListRequest";
import type { FileSortKey } from "@bindings/FileSortKey";
import type { PlannedAction } from "@bindings/PlannedAction";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { onBackendEvent } from "../backend/events";
import { hasCommand } from "../backend/features";
import { forgetScan, knownScan, useKnownScans } from "../backend/knownScans";
import { changes, refreshOrganizeCounts, useConflictPolicy, useOrganizeCounts } from "../backend/organizeCounts";
import { PICK_MAX, allFiles, useChangedBetween, useFileList, useOrganizePlan } from "../backend/organizeLists";
import { loadPlanActions } from "../backend/plans";
import { feedBrain, useBrainFeed } from "../brain/feed";
import { DupDetails } from "../components/DuplicateParts";
import { FilePreview, useFileViewSize } from "../components/FileVisuals";
import { ProtectedNotice, isAllProtected } from "../components/ProtectedNotice";
import { PickBar } from "../components/organize/PickBar";
import { agoText, dayText } from "../components/organize/ago";
import { CATEGORY_LABELS, createThumbnailLoader, fileDate, fileType, inferFileKind } from "../lib/categoryFiles";
import { cx } from "../lib/cx";
import { fmt } from "../lib/format";
import { usePlaceText } from "../lib/placeText";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { LARGE_FILE_BYTES, withContextSort, type OrganizeFocus, type ScanFilter } from "../lib/navigation";
import { KIND_SQUARES, folderOf, kindOfFolder, lastName } from "../components/organize/planText";
import { staleScanMessages } from "../lib/scanStaleness";
import { useApp } from "../state/AppContext";
import { useScanProgress, useScope } from "../state/scope";
import { LiveDuplicates } from "./LiveDuplicates";
import { PlanScreen, PlanStatus, usePlanFlow, type MakePlan } from "./LivePlan";

const KINDS = ["document", "image", "video", "audio", "archive", "code", "other"] as const;
const PILLS: [OrganizeFocus, string][] = [["organise", "To organize"], ["large", "Large"]];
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

/** Where ticked files go. "type" is the folder for their type, which is what Organize is for; the rest are the exceptions. */
type Target = "type" | CleanupAction;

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
  const focus = scanFilter?.focus;
  const duplicatesTab = focus === "duplicates";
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
  const [target, setTarget] = useState<Target>("type");
  const [pickingAll, setPickingAll] = useState(false);
  const [archiveName, setArchiveName] = useState("");
  const [behind, setBehind] = useState(false);

  const reload = () => { refreshOrganizeCounts(); setRevision((value) => value + 1); };
  const cleanup = usePlanFlow(() => { setPicked(new Map()); setRevision((value) => value + 1); }, reload);
  const organise = usePlanFlow((result) => { setBehind(result.failed + result.skipped > 0); setPicked(new Map()); setRevision((value) => value + 1); }, reload);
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
  const list = focus === "organise" ? todo : files;

  // The backend dropped this scan (a newer one replaced it): carry on with the newer one, or ask to scan again.
  const missing = files.error?.code === "E_NOT_FOUND" || (focus === "organise" && todo.error?.code === "E_NOT_FOUND");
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
  const visible = focus === "organise" ? shownTodo.slice(0, rows).map((item) => item.file) : files.page?.items ?? [];
  const waitingForDates = focus === "organise" && dated && !changed.ids && changed.known;
  const loading = list.loading || (focus === "organise" && !policy) || waitingForDates || (focus === "organise" && narrowed && !todo.complete && !todo.error);

  // What Organize would move from here. The number on the button is the number that moves.
  const canPick = hasCommand(ping, "operation_apply_selected");
  const exact = !narrowed || (canPick && changed.known && !todo.error);
  const inTodo = focus === "organise";
  /** With only a type chosen, the button moves the files of that type. */
  const typeOnly = !focus && !!kind && !narrowed && !!policy && policy !== "skip";
  const movable = typeOnly ? counts.byKind && (counts.byKind.find((row) => row.kind === kind)?.count ?? 0) : !inTodo ? counts.movable
    : narrowed ? (exact && !loading ? shownTodo.filter((item) => changes(item.action)).length : undefined)
    : todo.plan ? todo.plan.actionCount - (policy === "skip" ? todo.plan.conflictCount : 0) : isAllProtected(todo.error) ? 0 : undefined;
  const openPlan = () => {
    if (!scanId || !policy) return;
    const request = planRequest ?? { scanId, conflictPolicy: policy, ...(typeOnly ? { kinds: [kind as FileKind] } : {}) };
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

  // Esc drops the ticks, but only here: Settings and other pages use it for themselves.
  useEffect(() => {
    if (!picked.size || state.page !== "scan" || planOpen) return;
    const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) setPicked(new Map()); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picked.size, state.page, planOpen]);

  /** New folder → the shared scope picker; otherwise rescans the scope's folder. Scan state lives in the scope model. */
  const start = async (chooseNewFolder = false, hidden = includeHidden) => {
    if (busy || scanning) return;
    setBusy(true);
    setError(null);
    setStartError(null);
    try {
      const folderId = summary?.folderId;
      retryNewFolder.current = chooseNewFolder || !folderId;
      const failure = retryNewFolder.current ? (await scope.pickFolder()).error : await scope.scan(folderId!, hidden);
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
      // The Duplicates tab has no search: look among all files instead. The request waits until that list is on show.
      if (duplicatesTab) { setScanFilter(null); return; }
      consumeShortcut(request.id);
      searchRef.current?.focus();
    } else {
      consumeShortcut(request.id);
      if (request.action === "pickFolder") void start(true);
    }
  }, [state.shortcutRequest, state.page, scanning, duplicatesTab, consumeShortcut]);

  // Where the ticked files would go. Their own folder is the suggestion; files already in it can't move there again.
  const canClean = hasCommand(ping, "cleanup_preview");
  const canSort = hasCommand(ping, "operation_apply_selected");
  const kinds = useMemo(() => KINDS.filter((value) => [...picked.values()].some((file) => file.fileKind === value)), [picked]);
  const sortable = inTodo || !counts.organiseIds ? undefined : [...picked.keys()].filter((id) => counts.organiseIds!.has(id)).length;
  const goal: Target = canSort ? target : target === "type" ? "trash" : target;
  const trashLabel = state.backend?.capabilities.trashLabel ?? "Trash";
  const typeFolder = kinds.length === 1 ? CATEGORY_LABELS[kinds[0]] : null;
  /** Shows what would happen to the ticked files. Nothing changes before it is approved. */
  const previewPicked = (to: Target) => {
    if (!scanId || !picked.size || cleanup.busy || organise.busy || (to === "archive" && !archiveName.trim())) return;
    const ids = [...picked.keys()];
    if (to === "type") {
      if (policy) void organise.preview(() => api.categorizePreview({ scanId, conflictPolicy: policy, kinds }), ids);
    } else void cleanup.preview((only) => api.cleanupPreview({ scanId, fileIds: only ?? ids, action: to, ...(to === "archive" ? { archiveName: archiveName.trim() } : {}) }));
  };
  // ⌘Delete always means removing, whatever the menu says.
  useRemoveShortcut(() => previewPicked("trash"), state.page === "scan" && !duplicatesTab && !planOpen && canClean);

  const fileManager = state.backend?.capabilities.fileManagerLabel ?? "file manager";
  const place = summary?.folderName;
  const showError = error ?? scan.error;
  const togglePick = (file: FileItem, on: boolean) => setPicked((previous) => { const next = new Map(previous); if (on) next.set(file.id, file); else next.delete(file.id); return next; });
  /** Everything the list holds with the current search and filters, not only the rows drawn so far. */
  const total = inTodo ? (narrowed ? shownTodo.length : todo.plan?.actionCount ?? 0) : files.page?.total ?? visible.length;
  const allPicked = picked.size > 0 && picked.size >= Math.min(total, PICK_MAX);
  const pickAll = async () => {
    if (pickingAll) return;
    setPickingAll(true);
    setError(null);
    try {
      const found = inTodo ? (narrowed || !todo.plan ? shownTodo : (await loadPlanActions(todo.plan)).actions.map(todoFile)).slice(0, PICK_MAX).map((item) => item.file)
        : fileRequest ? await allFiles(fileRequest) : [];
      setPicked(new Map(found.map((file) => [file.id, file])));
    } catch (e) { setError(toAppError(e)); } finally { setPickingAll(false); }
  };
  const placeText = usePlaceText();
  const row = (file: FileItem, note: string) => <FileRow key={file.id} file={file} note={note} selected={picked.has(file.id)} onSelect={(on) => togglePick(file, on)} load={loadThumbnail} fileManager={fileManager} onError={setError} />;
  const noteOf = (file: FileItem) => [
    placeText(folderOf(file.path)),
    counts.organiseIds?.has(file.id) && "to organize",
    file.isPlaceholder && "in the cloud", file.isSymlink && "link",
  ].filter(Boolean).join(", ");

  const main = <>
    {showError && <div className="scn-note err" role="alert">
      <XCircle size={16} aria-hidden="true" />
      <span>{showError.code === "E_INTERNAL" ? "Something unexpected went wrong." : showError.message}{showError.code === "E_PERMISSION_DENIED" && " Check folder permissions in your system settings."}</span>
      {showError.retryable && (showError === startError || showError === scan.error) && <button className="btn sm" disabled={busy || scanning} onClick={() => { void start(retryNewFolder.current); }}>Try Again</button>}
    </div>}
    {scanning ? <ScanLine onCancel={() => { scope.cancel().catch((e: unknown) => setError(toAppError(e))); }} /> : null}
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
          const count = value === "organise" ? counts.organise : counts.large;
          return <button key={value} type="button" className={cx("scn-chip", focus === value && "on")} aria-pressed={focus === value} onClick={() => {
            setScanFilter(focus === value ? { ...scanFilter, focus: undefined } : sort === "name" && !descending ? withContextSort({ ...scanFilter, focus: value, sort: undefined }) : { ...scanFilter, focus: value });
          }}>{label}{count !== undefined && <span className="scn-chip-n">{count.toLocaleString()}</span>}</button>;
        })}
      </div>

      <section className="org-tools" aria-label="Search and filter">
        <label className="scn-search"><Search size={18} aria-hidden="true" />
          <input ref={searchRef} type="search" aria-label="Search files" placeholder="Search files" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <label className="org-pop"><select id="scn-type" aria-label="Type" value={kind} onChange={(e) => patchFilter({ kind: (e.target.value as FileKind) || undefined })}>
          <option value="">All types</option>
          {KINDS.map((value) => { const count = typeCount(value); return <option key={value} value={value}>{CATEGORY_LABELS[value]}{count !== undefined ? ` (${count.toLocaleString()})` : ""}</option>; })}
        </select><ChevronsUpDown size={16} aria-hidden="true" /></label>
        <label className="org-pop"><select id="scn-sort" aria-label="Sort by" value={`${sort}:${descending ? "desc" : "asc"}`} onChange={(e) => {
          const [key, direction] = e.target.value.split(":");
          patchFilter({ sort: key as FileSortKey, descending: direction === "desc" });
        }}>{SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          {!SORTS.some(([value]) => value === `${sort}:${descending ? "desc" : "asc"}`) && <option value={`${sort}:${descending ? "desc" : "asc"}`}>{`${sort[0].toUpperCase()}${sort.slice(1)}, reversed`}</option>}
        </select><ChevronsUpDown size={16} aria-hidden="true" /></label>
        <button type="button" className={cx("org-pill-btn", filtersOpen && "on")} aria-expanded={filtersOpen} aria-controls="scn-opts" onClick={() => setFiltersOpen(!filtersOpen)}>
          Filter{activeFilters.length > 0 && ` ${activeFilters.length}`}</button>
      </section>
      {/* Above the list and outside its scrolling, so it is in reach wherever the list was left. */}
      {filtersOpen ? <section id="scn-opts" className="org-filterbox" aria-label="Filters">
        <div className="org-filter"><b>Size</b><input type="number" min={0} aria-label="Minimum size in MB" placeholder="From" value={minMb} onChange={(e) => setMinMb(e.target.value)} />
          <span>to</span><input type="number" min={0} aria-label="Maximum size in MB" placeholder="Any" value={maxMb} onChange={(e) => setMaxMb(e.target.value)} /><span>MB</span>
          <label title="Scans this folder again"><input type="checkbox" checked={includeHidden} disabled={busy} onChange={(e) => { setIncludeHidden(e.target.checked); void start(false, e.target.checked); }} />Hidden files</label></div>
        <div className="org-filter"><b>Changed</b><input type="date" aria-label="Modified after" value={after} onChange={(e) => setAfter(e.target.value)} />
          <span>to</span><input type="date" aria-label="Modified before" value={before} onChange={(e) => setBefore(e.target.value)} />
          {activeFilters.length > 0 && <button type="button" className="org-link" onClick={clearFilters}>Clear</button>}</div>
      </section>
        : activeFilters.length > 0 && <div className="scn-results">
          {activeFilters.map((filter) => <button type="button" key={filter.key} className="org-chip" onClick={filter.clear} aria-label={`Remove filter ${filter.label}`}>{filter.label} <X size={14} aria-hidden="true" /></button>)}
        </div>}

      {!loading && !list.error && visible.length > 0 && <PickBar label={total > PICK_MAX ? `Select the first ${PICK_MAX.toLocaleString()} files` : `Select all ${many(total)}`} picked={picked.size} total={total} all={allPicked} busy={pickingAll} onAll={() => { void pickAll(); }} onNone={() => setPicked(new Map())} />}

      <div className="org-list">
        {list.error && !isAllProtected(list.error) && !missing && <div className="scn-note err" role="alert"><XCircle size={16} aria-hidden="true" /><span>{list.error.code === "E_INTERNAL" ? "Something unexpected went wrong." : list.error.message}</span><button className="btn sm" onClick={list.reload}>Try Again</button></div>}
        {loading ? <div className="scn-skeletons" aria-label="Loading files" role="status">{Array.from({ length: 6 }, (_, index) => <i key={index} />)}</div>
          : isAllProtected(todo.error) && inTodo ? <div className="scn-empty"><ProtectedNotice className="" /></div>
          : list.error ? null : !visible.length ? <div className="scn-empty">
            {narrowed || kind
              ? <><b>{query && activeFilters.length === 0 ? `No files named “${query}”` : "No files match"}</b>
                <button className="btn sm" onClick={() => { setQuery(""); clearFilters(); patchFilter({ kind: undefined }); }}>Clear Search and Filters</button></>
              : focus === "large" ? <><b>No large files</b><p>Nothing in this folder is over {fmt(LARGE_FILE_BYTES)}.</p>
                {largeElsewhere.slice(0, 3).map((item) => <button key={item.folderId} type="button" className="btn sm" onClick={() => scope.showLocation(item.folderId)}>Show {item.count.toLocaleString()} in {item.name}</button>)}</>
              : inTodo ? <><b>Nothing to organize</b><p>Every file is already in its folder.</p></>
              : <><b>This folder has no files</b><p>Choose another folder to see its files.</p></>}
          </div> : inTodo ? <>
            <ul className="scn-rows">{shownTodo.slice(0, rows).map((item) => row(item.file, changes(item.action) ? `${placeText(folderOf(item.file.path))}, moves to ${item.to}` : `Stays, ${item.to} already has this name`))}</ul>
            {(narrowed ? shownTodo.length : todo.plan?.actionCount ?? 0) > visible.length && <ShowMore label="Show More Files" busy={rows > visible.length && !todo.complete} onClick={() => setRows(rows + 200)} />}
          </> : <>
            <ul className="scn-rows">{visible.map((file) => row(file, noteOf(file)))}</ul>
            {files.page?.next && <ShowMore label="Show More Files" busy={files.loadingMore} onClick={files.more} />}
          </>}
      </div>

      {picked.size === 0 ? <div className="org-foot" role="region" aria-label="Organize">
        <div className="org-btns">
          {!inTodo && !typeOnly && (focus || kind || narrowed) ? <button type="button" className="btn pri" disabled={!counts.organise} onClick={showTodo}>{counts.organise === 0 ? "All Sorted" : "Show Files to Organize"}</button>
            : !exact ? <button type="button" className="btn" title="FilePorter can’t tell exactly which files match" onClick={() => { setQuery(""); clearFilters(); }}>
              {query && Object.keys(filters).length ? "Clear Search and Filters to Organize" : query ? "Clear Search to Organize" : "Clear Filters to Organize"}</button>
            : <button type="button" className="btn pri" disabled={!movable || organise.busy} onClick={openPlan}>
              {organise.busy ? "Opening the Preview…" : movable === undefined ? (list.error ? "Nothing to Organize" : "Counting…") : movable ? `Organize ${movable.toLocaleString()} ${movable === 1 ? "File" : "Files"}…`
                : counts.organise === 0 ? "All Sorted" : "Nothing to Organize"}</button>}
        </div>
        <p className="org-fact">{movable ? typeOnly || (inTodo && kind) ? `Moves them into the ${CATEGORY_LABELS[kind as FileKind]} folder in ${place}. You see a preview first. ` : `Moves files into folders by type in ${place}, like Images or Audio. You see a preview first. ` : ""}Scanned {agoText(summary.finishedAt)}. <button type="button" className="org-link" disabled={busy} onClick={() => { void start(); }}>Rescan</button></p>
      </div> : <div className="org-foot" role="region" aria-label="Selected files">
        <div className="org-selline"><b>{many(picked.size)}, {fmt([...picked.values()].reduce((sum, file) => sum + file.sizeBytes, 0))}</b><span>{picked.size === 1 ? "goes" : "go"} to</span>
          <label className="org-pop"><select id="scn-action" aria-label="Where the selected files go" value={goal} onChange={(e) => setTarget(e.target.value as Target)}>
            {canSort && <option value="type">{typeFolder ? `The ${typeFolder} folder` : "Folders by type"}</option>}
            {canClean && <><option value="moveToFolder">A review folder</option><option value="archive">A zip archive</option><option value="trash">{trashLabel}</option></>}
          </select><ChevronsUpDown size={16} aria-hidden="true" /></label>
          {goal === "archive" && <input type="text" aria-label="Archive name" placeholder="Archive name" value={archiveName} onChange={(e) => setArchiveName(e.target.value)} />}
        </div>
        <div className="org-btns">
          <button className="btn pri" disabled={cleanup.busy || organise.busy || (goal === "archive" && !archiveName.trim()) || (goal === "type" && (!policy || sortable === 0))} onClick={() => previewPicked(goal)}>
            {goal === "type" ? (typeFolder ? `Move to ${typeFolder}…` : "Move into Folders…") : goal === "trash" ? `Move to ${trashLabel}…` : goal === "archive" ? "Zip Them…" : "Move to Review Folder…"}</button>
        </div>
        <p className="org-fact">{goal === "type" ? (sortable === 0 ? `${picked.size === 1 ? "This file is" : "These files are"} already in place, or part of a code project that stays together.`
          : `${typeFolder ? `The ${typeFolder} folder is` : "The folders are"} in ${place}.${sortable !== undefined && sortable < picked.size ? ` ${many(picked.size - sortable)} already in place ${picked.size - sortable === 1 ? "stays" : "stay"}.` : ""} You see a preview first.`)
          : goal === "moveToFolder" ? "Set aside in one folder, so you can look through them later. You see a preview first." : goal === "archive" ? "Packed into one zip, then the originals go to the " + trashLabel + ". You see a preview first." : "You see a preview first, and can put them back."}</p>
      </div>}
    </>}
  </>;

  return <div className="scn-page">
    {cleanup.open ? <PlanScreen flow={cleanup} place={place} /> : organise.open ? <PlanScreen flow={organise} place={place} /> : !duplicatesTab && main}
    {duplicatesOpened.current && <div className="org-pane" hidden={!duplicatesTab || planOpen}><LiveDuplicates shown={state.page === "scan" && duplicatesTab && !planOpen} /></div>}
  </div>;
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
function FileRow({ file, note, selected, onSelect, load, fileManager, onError }: {
  file: FileItem; note: ReactNode; selected: boolean; onSelect: (on: boolean) => void;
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
  const placeText = usePlaceText();
  const [size] = useFileViewSize();
  const pictured = ["image", "video", "document"].includes(file.fileKind) && !file.isPlaceholder && !file.isSymlink;
  const preview = { id: file.id, name: file.name, kind: file.fileKind, size: file.sizeBytes, path: file.path, ...(pictured ? { thumbnailId: file.id } : {}) };
  return <li className={cx("scn-row", selected && "selected")} data-kind={file.fileKind}>
    <div className="scn-line">
      <label className="org-check">
        <input type="checkbox" aria-label={`Select ${file.name}`} checked={selected} onChange={(e) => onSelect(e.target.checked)} /></label>
      {size === "large" ? <FilePreview load={load} file={preview} /> : <i className="org-square" style={{ background: KIND_SQUARES[file.fileKind] }} aria-hidden="true" />}
      <span className="org-row-text"><b title={file.name}>{file.name}</b><span>{note}</span></span>
      <span className="org-figs"><b>{fmt(file.sizeBytes)}</b><span>{dayText(modified)}</span></span>
      <button type="button" className="org-chev" aria-label={`Details for ${file.name}`} aria-expanded={open} onClick={() => setOpen(!open)}><Chevron size={18} aria-hidden="true" /></button>
    </div>
    {open && <div className="scn-more">
      {pictured && size !== "large" && <FilePreview load={load} file={preview} />}
      <DupDetails rows={[["Type", fileType(file.name)], ["Location", placeText(folderOf(file.path)), "path"], ["Changed", fileDate(modified)],
        ...(detail?.file.createdAt ? [["Created", fileDate(detail.file.createdAt)] as [string, string]] : []),
        ...(detail?.addedAt ? [["Added", fileDate(detail.addedAt)] as [string, string]] : []),
        ...(detail ? [["Permissions", detail.isReadOnly ? "You can only read" : "You can read and write"] as [string, string]] : []),
        ...(file.isPlaceholder ? [["Storage", "In the cloud, not downloaded"] as [string, string]] : [])]} />
      <button type="button" className="btn sm" onClick={() => { api.filesReveal({ id: file.id }).catch((e: unknown) => onError(toAppError(e))); }}>Show in {fileManager}</button>
    </div>}
  </li>;
}
