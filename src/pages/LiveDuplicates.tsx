// Organize → Duplicates: identical files and whole identical folders. Folders that can be rebuilt belong to Clean.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { DuplicateAction } from "@bindings/DuplicateAction";
import type { DuplicateGroup } from "@bindings/DuplicateGroup";
import type { DuplicateScope } from "@bindings/DuplicateScope";
import type { DuplicatesListRequest } from "@bindings/DuplicatesListRequest";
import type { DuplicatesPage } from "@bindings/DuplicatesPage";
import type { FolderDuplicateSet } from "@bindings/FolderDuplicateSet";
import type { KeepPolicy } from "@bindings/KeepPolicy";
import type { OpProgress } from "@bindings/OpProgress";
import type { ScanSummary } from "@bindings/ScanSummary";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { track } from "../backend/events";
import { hasCommand } from "../backend/features";
import { PickBar } from "../components/organize/PickBar";
import { agoText, dayText } from "../components/organize/ago";
import { cx } from "../lib/cx";
import { ALL_CONTEXTS, carrySelection, CONFIDENCE, CONTEXT_LABELS, initialSelection } from "../lib/duplicates";
import { fmt } from "../lib/format";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { folderOf, lastName } from "../components/organize/planText";
import { useApp } from "../state/AppContext";
import { createCell, useCell, type Cell } from "../state/cell";
import { PlanScreen, PlanStatus, usePlanFlow } from "./LivePlan";

type Section = "copies" | "folders";
const SECTIONS: [Section, string, string][] = [["copies", "Files", "duplicates_list"], ["folders", "Folders", "folder_duplicates_list"]];
type PageMeta = Omit<DuplicatesPage, "items" | "nextCursor">;
const KEEP_POLICIES: { value: KeepPolicy; label: string }[] = [
  { value: "oldest", label: "Keep the oldest copy" }, { value: "newest", label: "Keep the newest copy" }, { value: "shortestPath", label: "Keep the copy nearest the top" }, { value: "inFolder", label: "Keep the copy in a folder…" },
];
/** Which groups are on show: the person's own files, every copy there is, or the groups they chose to keep. */
type Show = "yours" | "all" | "kept";
const SHOW: Record<Show, Pick<DuplicatesListRequest, "contexts" | "minSizeBytes" | "includeKept">> = {
  yours: {}, all: { contexts: [...ALL_CONTEXTS], minSizeBytes: 0 }, kept: { contexts: [...ALL_CONTEXTS], minSizeBytes: 0, includeKept: true },
};
const PAGE = 50;
/** The biggest page the backend gives; kept groups have to be picked out of all the others. */
const PAGE_MAX = 200;
/** Nothing to remove here: the person keeps every copy, or a code project or program needs them. */
const fixed = (group: DuplicateGroup) => group.kept || group.context !== "user";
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

const intoView = (element: HTMLElement | null) => element?.scrollIntoView({ block: "nearest" });

