// Organize → Duplicates: identical files, folders that can be rebuilt and whole identical folders.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { CopyContext } from "@bindings/CopyContext";
import type { DuplicateAction } from "@bindings/DuplicateAction";
import type { DuplicateGroup } from "@bindings/DuplicateGroup";
import type { DuplicateScope } from "@bindings/DuplicateScope";
import type { DuplicatesPage } from "@bindings/DuplicatesPage";
import type { FolderDuplicateSet } from "@bindings/FolderDuplicateSet";
import type { KeepPolicy } from "@bindings/KeepPolicy";
import type { OpProgress } from "@bindings/OpProgress";
import type { RegenerableFolders } from "@bindings/RegenerableFolders";
import type { ScanSummary } from "@bindings/ScanSummary";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { track } from "../backend/events";
import { hasCommand } from "../backend/features";
import { agoText, dayText } from "../components/organize/ago";
import { cx } from "../lib/cx";
import { ALL_CONTEXTS, carrySelection, CONFIDENCE, CONTEXT_LABELS, initialSelection } from "../lib/duplicates";
import { fmt } from "../lib/format";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { folderOf, lastName } from "../components/organize/planText";
import { useApp } from "../state/AppContext";
import { createCell, useCell, type Cell } from "../state/cell";
import { PlanScreen, PlanStatus, usePlanFlow } from "./LivePlan";

type Section = "copies" | "regenerable" | "folders";
const SECTIONS: [Section, string, string][] = [["copies", "Files", "duplicates_list"], ["regenerable", "Rebuildable folders", "regenerable_folders_list"], ["folders", "Folders", "folder_duplicates_list"]];
type PageMeta = Omit<DuplicatesPage, "items" | "nextCursor">;
const KEEP_POLICIES: { value: KeepPolicy; label: string }[] = [
  { value: "oldest", label: "Oldest" }, { value: "newest", label: "Newest" }, { value: "shortestPath", label: "Shortest path" }, { value: "inFolder", label: "In a folder" },
];
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
/** When each duplicate check finished. The backend doesn't keep the time, so it is known for this session only. */
const checkedAt = new Map<string, number>();

/** `shown` is true while the Duplicates tab is on screen; `active` marks its open section. */
interface SectionProps { scan: ScanSummary; shown: boolean; active: boolean; pills: ReactNode; onCount: (section: Section, count: number) => void }

function Tick({ checked, disabled, label, title, onChange }: { checked: boolean; disabled?: boolean; label: string; title?: string; onChange: (on: boolean) => void }) {
  return <label className="org-check" title={title}><input type="checkbox" aria-label={label} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /></label>;
}

