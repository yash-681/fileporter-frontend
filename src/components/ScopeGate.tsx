import { useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ChevronsUpDown } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import { useKnownScans } from "../backend/knownScans";
import { cx } from "../lib/cx";
import { isOrganizePage } from "../lib/navigation";
import { useApp } from "../state/AppContext";
import { useCell } from "../state/cell";
import { duplicatesAsList } from "../state/organizeView";
import { useGrantedFolders, useScanProgress, useScope, type ScopeApi, type ScopeWorkspace } from "../state/scope";

const files = (count: number) => `${count.toLocaleString()} ${count === 1 ? "file" : "files"}`;

function ErrorLine({ error, onDismiss }: { error: AppError; onDismiss: () => void }) {
  return <div className="scn-note err" role="alert"><span>{error.message}</span>
    <button type="button" className="btn sm" onClick={onDismiss}>Dismiss</button></div>;
}

/** First screens of Organize: nothing is loaded until the user says what to work with. */
function ScopeChooser({ scope, folders }: { scope: ScopeApi; folders: GrantedFolder[] | null }) {
  const known = useKnownScans();
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const available = (folders ?? []).filter((folder) => folder.available);
  const pick = async () => {
    setBusy(true);
    setError(null);
    const result = await scope.pickFolder();
    setBusy(false);
    if (result.error) setError(result.error);
  };
  // A failed check must not look like one that is still going on.
  const access = useGrantedFolders(), failed = folders === null && !!access.error;
  if (picking) return <section className="org-gate" aria-labelledby="scope-choose-title">
    <button type="button" className="org-back" onClick={() => setPicking(false)}><ChevronLeft size={18} aria-hidden="true" /><span>Back</span></button>
    <h1 id="scope-choose-title" className="org-title" data-size="medium">Choose a folder</h1>
    <p className="org-sub">Folders you have allowed</p>
    <ul className="org-rows org-pick">
      {folders?.map((folder) => <li key={folder.id}><button type="button" className="org-row" title={folder.path} disabled={!folder.available} onClick={() => {
        void scope.useFolder(folder.id).then((failure) => { if (failure) setError(failure); });
      }}>
        <span className="org-row-text"><b>{folder.displayName}</b><span>{!folder.available ? "Unavailable right now" : known[folder.id] ? files(known[folder.id].filesScanned) : "Not scanned yet"}</span></span>
        <ChevronRight size={20} aria-hidden="true" className="org-arrow" />
      </button></li>)}
      {folders?.length === 0 && <li className="org-none">No folders allowed yet</li>}
    </ul>
    <div className="org-btns"><button type="button" className="btn" disabled={busy} aria-busy={busy} onClick={() => { void pick(); }}>{busy ? "Waiting for Your Choice…" : "Another Folder…"}</button></div>
    {error && <ErrorLine error={error} onDismiss={() => setError(null)} />}
  </section>;
  return <section className="org-gate" aria-labelledby="scope-choose-title">
    <h1 id="scope-choose-title" className="org-title" data-size="small">What do you want to organize?</h1>
    <p className="org-sub">Nothing changes until you approve it</p>
    <ul className="org-rows">
      <li><button type="button" className="org-row scope-card" onClick={() => { if (failed) void access.reload(); else scope.chooseAll(folders ?? []); }} disabled={!failed && (folders === null || !available.length)}>
        <span className="org-row-text"><b>Entire computer</b>
          <span>{failed ? "Couldn’t check which folders are allowed. Click to try again" : folders === null ? "Checking access…" : available.length ? `All ${available.length} ${available.length === 1 ? "folder" : "folders"} you have allowed` : "Allow a folder first"}</span></span>
        <ChevronRight size={20} aria-hidden="true" className="org-arrow" />
      </button></li>
      <li><button type="button" className="org-row scope-card" onClick={() => setPicking(true)}>
        <span className="org-row-text"><b>A folder</b><span>Pick one folder to work on</span></span>
        <ChevronRight size={20} aria-hidden="true" className="org-arrow" />
      </button></li>
    </ul>
    {error && <ErrorLine error={error} onDismiss={() => setError(null)} />}
  </section>;
}