function CopyLine({ name, about, path, checked, locked, disabled, plain = false, onChange }: { /** Nothing to choose here. */ plain?: boolean; name: string; about: string; path: string; checked: boolean; locked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return <li className="dup-copy">{!plain && <Tick checked={checked} disabled={disabled || locked} label={`Remove the copy in ${name}`} title={locked ? "One copy always stays" : undefined} onChange={onChange} />}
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
  const { state, toast } = useApp();
  const ping = state.backend?.ping;
  // The whole computer is compared together; a folder on its own.
  const scope: DuplicateScope = state.scopes.cleanup?.kind === "all" ? "allFolders" : "scan";
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [meta, setMeta] = useState<PageMeta | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [show, setShow] = useState<Show>("yours");
  /** The group whose "keep every copy" is waiting for a yes. */
  const [asking, setAsking] = useState<string | null>(null);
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
    ...SHOW[show],
    keepPolicy, ...(keepPolicy === "inFolder" && appliedKeepFolder ? { keepFolderPath: appliedKeepFolder } : {}),
  }), [scoped, show, keepPolicy, appliedKeepFolder]);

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
  // Settings → Scanning says where copies go. A new choice there counts here at once; one made here stays until then.
  const inSettings = state.page === "settings";
  const preferred = useRef<DuplicateAction | null>(null);
  useEffect(() => {
    if (inSettings) return;
    api.settingsGet().then(({ defaultDuplicateAction: next }) => { if (preferred.current !== next) { preferred.current = next; setAction(next); } }).catch(fail);
  }, [fail, inSettings]);

  useEffect(() => {
    let live = true;
    flow.setPlan(null);
    setError(null);
    const load = async () => {
      if (show !== "kept") return api.duplicatesList({ ...request, limit: PAGE });
      const found: DuplicateGroup[] = [];
      let page = await api.duplicatesList({ ...request, limit: PAGE_MAX });
      for (;;) {
        found.push(...page.items.filter((group) => group.kept));
        if (!live || !page.nextCursor || found.length >= page.keptGroupCount) return { ...page, items: found, nextCursor: undefined };
        page = await api.duplicatesList({ ...request, limit: PAGE_MAX, cursor: page.nextCursor });
      }
    };
    setAsking(null);
    load().then((page) => {
      if (!live) return;
      const { items, nextCursor: next, ...rest } = page;
      setGroups(rest.checked ? items : null);
      setMeta(rest);
      setNextCursor(next);
      const again = listed.current === request;
      listed.current = request;
      setSelected((previous) => again ? carrySelection(items, previous) : initialSelection(items, {}));
      setOpenId((open) => again && (open === null || items.some((group) => group.groupId === open)) ? open : null);
      if (rest.checked && show === "yours") onCount("copies", rest.groupCount);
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
      const page = await api.duplicatesList({ ...request, cursor: nextCursor, limit: PAGE });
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
      const name = group.files[0]?.name ?? "this file";
      if (on) toast(`Keeping every copy of ${name}`, "Undo", () => { void keep(group, false); });
      else toast(`${name} is suggested again`);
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
  const place = scope === "allFolders" ? "all folders" : scan.folderName;
  const kept = meta?.keptGroupCount ?? 0;
  const elsewhere = (meta?.contextCounts ?? []).filter((entry) => entry.context !== "user").reduce((sum, entry) => sum + entry.groupCount, 0) + (meta?.smallGroupCount ?? 0);
  // Every copy that could go: all but one of each group.
  const extras = show === "kept" ? 0 : list.reduce((sum, group) => sum + (fixed(group) ? 0 : group.files.length - 1), 0);
  const viewKept = () => setShow("kept");

  if (!active) return null;
  if (flow.open) return <PlanScreen flow={flow} place={place} />;
  return <>
    <p className="org-sub">{show === "kept" && !finding ? "You chose to keep every copy of these files" : finding ? "Only files with exactly the same content count" : groups === null ? "Find files with exactly the same content" : meta && list.length ? `${fmt(meta.recoverableBytes)} you could recover from ${plural(meta.groupCount, "group")}` : kept ? "Nothing left to remove" : "Every file is one of a kind"}</p>
    {pills}
    <PlanStatus flow={flow} />
    {error && <div className="scn-note err" role="alert"><span>{error.message}</span><button type="button" className="btn sm" onClick={() => setRevision((value) => value + 1)}>Try Again</button></div>}
    {checkNote && !finding && <div className="scn-note err" role="alert"><span>{checkNote}</span></div>}
    {groups !== null && !finding && <section className="org-tools" aria-label="Which copies">
      <label className="org-pop"><select id="dup-show" aria-label="Files on show" value={show} disabled={busy} onChange={(e) => setShow(e.target.value as Show)}>
        <option value="yours">Your files</option><option value="all">All files, projects too</option><option value="kept">{`Files you keep (${kept.toLocaleString()})`}</option></select><ChevronsUpDown size={16} aria-hidden="true" /></label>
      {show !== "kept" && <label className="org-pop"><select id="keep-policy" aria-label="Copy to keep" value={keepPolicy} disabled={busy} onChange={(e) => { setKeepPolicy(e.target.value as KeepPolicy); setAppliedKeepFolder(""); }}>
        {KEEP_POLICIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select><ChevronsUpDown size={16} aria-hidden="true" /></label>}
    </section>}
    {groups !== null && !finding && show !== "kept" && keepPolicy === "inFolder" && <form className="org-filter org-keepin" onSubmit={(e) => { e.preventDefault(); setAppliedKeepFolder(keepFolder.trim()); }}>
      <b>Folder</b><input type="text" aria-label="Folder to keep copies in" placeholder="Part of its name, like Photos" value={keepFolder} onChange={(e) => setKeepFolder(e.target.value)} /><button className="btn sm" disabled={busy || !keepFolder.trim()}>{appliedKeepFolder && appliedKeepFolder === keepFolder.trim() ? "In Use" : "Use"}</button></form>}
    {show === "all" && !finding && list.length > 0 && <p className="scn-note warn">Copies in code projects and programs’ folders are listed too, but they always stay.</p>}
    {!finding && extras > 0 && <PickBar label={`Select all ${plural(extras, "extra copy", "extra copies")}`} picked={chosen.length} total={extras} all={chosen.length >= extras} disabled={busy}
      onAll={() => pick((group, id) => !fixed(group) && id !== group.suggestedKeepId)} onNone={() => pick(() => false)} />}
    <div className="org-list">
      {finding ? <CheckLine progress={progress} where={place} onStop={() => { api.operationCancel({ operationId: finding }).catch(fail); }} />
        : !meta && !error ? <div className="scn-skeletons" role="status" aria-label="Loading duplicates">{Array.from({ length: 5 }, (_, index) => <i key={index} />)}</div>
        : groups === null ? <div className="scn-empty"><b>Not checked yet</b><p>FilePorter compares what is inside the files, not only their names.</p></div>
        : !list.length ? <div className="scn-empty">{show === "kept" ? <><b>You keep no copies on purpose</b><p>Choose Keep Every Copy on a group, and it moves here.</p><button type="button" className="btn sm" onClick={() => setShow("yours")}>Back to Duplicates</button></>
          : <><b>{kept || (show === "yours" && elsewhere) ? "No duplicates to remove" : "No duplicate files"}</b>
            {kept > 0 && <><p>You chose to keep every copy of {plural(kept, "file")}.</p><button type="button" className="btn sm" onClick={viewKept}>{kept === 1 ? "Show It" : "Show Them"}</button></>}
            {show === "yours" && elsewhere > 0 && <><p>{plural(elsewhere, "more group is", "more groups are")} small, or part of code projects and programs.</p><button type="button" className="btn sm" onClick={() => setShow("all")}>Show All Files</button></>}</>}</div>
        : <ul className="scn-rows">{list.map((group) => {
          const theirs = group.context === "project" ? "part of a code project" : group.context === "dependency" ? "part of a program" : "";
          const removing = group.files.filter((file) => selected[file.id]).length;
          const caution = group.confidence === "safe" ? "" : `. ${CONFIDENCE[group.confidence].label}`;
          return <GroupRow key={group.groupId} name={group.files[0]?.name ?? "Copies"} size={theirs ? "Stays" : fmt(group.recoverableBytes)} each={`${fmt(group.sizeBytes)} each`}
            about={theirs ? `${plural(group.fileCount, "copy", "copies")}, ${theirs}` : `${plural(group.fileCount, "copy", "copies")}, ${group.kept ? "you keep them all" : removing ? `removing ${removing}` : "keeping all for now"}${caution}`}
            open={openId === group.groupId} onToggle={() => setOpenId(openId === group.groupId ? null : group.groupId)}>
            {theirs ? <p>{group.reason}. Removing one could break something, so FilePorter leaves them alone.</p> : !group.kept && <p>Ticked copies are removed. {group.reason}.</p>}
            <ul>{group.files.map((file) => {
              const on = !!selected[file.id];
              return <CopyLine key={file.id} name={file.path ? lastName(folderOf(file.path)) : file.location[file.location.length - 1] ?? scan.folderName} path={file.path}
                about={[dayText(file.modifiedAt), file.name !== group.files[0].name && file.name, !fixed(group) && (on ? "goes" : "stays")].filter(Boolean).join(", ")}
                checked={on} locked={!on && removing >= group.fileCount - 1} disabled={busy} plain={fixed(group)} onChange={(value) => setSelected((previous) => ({ ...previous, [file.id]: value }))} />;
            })}</ul>
            {group.fileCount > group.files.length && <p>{(group.fileCount - group.files.length).toLocaleString()} more copies aren’t listed and stay.</p>}
            {theirs ? null : asking === group.groupId ? <div className="org-btns dup-ask" role="alertdialog" ref={intoView} aria-label={`Keep every copy of ${group.files[0]?.name}`}>
              <span>Keep all {plural(group.fileCount, "copy", "copies")}? FilePorter won’t suggest this file again. You find it under “Files you keep”, where you can change your mind.</span>
              <button type="button" className="btn sm pri" autoFocus disabled={busy} onClick={() => { void keep(group, true); }}>Keep Them All</button>
              <button type="button" className="btn sm" onClick={() => setAsking(null)}>Cancel</button></div>
              : <p><button type="button" className="btn sm" disabled={busy} onClick={() => { if (group.kept) void keep(group, false); else setAsking(group.groupId); }}>{group.kept ? "Suggest It Again" : "Keep Every Copy…"}</button></p>}
          </GroupRow>;
        })}</ul>}
      {!finding && nextCursor && <button type="button" className="btn sm org-more" disabled={loadingMore} onClick={() => { void loadMore(); }}>{loadingMore ? "Loading…" : "Show More Groups"}</button>}
    </div>
    {!finding && <div className="org-foot">
      {groups !== null && chosen.length > 0 && <div className="org-selline"><b>{plural(chosen.length, "copy", "copies")}, {fmt(chosen.reduce((sum, file) => sum + file.sizeBytes, 0))}</b><span>{chosen.length === 1 ? "goes" : "go"} to</span>
        <label className="org-pop"><select id="dup-action" aria-label="Where the extra copies go" value={action} onChange={(e) => setAction(e.target.value as DuplicateAction)}>
          <option value="trash">{trashLabel}</option><option value="moveToReview">A review folder</option></select><ChevronsUpDown size={16} aria-hidden="true" /></label></div>}
      {(groups === null || (show !== "kept" && list.length > 0)) && <div className="org-btns">
        {groups === null ? <button type="button" className="btn pri" onClick={() => { void find(); }}>Check for Duplicates</button>
          : <button type="button" className="btn pri" disabled={busy || !chosen.length} onClick={preview}>{chosen.length ? `Review ${plural(chosen.length, "Copy", "Copies")}…` : "Tick Copies to Remove"}</button>}
      </div>}
      {groups !== null && <p className="org-fact">{list.length > 0 && show !== "kept" && "One copy of each file always stays. "}{checkedAt.has(key) ? `Checked ${agoText(checkedAt.get(key)!)}. ` : ""}
        {show !== "kept" && kept > 0 && list.length > 0 && <>{plural(kept, "file")} you keep {kept === 1 ? "isn’t" : "aren’t"} shown. <button type="button" className="org-link" onClick={viewKept}>{kept === 1 ? "Show It" : "Show Them"}</button> </>}
        <button type="button" className="org-link" disabled={busy} title="Compares every file again" onClick={() => { void find(); }}>Check Again</button></p>}
    </div>}
  </>;
}

/** What to say when a duplicate check ends without finishing. */
export const checkEnded = (status: string, error?: AppError | null) =>
  status === "cancelled" ? "The check was stopped before it finished." : `The check for duplicates failed. ${error && error.code !== "E_INTERNAL" ? error.message : "Something unexpected went wrong."}`;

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
  const suggested = (set: FolderDuplicateSet) => pathsOf(set).filter((path) => path !== set.suggestedKeepRelPath);
  const removals = (set: FolderDuplicateSet) => choices[keyOf(set)] ?? suggested(set);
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
      setOpenId((open) => items.some((set) => set.setId === open) ? open : null);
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
  const extras = (sets ?? []).reduce((sum, set) => sum + set.folders.length - 1, 0);
  const review = () => { void flow.preview((only) => api.folderDuplicatesPreview({ scanId: scan.scanId, folderPaths: only ?? chosen })); };
  useRemoveShortcut(review, shown && active && !flow.open && !flow.busy && chosen.length > 0);
  if (!active) return null;
  if (flow.open) return <PlanScreen flow={flow} place={scan.folderName} />;
  return <>
    <p className="org-sub">Whole folders that match exactly</p>
    {pills}
    <PlanStatus flow={flow} />
    {error && <div className="scn-note err" role="alert"><span>{error.message}</span><button type="button" className="btn sm" onClick={reload}>Try Again</button></div>}
    {extras > 0 && <PickBar label={`Select all ${plural(extras, "extra folder")}`} picked={chosen.length} total={extras} all={chosen.length >= extras} disabled={flow.busy}
      onAll={() => setChoices((previous) => ({ ...previous, ...Object.fromEntries((sets ?? []).map((set) => [keyOf(set), suggested(set)])) }))}
      onNone={() => setChoices((previous) => ({ ...previous, ...Object.fromEntries((sets ?? []).map((set) => [keyOf(set), []])) }))} />}
    <div className="org-list">{!meta ? !error && <p className="org-fact" role="status">Looking for identical folders…</p>
      : !meta.checked ? <div className="scn-empty"><b>Not checked yet</b><p>Check for duplicates under Files first. Identical folders are found from it.</p></div>
      : !sets?.length ? <div className="scn-empty"><b>No identical folders</b></div>
      : <ul className="scn-rows">{sets.map((set) => {
        const going = removals(set), removing = going.length;
        return <GroupRow key={set.setId} name={set.folders[0]?.name ?? "Folder"} size={fmt(set.recoverableBytes)} each={`${fmt(set.sizeBytes)} each`}
          about={`${plural(set.folders.length, "copy", "copies")}, ${plural(set.fileCount, "file")} each, ${removing ? `removing ${removing}` : "keeping all for now"}`}
          open={openId === set.setId} onToggle={() => setOpenId(openId === set.setId ? null : set.setId)}>
          <p>Ticked copies are removed.</p>
          <ul>{set.folders.map((folder) => {
            const on = going.includes(folder.relPath);
            return <CopyLine key={folder.relPath} name={folder.relPath} path={folder.relPath} about={`${folder.context === "user" ? "" : `${CONTEXT_LABELS[folder.context]}, `}${on ? "goes" : "stays"}`}
              checked={on} locked={!on && removing >= set.folders.length - 1} disabled={flow.busy}
              onChange={(value) => setChoices((previous) => ({ ...previous, [keyOf(set)]: value ? [...going, folder.relPath] : going.filter((path) => path !== folder.relPath) }))} />;
          })}</ul>
        </GroupRow>;
      })}</ul>}
      {nextCursor && <button type="button" className="btn sm org-more" onClick={() => { void loadMore(); }}>Show More Folders</button>}</div>
    <div className="org-foot"><div className="org-btns">
      <button type="button" className="btn pri" disabled={flow.busy || !chosen.length} onClick={review}>
        {chosen.length ? `Review ${plural(chosen.length, "Folder")}…` : "Tick Folders to Remove"}</button></div>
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
    {has("folder_duplicates_list") && <IdenticalFoldersSection {...shared} active={section === "folders"} />}
  </div>;
}
