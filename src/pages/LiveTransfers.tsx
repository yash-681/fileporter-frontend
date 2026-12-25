import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Clock, Search, Square, Undo2, X } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import type { TransferIncoming } from "@bindings/TransferIncoming";
import type { TransferItem } from "@bindings/TransferItem";
import type { TransferSummary } from "@bindings/TransferSummary";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { hasCommand } from "../backend/features";
import { FileListView } from "../components/FileListView";
import { KeepAwakeNote } from "../components/KeepAwakeNote";
import { createThumbnailLoader, inferFileKind } from "../lib/categoryFiles";
import { fmt } from "../lib/format";
import { ACTIVE_TRANSFER_STATES, resumeErrorMessage, resumeNeedsRetry, transferStateLabel } from "../lib/transfers";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import { useTransferProgress } from "../state/transferProgress";
import { PopMenu } from "../components/settings/PopMenu";
import { TransferBar } from "../components/ShareVisuals";
import { Busy } from "../components/Busy";
import { aboutItem, speedAndTime, XferHead } from "./xferHead";

function IncomingCard({ item, resumed, head }: { item: TransferIncoming; resumed: boolean; head: boolean }) {
  const { state } = useApp();
  const { accept, decline } = useSharing();
  const [folders, setFolders] = useState<GrantedFolder[]>([]);
  const [folderId, setFolderId] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.foldersList().then((items) => { if (active) setFolders(items.filter((folder) => folder.available)); })
      .catch((e: unknown) => { if (active) setError(toAppError(e)); });
    return () => { active = false; };
  }, []);
  const respond = async (approve: boolean) => {
    setBusy(true);
    setError(null);
    try { if (approve) await accept(item.transferId, folderId || undefined); else await decline(item.transferId); }
    catch (e) { setError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const parts = item.defaultDest.split(/[\\/]/).filter(Boolean).slice(-2);
  const destination = state.pathMode === "full" ? item.defaultDest : state.pathMode === "short" ? `…/${parts.join("/")}` : parts.join(" › ");
  const total = `${item.fileCount.toLocaleString()} ${item.fileCount === 1 ? "file" : "files"}, ${fmt(item.totalBytes)}`;
  return (
    <section className="xfer-section share-incoming" aria-label={`Incoming from ${item.device.name}`}>
      {head && <XferHead sub={`${item.device.name} wants to send ${total}`} />}
      <div className="xfer-list">
        {item.items.map((entry, index) => <div key={`${entry.name}:${index}`} className="xfer-line">
          <span className="xfer-line-text"><b title={entry.name}>{entry.name}</b><span>{aboutItem(entry)}</span></span><span className="xfer-fig">{fmt(entry.sizeBytes)}</span>
        </div>)}
        {!resumed && <div className="xfer-group" role="radiogroup" aria-label="Save to">
          <h2 className="xfer-group-title">Save to</h2>
          <button type="button" role="radio" aria-checked={folderId === ""} className="xfer-line radio" onClick={() => setFolderId("")}><span className="xfer-radio" aria-hidden="true" /><span className="xfer-line-text"><b>{parts[parts.length - 1] ?? "Default folder"}</b><span>Default, {destination}</span></span></button>
          {folders.filter((folder) => folder.path !== item.defaultDest).map((folder) => <button key={folder.id} type="button" role="radio" aria-checked={folderId === folder.id} className="xfer-line radio" onClick={() => setFolderId(folder.id)}><span className="xfer-radio" aria-hidden="true" /><span className="xfer-line-text"><b>{folder.displayName}</b></span></button>)}
        </div>}
      </div>
      <div className="xfer-foot">
        {error && <div className="banner err" role="alert">{error.code === "E_INTERNAL" ? "Could not process the transfer." : error.message} ({error.code}){error.code === "E_DISK_FULL" && !resumed && " Choose another folder, or free up space and accept again."}</div>}
        {resumed && <p className="xfer-note">This transfer continues into the folder you chose before.</p>}
        <div className="xfer-btns">
          <button className="btn pri" disabled={busy} onClick={() => { void respond(true); }}>Accept</button>
          <button className="btn" disabled={busy} onClick={() => { void respond(false); }}>Decline</button>
        </div>
      </div>
    </section>
  );
}

function TransferItems({ transferId }: { transferId: string }) {
  const [items, setItems] = useState<TransferItem[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const load = useMemo(() => createThumbnailLoader((itemId) => api.transferItemThumbnail({ transferId, itemId })), [transferId]);
  const fetchPage = async (cursor?: string) => {
    setLoading(true);
    setError(null);
    try {
      const page = await api.transferItems({ transferId, limit: 100, ...(cursor ? { cursor } : {}) });
      setItems((previous) => cursor ? [...(previous ?? []), ...page.items] : page.items);
      setNextCursor(page.nextCursor);
    } catch (e) {
      setError(toAppError(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void fetchPage(); }, [transferId]);
  if (error) return <div className="banner err" role="alert">{error.message} ({error.code})</div>;
  if (!items) return <Busy>Loading files…</Busy>;
  if (!items.length) return <p className="small muted">No file list is available for this transfer.</p>;
  return <>
    <FileListView revision={transferId} load={load} items={items.map((entry) => ({
      file: { id: entry.itemId, name: entry.name, kind: inferFileKind(entry.name), size: entry.sizeBytes, path: entry.relPath, thumbnailId: entry.itemId },
      sizeUnavailable: entry.sizeBytes === 0,
    }))} />
    {nextCursor && <button className="btn sm mt-2" disabled={loading} onClick={() => { void fetchPage(nextCursor); }}>Show more files</button>}
  </>;
}

export type TransfersView = "incoming" | "outgoing" | "history";
const HISTORY_FILTERS = [["all", "All"], ["completed", "Completed"], ["failed", "Failed"], ["declined", "Declined"], ["cancelled", "Cancelled"]] as const;

const PAGE = 50;
const DAY = 86_400_000;
const EMPTY: Record<TransfersView, { title: string; text: string }> = {
  incoming: { title: "No incoming requests", text: "When another computer sends you files, requests will appear here." },
  outgoing: { title: "No outgoing transfers", text: "Files you send will appear here while they’re on their way." },
  history: { title: "No transfer history yet", text: "Finished, failed, declined and cancelled transfers are kept here." },
};

/** One view of the Transfers workspace. Data, events and actions are the shared ones from SharingContext. */
export function LiveTransfers({ view }: { view: TransfersView }) {
  const { state, go } = useApp();
  const canListItems = hasCommand(state.backend?.ping, "transfer_items");
  const canResume = hasCommand(state.backend?.ping, "transfer_resume");
  const { incoming, transferVersion, resumeTransfer, retryTransfer } = useSharing();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [resumeFailed, setResumeFailed] = useState<Record<string, AppError>>({});
  /** null until the first page arrives. */
  const [entries, setEntries] = useState<TransferSummary[] | null>(null);
  const [nextCursor, setNextCursor] = useState<string>();
  const [loadingMore, setLoadingMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [loadError, setLoadError] = useState<AppError | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<(typeof HISTORY_FILTERS)[number][0]>("all");
  const generation = useRef(0);
  const loaded = useRef(0);

  // Loads the newest page, and again whenever a transfer changes state: then as many as were already on screen, which
  // stay there until the new ones arrive.
  const refresh = useCallback(async () => {
    const id = ++generation.current;
    setLoadingMore(false);
    try {
      const items: TransferSummary[] = [];
      let cursor: string | undefined;
      do {
        const page = await api.transfersList({ limit: PAGE, ...(cursor ? { cursor } : {}) });
        if (id !== generation.current) return;
        items.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor && items.length < loaded.current);
      loaded.current = items.length;
      setEntries(items);
      setNextCursor(cursor);
      setLoadError(null);
    } catch (e) { if (id === generation.current) setLoadError(toAppError(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh, transferVersion]);
  useEffect(() => () => { generation.current++; }, []);
  const loadOlder = useCallback(async (cursor: string) => {
    const id = generation.current;
    setLoadingMore(true);
    try {
      const page = await api.transfersList({ limit: PAGE, cursor });
      if (id !== generation.current) return;
      setEntries((previous) => { const all = [...(previous ?? []), ...page.items]; loaded.current = all.length; return all; });
      setNextCursor(page.nextCursor);
      setLoadError(null);
    } catch (e) { if (id === generation.current) setLoadError(toAppError(e)); }
    finally { if (id === generation.current) setLoadingMore(false); }
  }, []);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) { setError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const needle = query.trim().toLowerCase();
  const shown = (entries ?? []).filter((entry) => {
    const active = ACTIVE_TRANSFER_STATES.includes(entry.state);
    if (view === "incoming") return active && entry.direction === "received";
    // One that just ended stays for a day, so a failed one can be tried again where it was last seen.
    if (view === "outgoing") return entry.direction === "sent" && (active || Date.now() - Date.parse(entry.finishedAt ?? entry.startedAt) < DAY);
    if (active) return false;
    if (status !== "all" && entry.state !== status) return false;
    return !needle || entry.title.toLowerCase().includes(needle) || entry.deviceName.toLowerCase().includes(needle);
  });
  const requests = view === "incoming" ? incoming : [];
  const empty = EMPTY[view];
  const filtering = view === "history" && (!!needle || status !== "all");
  const hasDone = !!entries?.some((entry) => !ACTIVE_TRANSFER_STATES.includes(entry.state));
  // The list comes in pages, so a search or filter keeps going through older ones until it has found enough.
  const searching = filtering && !!nextCursor && !loadError && shown.length < 20;
  useEffect(() => { if (searching && nextCursor && !loadingMore) void loadOlder(nextCursor); }, [searching, nextCursor, loadingMore, loadOlder]);
  const failure = error ?? loadError;
  const none = !shown.length && !requests.length;
  const older = nextCursor && !searching && <button className="btn sm" disabled={loadingMore} onClick={() => { void loadOlder(nextCursor); }}>{loadingMore ? "Loading…" : "Show Older Transfers"}</button>;
  return (
    <div className={requests.length + (shown.length ? 1 : 0) > 1 ? "share-page xfer-view many" : "share-page xfer-view"}>
      {view === "incoming" && !requests.length && entries && <XferHead sub={shown.length ? "Files on their way to this computer" : "No incoming requests"} />}
      {view === "history" && (hasDone || filtering) && <div className="xfer-filters">
        <label className="xfer-search"><Search size={18} aria-hidden="true" /><input type="search" aria-label="Search transfers" placeholder="Search transfers" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
        <PopMenu className="xfer-pop" label="Show" value={status} options={HISTORY_FILTERS} onChange={setStatus} />
      </div>}
      {requests.map((item, index) => <IncomingCard key={item.transferId} item={item} head={index === 0} resumed={!!entries?.some((entry) => entry.transferId === item.transferId)} />)}
      {failure && <div className="op-banner err" role="alert"><div className="op-banner-body"><b>{error ? "Couldn’t update the transfer" : "Couldn’t load transfers"}</b><span>{failure.code === "E_INTERNAL" ? "Something unexpected went wrong." : failure.message}</span></div>
        {error ? <button className="op-dismiss" aria-label="Dismiss" onClick={() => setError(null)}>×</button> : <button className="btn sm" onClick={() => { void refresh(); }}>Try Again</button>}</div>}
      {!entries ? !loadError && <ul className="xfer-list" aria-label="Loading transfers">{Array.from({ length: 3 }, (_, index) => <li key={index} className="xfer-row xfer-skeleton"><span /><span /></li>)}</ul>
        : none ? <div className="xfer-section">{searching || (filtering && loadingMore) ? <div className="xfer-empty" role="status"><b>Looking through older transfers…</b></div>
          : <div className="xfer-empty"><b>{filtering ? "No transfers match" : empty.title}</b><p>{filtering ? "Try another search or status." : nextCursor ? `None among the newest ${entries.length.toLocaleString()} transfers.` : empty.text}</p></div>}
          {((view !== "incoming" && !filtering) || nextCursor) && <div className="xfer-foot"><div className="xfer-btns">{view !== "incoming" && !filtering && <button className="btn pri" onClick={() => go("send")}>Send Something</button>}{older}</div></div>}</div> : shown.length > 0 && (
        <div className="xfer-section">
          <div className="xfer-list">
          {(["active", "done"] as const).map((group) => {
            const list = shown.filter((entry) => (group === "active") === ACTIVE_TRANSFER_STATES.includes(entry.state));
            if (!list.length) return null;
            return <section key={group} aria-label={group === "active" ? "Active transfers" : "Earlier transfers"}>
              {view === "incoming" && requests.length > 0 && <h2 className="xfer-group-title">Arriving now</h2>}
              <ul className="xfer-rows">
                {list.map((entry, rowIndex) => {
                  const active = ACTIVE_TRANSFER_STATES.includes(entry.state);
                  const retryable = entry.direction === "sent" && (entry.state === "cancelled" || entry.state === "declined" || (entry.state === "failed" && entry.error?.retryable));
                  const resumeError = resumeFailed[entry.transferId];
                  const resume = () => run(async () => {
                    try {
                      await resumeTransfer(entry.transferId);
                      setResumeFailed(({ [entry.transferId]: _, ...rest }) => rest);
                    } catch (e) {
                      setResumeFailed((previous) => ({ ...previous, [entry.transferId]: toAppError(e) }));
                    }
                  });
                  const cancel = <button className="btn sm" disabled={busy} onClick={() => { void run(async () => { await api.transferCancel({ transferId: entry.transferId }); }); }}>Cancel</button>;
                  const isOpen = expanded === `${entry.transferId}:${rowIndex}`;
                  const label = transferStateLabel(entry.state, entry.reason).replace(" · ", ", ");
                  const other = entry.deviceName;
                  const route = entry.direction === "sent" ? `This computer to ${other}` : `${other} to this computer`;
                  const counts = `${entry.fileCount.toLocaleString()} ${entry.fileCount === 1 ? "file" : "files"}, ${fmt(entry.totalBytes)}`;
                  const when = shortDate(entry.finishedAt ?? entry.startedAt);
                  // Index keeps keys unique even if the backend repeats an id.
                  return <li key={`${entry.transferId}:${rowIndex}`} className={`xfer-row state-${entry.state}`}>
                    <div className="xfer-main">
                      <StateIcon state={entry.state} />
                      <div className="xfer-text">
                        <b className="xfer-name" title={entry.title}>{entry.title}</b>
                        <span className="xfer-about">{entry.direction === "sent" ? "To" : "From"} {other}, {counts}</span>
                      </div>
                      {view === "history" ? <div className="xfer-end"><b>{label}</b><span>{when}</span></div> : <span className="sr">{label}</span>}
                      {view !== "history" && <div className="xfer-actions">
                        {entry.state === "interrupted" && canResume && <button className="btn sm" disabled={busy} onClick={() => { void resume(); }}>Resume</button>}
                        {(retryable || (entry.direction === "sent" && resumeError && resumeNeedsRetry(resumeError))) && <button className="btn sm" disabled={busy} onClick={() => { void run(async () => { await retryTransfer(entry); go("send"); }); }}>{entry.state === "declined" ? "Send Again" : "Try Again"}</button>}
                        {active && entry.state !== "interrupted" && cancel}
                      </div>}
                      <button type="button" className="xfer-chev" aria-expanded={isOpen} aria-label={`Details for ${entry.title}`} onClick={() => setExpanded(isOpen ? null : `${entry.transferId}:${rowIndex}`)}><ChevronDown size={18} aria-hidden="true" /></button>
                    </div>
                    {view === "history" && (retryable || (entry.direction === "sent" && resumeError && resumeNeedsRetry(resumeError))) && <div className="xfer-actions below"><button className="btn sm" disabled={busy} onClick={() => { void run(async () => { await retryTransfer(entry); go("send"); }); }}>{entry.state === "declined" ? "Send Again" : "Try Again"}</button></div>}
                    {active && <RowProgress entry={entry} />}
                    {entry.error && <p className={`share-meta ${entry.state === "interrupted" ? "warn" : "err"}`}>{entry.error.code === "E_INTERNAL" ? "Something unexpected went wrong." : entry.error.message}</p>}
                    {resumeError && <p className="share-meta err">{resumeErrorMessage(resumeError)}</p>}
                    {isOpen && <div className="xfer-detail">
                      <dl>
                        <div><dt>Status</dt><dd>{label}{active && <Percent transferId={entry.transferId} />}{entry.verified ? ", verified" : ""}</dd></div>
                        <div><dt>Route</dt><dd>{route}</dd></div>
                        {!active && <div><dt>{entry.state === "completed" ? "Finished" : "Ended"}</dt><dd>{new Date(entry.finishedAt ?? entry.startedAt).toLocaleString()}</dd></div>}
                      </dl>
                      {canListItems && <TransferItems transferId={entry.transferId} />}
                      {entry.state === "interrupted" && <div className="xfer-btns">{cancel}</div>}
                    </div>}
                  </li>;
                })}
              </ul>
            </section>;
          })}
          {older}
          {searching && <p className="xfer-empty-line" role="status">Looking through older transfers…</p>}
          </div>
          {view === "outgoing" && <div className="xfer-foot"><div className="xfer-btns"><button className="btn pri" onClick={() => go("send")}>Send Something</button></div>{shown.some((entry) => ACTIVE_TRANSFER_STATES.includes(entry.state)) && <KeepAwakeNote />}</div>}
          {view === "incoming" && <div className="xfer-foot"><KeepAwakeNote /></div>}
        </div>
      )}
    </div>
  );
}

function RowProgress({ entry }: { entry: TransferSummary }) {
  const progress = useTransferProgress(entry.transferId);
  if (!progress && entry.state === "interrupted") return null;
  return <div className="xfer-progress">
    <TransferBar done={progress?.bytesDone} total={progress?.totalBytes || undefined} tone={entry.state === "interrupted" ? "warn" : "acc"} label={`${entry.title} progress`} />
    <span className="share-meta">{!progress ? (entry.state === "awaitingApproval" ? "Waiting for the other computer to accept" : "Getting ready…") : <>{fmt(progress.bytesDone)} of {fmt(progress.totalBytes)}, {progress.filesDone} of {progress.fileCount} files
      {entry.state === "verifying" ? ", checking every file" : entry.state === "transferring" && speedAndTime(progress) ? `, ${speedAndTime(progress)}` : ""}{progress.resumedFromBytes ? `, resumed at ${fmt(progress.resumedFromBytes)}` : ""}</>}</span>
  </div>;
}
function Percent({ transferId }: { transferId: string }) {
  const progress = useTransferProgress(transferId);
  return progress?.totalBytes ? <> at {Math.round((progress.bytesDone / progress.totalBytes) * 100)}%</> : null;
}

const STATE_ICONS: Record<string, { Icon: typeof Check; tone: string }> = {
  completed: { Icon: Check, tone: "ok" }, failed: { Icon: X, tone: "err" }, cancelled: { Icon: Square, tone: "mute" }, declined: { Icon: Undo2, tone: "mute" },
};
/** A round status mark: green tick, red cross, grey stop or return, blue clock while a transfer is under way. */
function StateIcon({ state }: { state: TransferSummary["state"] }) {
  const { Icon, tone } = STATE_ICONS[state] ?? { Icon: Clock, tone: "acc" };
  return <span className={`xfer-ico ${tone}`} aria-hidden="true"><Icon size={14} strokeWidth={2.6} /></span>;
}
function shortDate(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86400000);
  return days <= 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