/** Back to Organize's start screen, named after what is being worked on. */
function ScopeBack({ scope, folders, onBack }: { scope: ScopeApi; folders: GrantedFolder[] | null; onBack: () => void }) {
  const current = scope.scope;
  if (!current) return null;
  const folder = current.kind === "folder" ? folders?.find((item) => item.id === current.folderId) : undefined;
  return <button type="button" className="scope-back org-back" onClick={onBack} title="Choose what to organize"><ChevronLeft size={18} aria-hidden="true" />
    <span>{current.kind === "all" ? "Entire computer" : folder?.displayName ?? "Back"}</span></button>;
}

/** Title, one line and the four tabs, for the Organize pages that sit outside the file scope (Rules, Storage). */
export function OrganizeHead({ sub }: { sub: string }) {
  const { go } = useApp();
  const scope = useScope("cleanup");
  const { folders } = useGrantedFolders();
  return <header className="org-page-head">
    <ScopeBack scope={scope} folders={folders} onBack={() => { scope.reset(); go("scan", null); }} />
    <h1 className="org-title">Organize</h1>
    <p className="org-sub">{sub}</p>
    <OrganizeTabs />
  </header>;
}

/** Files, Duplicates, Rules and Storage: the four parts of Organize. Each tab opens the page it always opened. */
export function OrganizeTabs() {
  const { state, go } = useApp();
  const asList = useCell(duplicatesAsList);
  const dups = state.page === "scan" && state.scanFilter?.focus === "duplicates" && !asList;
  const tabs: [string, boolean, () => void][] = [
    ["Files", state.page === "scan" && !dups, () => go("scan", null)],
    ["Duplicates", dups, () => { duplicatesAsList.set(false); go("scan", { focus: "duplicates", sort: "largest" }); }],
    ["Rules", state.page === "rules", () => go("rules")],
    ["Storage", state.page === "storage", () => go("storage")],
  ];
  return <div className="org-tabs" role="group" aria-label="Organize">
    {tabs.map(([label, on, open]) => <button key={label} type="button" className={cx("org-tab", on && "on")} aria-pressed={on} onClick={open}>{label}</button>)}
  </div>;
}

/** Back link, title and tabs; with the whole computer in scope, also which of its folders is on show. */
function ScopeBar({ scope, folders, busy, onError }: { scope: ScopeApi; folders: GrantedFolder[]; busy: boolean; onError: (error: AppError | null) => void }) {
  const current = scope.scope!;
  const known = useKnownScans();
  const { setScanFilter } = useApp();
  const showLocation = async (folderId: string) => {
    onError(null);
    scope.showLocation(folderId);
    if (!known[folderId]) { const failure = await scope.scan(folderId); if (failure) onError(failure); }
  };
  return <>
    <ScopeBack scope={scope} folders={folders} onBack={() => { onError(null); setScanFilter(null); scope.reset(); }} />
    <h1 className="org-title">Organize</h1>
    <OrganizeTabs />
    {current.kind === "all" && folders.length > 0 && (folders.length > 1 || !current.folderId) && <label className="org-scope org-pop" title="FilePorter shows one folder at a time">
      <select id="scope-location" aria-label="Folder on show" value={current.folderId ?? ""} disabled={busy} onChange={(e) => { void showLocation(e.target.value); }}>
        {!current.folderId && <option value="" disabled>Choose a folder…</option>}
        {folders.map((item) => <option key={item.id} value={item.id} disabled={!item.available}>
          {item.displayName}{!item.available ? ", unavailable" : known[item.id] ? `, ${files(known[item.id].filesScanned)}` : ", not scanned yet"}</option>)}
      </select><ChevronsUpDown size={16} aria-hidden="true" /></label>}
  </>;
}

function ScopeEmpty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return <section className="scope-empty"><b>{title}</b><p>{text}</p>{children && <div className="org-btns">{children}</div>}</section>;
}

/** The first scan of a folder. A component of its own, so its many updates draw only this part. */
function FirstScan({ name, canStop, onStop }: { name: string; canStop: boolean; onStop: () => void }) {
  const progress = useScanProgress();
  const percent = progress?.total ? Math.min(100, Math.round((progress.filesScanned / progress.total) * 100)) : undefined;
  return <section className="scope-empty" role="status">
    <b>Scanning {name}</b>
    <p>{files(progress?.filesScanned ?? 0)} in {(progress?.foldersScanned ?? 0).toLocaleString()} {progress?.foldersScanned === 1 ? "folder" : "folders"} so far</p>
    <div className={cx("scn-progress", percent === undefined && "indeterminate")} role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <i style={percent === undefined ? undefined : { width: `${percent}%` }} /></div>
    <div className="org-btns"><button type="button" className="btn" disabled={!canStop} onClick={onStop}>Stop Scan</button></div>
  </section>;
}