/** A group of copies: closed it says what happens to it, open it lists every copy with a tick box. */
function GroupRow({ name, about, size, each, open, onToggle, children }: { name: string; about: string; size: string; each: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  const Chevron = open ? ChevronUp : ChevronDown;
  return <li className="scn-row" aria-label={name}>
    <button type="button" className="scn-line" aria-expanded={open} onClick={onToggle}>
      <span className="org-row-text"><b title={name}>{name}</b><span>{about}</span></span>
      <span className="org-figs"><b>{size}</b><span>{each}</span></span>
      <Chevron size={18} aria-hidden="true" className="org-chev" />
    </button>
    {open && <div className="dup-panel">{children}</div>}
  </li>;
}

function CopyLine({ name, about, path, checked, locked, disabled, onChange }: { name: string; about: string; path: string; checked: boolean; locked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return <li className="dup-copy"><Tick checked={checked} disabled={disabled || locked} label={`Remove the copy in ${name}`} title={locked ? "One copy always stays" : undefined} onChange={onChange} />
    <span className="org-row-text"><b title={path}>{name}</b><span>{about}</span></span></li>;
}

function CheckLine({ progress, where, onStop }: { progress: Cell<OpProgress | null>; where: string; onStop: () => void }) {
  const now = useCell(progress);
  const percent = now?.total ? Math.min(100, Math.round((now.completed / now.total) * 100)) : undefined;
  return <div className="scope-empty" role="status"><b>Comparing files in {where}</b>
    <p>{now ? `${now.completed.toLocaleString()}${now.total !== undefined ? ` of ${now.total.toLocaleString()}` : ""} files` : "Starting…"}</p>
    <div className={cx("scn-progress", percent === undefined && "indeterminate")} role="progressbar" aria-label="Duplicate check" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={percent === undefined ? undefined : { width: `${percent}%` }} /></div>
    <div className="org-btns"><button type="button" className="btn" onClick={onStop}>Stop</button></div></div>;
}

function ExactCopies({ scan, shown, active, pills, onCount }: SectionProps) {
  const { state } = useApp();
  const ping = state.backend?.ping;
  const [scope, setScope] = useState<DuplicateScope>(state.scopes.cleanup?.kind === "all" ? "allFolders" : "scan");
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [contexts, setContexts] = useState<CopyContext[]>(["user"]);
  const [allSizes, setAllSizes] = useState(false);
  const [includeKept, setIncludeKept] = useState(false);
  const [keepPolicy, setKeepPolicy] = useState<KeepPolicy>("oldest");
  const [keepFolder, setKeepFolder] = useState("");
  const [appliedKeepFolder, setAppliedKeepFolder] = useState("");
  const [action, setAction] = useState<DuplicateAction>("trash");
  const [loadingMore, setLoadingMore] = useState(false);
  const [finding, setFinding] = useState<string | null>(null);
  const [progress] = useState(() => createCell<OpProgress | null>(null));
  /** Why the last check didn't finish. */
  const [checkNote, setCheckNote] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [revision, setRevision] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [options, setOptions] = useState(false);
  const autoChecked = useRef(new Set<string>());
  /** The question behind the list on screen: asking it again keeps the ticks. */
  const listed = useRef<object | null>(null);
  const key = `${scan.scanId}:${scope}`;
  const flow = usePlanFlow(() => setRevision((value) => value + 1), () => setRevision((value) => value + 1));
  const trashLabel = state.backend?.capabilities.trashLabel ?? "Trash";
  const fail = useCallback((e: unknown) => setError(toAppError(e)), []);
  const scoped = useMemo(() => ({ scanId: scan.scanId, ...(scope === "allFolders" ? { scope } : {}) }), [scan.scanId, scope]);
  const request = useMemo(() => ({
    ...scoped,
    ...(contexts.length === 1 && contexts[0] === "user" ? {} : { contexts }),
    ...(allSizes ? { minSizeBytes: 0 } : {}), ...(includeKept ? { includeKept: true } : {}),
    keepPolicy, ...(keepPolicy === "inFolder" && appliedKeepFolder ? { keepFolderPath: appliedKeepFolder } : {}),
  }), [scoped, contexts, allSizes, includeKept, keepPolicy, appliedKeepFolder]);

  const followed = useRef<string | null>(null);
  const follow = useCallback((operationId: string) => {
    if (followed.current === operationId) return;
    followed.current = operationId;
    setFinding(operationId);
    let stop = () => {};
    stop = track(operationId, (event) => {
      if (event.name === "op://progress") progress.set(event.payload);
      if (event.name === "op://completed") {
        const { status, error: failure } = event.payload;
        setFinding(null);
        progress.set(null);
        if (status === "completed") checkedAt.set(key, Date.now());
        else setCheckNote(checkEnded(status, failure));
        setRevision((value) => value + 1);
        queueMicrotask(() => stop());
      }
    });
  }, [key, progress]);
  const find = useCallback(async () => {
    setError(null);
    setCheckNote(null);
    try {
      const running = hasCommand(ping, "duplicates_check_status") ? await api.duplicatesCheckStatus(scoped) : null;
      if (running?.progress) progress.set(running.progress);
      follow(running?.operationId ?? (await api.duplicatesFind(scoped)).operationId);
    } catch (e) { setCheckNote(checkEnded("failed", toAppError(e))); }
  }, [scoped, follow, ping, progress]);

  useEffect(() => {
    if (!hasCommand(ping, "duplicates_check_status")) return;
    let live = true;
    api.duplicatesCheckStatus(scoped).then((running) => {
      if (!live || !running) return;
      if (running.progress) progress.set(running.progress);
      follow(running.operationId);
    }).catch((e: unknown) => { if (live) fail(e); });
    return () => { live = false; };
  }, [scoped, follow, fail, ping, progress]);
  useEffect(() => { api.settingsGet().then((settings) => setAction(settings.defaultDuplicateAction)).catch(fail); }, [fail]);

  useEffect(() => {
    let live = true;
    flow.setPlan(null);
    setError(null);
    api.duplicatesList({ ...request, limit: 50 }).then((page) => {
      if (!live) return;
      const { items, nextCursor: next, ...rest } = page;
      setGroups(rest.checked ? items : null);
      setMeta(rest);
      setNextCursor(next);
      const again = listed.current === request;
      listed.current = request;
      setSelected((previous) => again ? carrySelection(items, previous) : initialSelection(items, {}));
      setOpenId((open) => again && (open === null || items.some((group) => group.groupId === open)) ? open : items[0]?.groupId ?? null);
      if (rest.checked) onCount("copies", rest.groupCount);
      if (!rest.checked && !autoChecked.current.has(key)) {
        autoChecked.current.add(key);
        void find();
      }
    }).catch((e: unknown) => { if (live) fail(e); });
    return () => { live = false; };
  }, [request, revision]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await api.duplicatesList({ ...request, cursor: nextCursor, limit: 50 });
      setGroups((previous) => [...(previous ?? []), ...page.items]);
      setSelected((previous) => initialSelection(page.items, previous));
      setNextCursor(page.nextCursor);
    } catch (e) { fail(e); } finally { setLoadingMore(false); }
  };
  const keep = async (group: DuplicateGroup, on: boolean) => {
    setError(null);
    try {
      await (on ? api.duplicatesKeepGroup : api.duplicatesUnkeepGroup)({ scanId: scan.scanId, groupId: group.groupId });
      setSelected((previous) => { const next = { ...previous }; for (const file of group.files) delete next[file.id]; return next; });
      setRevision((value) => value + 1);
    } catch (e) { fail(e); }
  };

  const busy = flow.busy || !!finding;
  const list = groups ?? [];
  const chosen = list.flatMap((group) => group.files).filter((file) => selected[file.id]);
  const pick = (choose: (group: DuplicateGroup, id: string) => boolean) =>
    setSelected(Object.fromEntries(list.flatMap((group) => group.files.map((file) => [file.id, choose(group, file.id)]))));
  const preview = () => {
    const ids = chosen.map((file) => file.id);
    void flow.preview((only) => api.duplicatesPreview({ ...scoped, fileIds: only ?? ids, action }));
  };
  useRemoveShortcut(preview, shown && active && !flow.open && !busy && chosen.length > 0);
  const showContext = (context: CopyContext, on: boolean) => setContexts((previous) => ALL_CONTEXTS.filter((item) => item === "user" || (item === context ? on : previous.includes(item))));
  const hidden = (context: CopyContext) => meta?.contextCounts.find((entry) => entry.context === context)?.groupCount ?? 0;
  const place = scope === "allFolders" ? "all folders" : scan.folderName;
  const switches: [string, string, boolean, (on: boolean) => void][] = [
    ["Project files", `${plural(hidden("project"), "group")}. Removing them can break a project`, contexts.includes("project"), (on) => showContext("project", on)],
    ["Dependency files", plural(hidden("dependency"), "group"), contexts.includes("dependency"), (on) => showContext("dependency", on)],
    ["Small files", allSizes ? "Every size is shown" : `${plural(meta?.smallGroupCount ?? 0, "group")} hidden`, allSizes, setAllSizes],
    ["Groups you kept", includeKept ? "Shown" : `${plural(meta?.keptGroupCount ?? 0, "group")} hidden`, includeKept, setIncludeKept],
  ];

  if (!active) return null;
  if (flow.open) return <PlanScreen flow={flow} place={place} />;
  return <>
    <p className="org-sub">{finding ? "Only files with exactly the same content count" : groups === null ? "Find files with exactly the same content" : meta && list.length ? `${fmt(meta.recoverableBytes)} you could recover from ${plural(meta.groupCount, "group")}` : "Every file is one of a kind"}</p>
    {pills}
    <PlanStatus flow={flow} />
    {error && <div className="scn-note err" role="alert"><span>{error.message}</span><button type="button" className="btn sm" onClick={() => setRevision((value) => value + 1)}>Try Again</button></div>}
    {checkNote && !finding && <div className="scn-note err" role="alert"><span>{checkNote}</span></div>}
    <div className="org-list">
      {options && <section className="scn-opts" aria-label="Options">
        <label className="org-field"><b>Look in</b><span className="org-pop"><select id="dup-scope" value={scope} disabled={busy} onChange={(e) => setScope(e.target.value as DuplicateScope)}>
          <option value="scan">{scan.folderName}</option><option value="allFolders">All folders</option></select><ChevronsUpDown size={16} aria-hidden="true" /></span></label>
        <label className="org-field"><b>Copy to keep</b><span className="org-pop"><select id="keep-policy" value={keepPolicy} disabled={busy} onChange={(e) => { setKeepPolicy(e.target.value as KeepPolicy); setAppliedKeepFolder(""); }}>
          {KEEP_POLICIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><ChevronsUpDown size={16} aria-hidden="true" /></span></label>
        {keepPolicy === "inFolder" && <form className="org-field" onSubmit={(e) => { e.preventDefault(); setAppliedKeepFolder(keepFolder.trim()); }}>
          <input type="text" aria-label="Folder to keep copies in" placeholder="Folder name, e.g. Photos" value={keepFolder} onChange={(e) => setKeepFolder(e.target.value)} /><button className="btn sm" disabled={busy || !keepFolder.trim()}>Use</button></form>}
        <label className="org-field"><b>Extra copies go to</b><span className="org-pop"><select id="dup-action" value={action} onChange={(e) => setAction(e.target.value as DuplicateAction)}>
          <option value="trash">{trashLabel}</option><option value="moveToReview">Review folder</option></select><ChevronsUpDown size={16} aria-hidden="true" /></span></label>
        {switches.map(([label, about, on, set]) => <div key={label} className="org-field"><b>{label}<span>{about}</span></b>
          <button type="button" className={cx("toggle", on && "on")} role="switch" aria-checked={on} aria-label={label} disabled={busy} onClick={() => set(!on)} /></div>)}
      </section>}
      {finding ? <CheckLine progress={progress} where={place} onStop={() => { api.operationCancel({ operationId: finding }).catch(fail); }} />
        : !meta && !error ? <div className="scn-skeletons" role="status" aria-label="Loading duplicates">{Array.from({ length: 5 }, (_, index) => <i key={index} />)}</div>
        : groups === null ? <div className="scn-empty"><b>Not checked yet</b><p>FilePorter compares what is inside the files, not only their names.</p></div>
        : !list.length ? <div className="scn-empty"><b>No duplicate files</b></div>
        : <ul className="scn-rows">{list.map((group) => {
          const removing = group.files.filter((file) => selected[file.id]).length;
          const caution = group.confidence === "safe" ? "" : `. ${CONFIDENCE[group.confidence].label}`;
          return <GroupRow key={group.groupId} name={group.files[0]?.name ?? "Copies"} size={fmt(group.recoverableBytes)} each={`${fmt(group.sizeBytes)} each`}
            about={`${plural(group.fileCount, "copy", "copies")}, ${group.kept ? "you keep them all" : removing ? `removing ${removing}` : "keeping all for now"}${caution}`}
            open={openId === group.groupId} onToggle={() => setOpenId(openId === group.groupId ? null : group.groupId)}>
            <p>{group.kept ? "You chose to keep every copy" : "Untick a copy to keep it"}. {group.reason}.</p>
            <ul>{group.files.map((file) => {
              const on = !!selected[file.id];
              return <CopyLine key={file.id} name={file.path ? lastName(folderOf(file.path)) : file.location[file.location.length - 1] ?? scan.folderName} path={file.path}
                about={[dayText(file.modifiedAt), file.name !== group.files[0].name && file.name, on ? "remove" : file.id === group.suggestedKeepId ? "keep, suggested" : "keep"].filter(Boolean).join(", ")}
                checked={on} locked={!on && removing >= group.fileCount - 1} disabled={busy || group.kept} onChange={(value) => setSelected((previous) => ({ ...previous, [file.id]: value }))} />;
            })}</ul>
            {group.fileCount > group.files.length && <p>{(group.fileCount - group.files.length).toLocaleString()} more copies aren’t listed and stay.</p>}
            <p><button type="button" className="btn sm" disabled={busy} onClick={() => { void keep(group, !group.kept); }}>{group.kept ? "Stop Keeping" : "Keep All Copies"}</button></p>
          </GroupRow>;
        })}</ul>}
      {!finding && nextCursor && <button type="button" className="btn sm org-more" disabled={loadingMore} onClick={() => { void loadMore(); }}>{loadingMore ? "Loading…" : "Show More Groups"}</button>}
    </div>
    {!finding && <div className="org-foot"><div className="org-btns">
      {groups === null ? <button type="button" className="btn pri" onClick={() => { void find(); }}>Check for Duplicates</button>
        : chosen.length ? <>
          <button type="button" className="btn pri" disabled={busy} title={fmt(chosen.reduce((sum, file) => sum + file.sizeBytes, 0))} onClick={preview}>{`Review ${chosen.length.toLocaleString()} for ${action === "trash" ? trashLabel : "a Folder"}…`}</button>
          <button type="button" className="btn" disabled={busy} onClick={() => pick(() => false)}>Clear</button></>
        : <button type="button" className="btn pri" disabled={busy || !list.length} onClick={() => pick((group, id) => !group.kept && id !== group.suggestedKeepId)}>Select Extra Copies</button>}
    </div>
    <p className="org-fact">{groups !== null && <>{checkedAt.has(key) ? `Checked ${agoText(checkedAt.get(key)!)}. ` : ""}<button type="button" className="org-link" disabled={busy} onClick={() => { void find(); }}>Check Again</button>, </>}
      <button type="button" className="org-link" aria-expanded={options} onClick={() => setOptions(!options)}>{options ? "Hide Options" : "Options"}</button></p></div>}
  </>;
}

/** What to say when a duplicate check ends without finishing. */
export const checkEnded = (status: string, error?: AppError | null) =>
  status === "cancelled" ? "The check was stopped before it finished." : `The check for duplicates failed. ${error && error.code !== "E_INTERNAL" ? error.message : "Something unexpected went wrong."}`;

function RegenerableFoldersSection({ scan, shown, active, pills, onCount }: SectionProps) {
  const [data, setData] = useState<RegenerableFolders | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const listed = useRef<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  const flow = usePlanFlow(reload, reload);
  useEffect(() => {
    let live = true;
    setError(null);
    api.regenerableFoldersList({ scanId: scan.scanId }).then((value) => {
      if (!live) return;
      // Ticks stay on folders that are still there: this also answers after a rescan, when someone may be picking already.
      const same = listed.current === scan.folderId;
      listed.current = scan.folderId;
      setData(value);
      setSelected((previous) => new Set(same ? value.items.map((item) => item.relPath).filter((path) => previous.has(path)) : []));
      onCount("regenerable", value.items.length);
    }).catch((e: unknown) => { if (live) setError(toAppError(e)); });
    return () => { live = false; };
  }, [scan.scanId, revision]);
  const chosen = data?.items.filter((item) => selected.has(item.relPath)) ?? [];
  const hints = [...new Set(chosen.map((item) => item.restoreHint))];
  const review = () => {
    const paths = chosen.map((item) => item.relPath);
    void flow.preview((only) => api.regenerableFoldersPreview({ scanId: scan.scanId, folderPaths: only ?? paths }));
  };
  useRemoveShortcut(review, shown && active && !flow.open && !flow.busy && chosen.length > 0);
  if (!active) return null;
  if (flow.open) return <PlanScreen flow={flow} place={scan.folderName} />;
  return <>
    <p className="org-sub">Folders your tools can build again</p>
    {pills}
    <PlanStatus flow={flow} />
    {error && <div className="scn-note err" role="alert"><span>{error.message}</span><button type="button" className="btn sm" onClick={reload}>Try Again</button></div>}
    <div className="org-list">{!data ? !error && <p className="org-fact" role="status">Looking for project folders…</p> : !data.items.length ? <div className="scn-empty"><b>Nothing here</b><p>No folders like node_modules or build output in {scan.folderName}.</p></div>
      : <ul className="scn-rows">{data.items.map((item) => <li key={item.relPath} className="scn-row"><div className="scn-line">
        <Tick checked={selected.has(item.relPath)} label={`Select ${item.name} in ${item.projectName}`} disabled={flow.busy} onChange={(on) => setSelected((previous) => { const next = new Set(previous); if (on) next.add(item.relPath); else next.delete(item.relPath); return next; })} />
        <span className="org-row-text"><b title={item.path}>{item.name}</b><span>{item.projectName}, rebuild with {item.restoreHint}</span></span>
        <span className="org-figs"><b>{fmt(item.sizeBytes)}</b><span>{plural(item.fileCount, "file")}</span></span></div></li>)}</ul>}</div>
    <div className="org-foot"><div className="org-btns"><button type="button" className="btn pri" disabled={flow.busy || !chosen.length} onClick={review}>{chosen.length ? `Review ${chosen.length} for Removal…` : "Review for Removal"}</button></div>
      <p className="org-fact">{hints.length ? `Run ${hints.join(" or ")} before you use ${chosen.length === 1 ? "this project" : "these projects"} again.` : "Each row shows how to get the folder back."}</p></div>
  </>;
}

function IdenticalFoldersSection({ scan, shown, active, pills, onCount }: SectionProps) {
  const [sets, setSets] = useState<FolderDuplicateSet[] | null>(null);
  const [meta, setMeta] = useState<{ setCount: number; recoverableBytes: number; checked: boolean } | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  /** The copies to remove where the person changed the suggestion, by the exact folders of a set: a set that changed on disk starts over. */
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = () => setRevision((value) => value + 1);
  const flow = usePlanFlow(reload, reload);
  const pathsOf = (set: FolderDuplicateSet) => set.folders.map((folder) => folder.relPath);
  const keyOf = (set: FolderDuplicateSet) => pathsOf(set).join("\n");
  const removals = (set: FolderDuplicateSet) => choices[keyOf(set)] ?? pathsOf(set).filter((path) => path !== set.suggestedKeepRelPath);
  useEffect(() => { setChoices({}); }, [scan.folderId]);
  // Found from the file check, so look again when this opens after one.
  useEffect(() => {
    if (!active && meta) return;
    let live = true;
    setError(null);
    api.folderDuplicatesList({ scanId: scan.scanId, limit: 50 }).then(({ items, nextCursor: next, ...rest }) => {
      if (!live) return;
      setSets(items);
      setMeta(rest);
      setNextCursor(next);
      setOpenId((open) => items.some((set) => set.setId === open) ? open : items[0]?.setId ?? null);
      if (rest.checked) onCount("folders", rest.setCount);
    }).catch((e: unknown) => { if (live) setError(toAppError(e)); });
    return () => { live = false; };
  }, [scan.scanId, revision, active]);
  const loadMore = async () => {
    try {
      const page = await api.folderDuplicatesList({ scanId: scan.scanId, cursor: nextCursor, limit: 50 });
      setSets((previous) => [...(previous ?? []), ...page.items]);
      setNextCursor(page.nextCursor);
    } catch (e) { setError(toAppError(e)); }
  };
  const chosen = (sets ?? []).flatMap(removals);
  const review = () => { void flow.preview((only) => api.folderDuplicatesPreview({ scanId: scan.scanId, folderPaths: only ?? chosen })); };
  useRemoveShortcut(review, shown && active && !flow.open && !flow.busy && chosen.length > 0);
  if (!active) return null;
  if (flow.open) return <PlanScreen flow={flow} place={scan.folderName} />;
  return <>
    <p className="org-sub">Whole folders that match exactly</p>
    {pills}
    <PlanStatus flow={flow} />
    {error && <div className="scn-note err" role="alert"><span>{error.message}</span><button type="button" className="btn sm" onClick={reload}>Try Again</button></div>}
    <div className="org-list">{!meta ? !error && <p className="org-fact" role="status">Looking for identical folders…</p>
      : !meta.checked ? <div className="scn-empty"><b>Not checked yet</b><p>Check for duplicates under Files first. Identical folders are found from it.</p></div>
      : !sets?.length ? <div className="scn-empty"><b>No identical folders</b></div>
      : <ul className="scn-rows">{sets.map((set) => {
        const going = removals(set), removing = going.length;
        return <GroupRow key={set.setId} name={set.folders[0]?.name ?? "Folder"} size={fmt(set.recoverableBytes)} each={`${fmt(set.sizeBytes)} each`}
          about={`${plural(set.folders.length, "copy", "copies")}, ${plural(set.fileCount, "file")} each, ${removing ? `removing ${removing}` : "keeping all for now"}`}
          open={openId === set.setId} onToggle={() => setOpenId(openId === set.setId ? null : set.setId)}>
          <p>Untick a copy to keep it</p>
          <ul>{set.folders.map((folder) => {
            const on = going.includes(folder.relPath);
            return <CopyLine key={folder.relPath} name={folder.relPath} path={folder.relPath} about={`${folder.context === "user" ? "" : `${CONTEXT_LABELS[folder.context]}, `}${on ? "remove" : folder.relPath === set.suggestedKeepRelPath ? "keep, suggested" : "keep"}`}
              checked={on} locked={!on && removing >= set.folders.length - 1} disabled={flow.busy}
              onChange={(value) => setChoices((previous) => ({ ...previous, [keyOf(set)]: value ? [...going, folder.relPath] : going.filter((path) => path !== folder.relPath) }))} />;
          })}</ul>
        </GroupRow>;
      })}</ul>}
      {nextCursor && <button type="button" className="btn sm org-more" onClick={() => { void loadMore(); }}>Show More Folders</button>}</div>
    <div className="org-foot"><div className="org-btns">
      <button type="button" className="btn pri" disabled={flow.busy || !chosen.length} onClick={review}>
        {chosen.length ? `Review ${chosen.length} for Removal…` : "Review for Removal"}</button>
      {chosen.length > 0 && <button type="button" className="btn" onClick={() => setChoices((previous) => ({ ...previous, ...Object.fromEntries((sets ?? []).map((set) => [keyOf(set), []])) }))}>Clear</button>}</div>
      <p className="org-fact">One copy of each folder stays.</p></div>
  </>;
}

export function LiveDuplicates({ shown }: { shown: boolean }) {
  const { state } = useApp();
  // The Organize scope decides the scan; "Entire computer" compares against every allowed folder.
  const scan = state.liveScan.summary;
  const [section, setSection] = useState<Section>("copies");
  const [counts, setCounts] = useState<Partial<Record<Section, number>>>({});
  const count = useCallback((id: Section, value: number) => setCounts((previous) => ({ ...previous, [id]: value })), []);
  if (!scan) return null;
  const has = (command: string) => command === "duplicates_list" || hasCommand(state.backend?.ping, command);
  const pills = <div className="scn-chips" role="tablist" aria-label="Duplicates">{SECTIONS.filter(([, , command]) => has(command)).map(([id, label]) =>
    <button key={id} type="button" role="tab" aria-selected={section === id} className={cx("scn-chip", section === id && "on")} onClick={() => setSection(id)}>{label}{counts[id] !== undefined && <span className="scn-chip-n">{counts[id]!.toLocaleString()}</span>}</button>)}</div>;
  const shared = { scan, shown, pills, onCount: count };
  return <div className="dup-page">
    <ExactCopies {...shared} active={section === "copies"} />
    {has("regenerable_folders_list") && <RegenerableFoldersSection {...shared} active={section === "regenerable"} />}
    {has("folder_duplicates_list") && <IdenticalFoldersSection {...shared} active={section === "folders"} />}
  </div>;
}