/**
 * Shared scope selection for a file workspace: the chooser first, then a compact scope bar. Results (children)
 * appear only once the scope's own scan is ready, so nothing from another scope or an older session shows.
 */
export function ScopeGate({ workspace, children }: { workspace: ScopeWorkspace; children: ReactNode }) {
  const { state, consumeShortcut } = useApp();
  const scope = useScope(workspace);
  const { folders, error: accessError, reload } = useGrantedFolders();
  const known = useKnownScans();
  const [error, setError] = useState<AppError | null>(null);
  const live = state.liveScan;
  const current = scope.scope;
  const ready = !!current && !!live.summary && live.summary.folderId === current.folderId;
  // Clean's Scan Again (or any scan elsewhere) replaces this folder's scan, and the backend drops the old one.
  const newest = current?.folderId ? known[current.folderId] : undefined;
  const { adopt } = scope;
  useEffect(() => {
    if (newest && live.status !== "scanning" && newest.scanId !== live.summary?.scanId) adopt(newest);
  }, [newest, live.status, live.summary?.scanId, adopt]);
  // ⌘O / Ctrl+O "Choose folder" works before results exist (the Files tab handles it once they do).
  const pickFolder = scope.pickFolder;
  useEffect(() => {
    const request = state.shortcutRequest;
    if (!request || request.action !== "pickFolder" || !isOrganizePage(state.page) || ready) return;
    consumeShortcut(request.id);
    void pickFolder().then((result) => { if (result.error) setError(result.error); });
  }, [state.shortcutRequest, state.page, ready, consumeShortcut, pickFolder]);

  if (!current) return <>{error && <ErrorLine error={error} onDismiss={() => setError(null)} />}<ScopeChooser scope={scope} folders={folders} /></>;
  if (folders === null && accessError) return <p className="org-sub" role="alert">Couldn’t check which folders are allowed. {accessError.message} <button type="button" className="org-link" onClick={() => { void reload(); }}>Try Again</button></p>;
  if (folders === null) return <p className="org-sub" role="status">Checking access…</p>;

  const folder = current.folderId ? folders.find((item) => item.id === current.folderId) : undefined;
  const name = folder?.displayName ?? "this folder";
  const rescan = async () => { if (!current.folderId) return; setError(null); const failure = await scope.scan(current.folderId); if (failure) setError(failure); };

  let body: ReactNode;
  if (current.folderId && !folder) {
    body = <ScopeEmpty title="This folder is no longer allowed" text="FilePorter can’t use it any more. Choose what to work with again.">
      <button type="button" className="btn pri" onClick={scope.reset}>Choose Again</button>
    </ScopeEmpty>;
  } else if (current.kind === "all" && !current.folderId) {
    body = folders.length
      ? <ScopeEmpty title="Nothing scanned yet" text="Choose a folder above. Its files appear when the scan finishes, and nothing is changed." />
      : <ScopeEmpty title="No folders allowed" text="FilePorter only works in folders you allow. Go back and choose a folder." />;
  } else if (live.status === "scanning" && live.target === current.folderId && !ready) {
    body = <FirstScan name={name} canStop={!!live.operationId} onStop={() => { scope.cancel().catch(() => {}); }} />;
  } else if (!ready) {
    const failed = live.status === "failed" ? live.error : null;
    body = <ScopeEmpty title={live.status === "cancelled" ? "Scan stopped" : failed ? "The scan failed" : "Not scanned yet"}
      text={failed ? failed.message : `Scan ${name} to see its files. Nothing is changed.`}>
      <button type="button" className="btn pri" onClick={() => { void rescan(); }}>Scan {folder?.displayName ?? "Folder"}</button>
    </ScopeEmpty>;
  }

  return <>
    <ScopeBar scope={scope} folders={folders} busy={live.status === "scanning"} onError={setError} />
    {error && <ErrorLine error={error} onDismiss={() => setError(null)} />}
    {body}
    {ready && !body && children}
  </>;
}
