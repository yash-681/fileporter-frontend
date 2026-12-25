import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search, TriangleAlert, Undo2, X } from "lucide-react";
import "../../styles/history.css";
import { clockTime, FILTER_LABELS, groupByDay, type HistoryEntryView, type HistoryFilter } from "./feed";
import { UndoConfirm, type UndoLoader, type UndoRequest } from "./UndoConfirm";

export interface UndoProgress { entryKey: string; text: string; onCancel?: () => void }

export interface HistoryViewProps {
  retention: string;
  /** null until the first load finishes. */
  entries: HistoryEntryView[] | null;
  /** Failure of the list itself (never shown as "empty"). */
  error: string | null;
  onRetry: () => void;
  filter: HistoryFilter;
  filters: HistoryFilter[];
  onFilter: (filter: HistoryFilter) => void;
  query: string;
  onQuery: (query: string) => void;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  /** Undo running right now (only one at a time). */
  undoing: UndoProgress | null;
  confirm: UndoRequest | null;
  confirmStarting: boolean;
  onAskUndo: (request: UndoRequest) => void;
  /** The files that would go back, for the question. */
  loadUndo: UndoLoader;
  onCancelUndo: () => void;
  onConfirmUndo: (request: UndoRequest) => void;
  onRetryTransfer: (entry: HistoryEntryView) => void;
  retryingKey?: string | null;
  /** The entry showing its files. */
  openKey: string | null;
  onOpen: (key: string | null) => void;
  renderDetail: (entry: HistoryEntryView) => ReactNode;
  notice?: ReactNode;
  footer?: ReactNode;
  headExtra?: ReactNode;
}

const MARK = { done: "", partial: "warn", failed: "err", undone: "mute", stopped: "mute" } as const;

function Mark({ outcome }: { outcome: HistoryEntryView["outcome"] }) {
  return (
    <span className={`history-mark ${MARK[outcome]}`} aria-hidden="true">
      {outcome === "done" ? <Check size={14} strokeWidth={2.6} /> : outcome === "failed" ? <X size={14} strokeWidth={2.6} />
        : outcome === "undone" ? <Undo2 size={14} strokeWidth={2.6} /> : outcome === "partial" ? "!" : <i />}
    </span>
  );
}

function Row({ entry, open, onToggle, props, now }: { entry: HistoryEntryView; open: boolean; onToggle: () => void; props: HistoryViewProps; now: number }) {
  const panelId = useId();
  const busy = props.undoing?.entryKey === entry.key;
  const when = new Date(entry.at);
  return (
    <li className={`history-row${open ? " open" : ""}`}>
      <div className="history-line">
        <button type="button" className="history-main" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
          <Mark outcome={entry.outcome} />
          <span className="history-text">
            <b>{entry.title}</b>
            <span>{entry.outcomeText && `${entry.outcomeText}, `}{entry.detail}, <time dateTime={when.toISOString()} title={when.toLocaleString()}>{clockTime(entry.at, now)}</time></span>
          </span>
        </button>
        {busy || entry.running ? (
          <span className="history-status" role="status"><span className="history-spinner" aria-hidden="true" />{busy ? props.undoing?.text : "In progress"}</span>
        ) : entry.undoable && (
          <button type="button" className="btn sm" disabled={!!props.undoing || props.confirmStarting}
            aria-label={`Undo ${entry.title}`} onClick={() => props.onAskUndo({ entryKey: entry.key, title: entry.title, detail: entry.detail })}>Undo</button>
        )}
        {busy && props.undoing?.onCancel && <button type="button" className="btn sm" onClick={props.undoing.onCancel} aria-label={`Stop undoing ${entry.title}`}>Stop</button>}
        {entry.retryLabel && (
          <button type="button" className="btn sm" disabled={props.retryingKey === entry.key} onClick={() => props.onRetryTransfer(entry)}
            aria-label={`${entry.retryLabel}: ${entry.title}`}>
            {props.retryingKey === entry.key ? "Starting…" : entry.retryLabel}
          </button>
        )}
        <button type="button" className="history-chev" tabIndex={-1} aria-hidden="true" onClick={onToggle}><ChevronDown size={18} /></button>
      </div>
      {open && (
        <div id={panelId} className="history-panel" role="region" aria-label={`Details: ${entry.title}`}>
          {props.renderDetail(entry)}
          {!entry.undoable && entry.undoReason && <p className="history-reason"><span>Can’t undo</span><span>{entry.undoReason}</span></p>}
        </div>
      )}
    </li>
  );
}

export function HistoryView(props: HistoryViewProps) {
  const { entries, error, filter, query, openKey } = props;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const groups = useMemo(() => entries ? groupByDay(entries, now) : [], [entries, now]);
  const filtered = filter !== "all" || !!query.trim();
  const clear = () => { props.onFilter("all"); props.onQuery(""); };

  let body: ReactNode;
  if (error && !entries?.length) {
    body = (
      <div className="history-state" role="alert">
        <b>Couldn’t load your history</b>
        <span>{error}</span>
        <button type="button" className="btn" onClick={props.onRetry}>Try Again</button>
      </div>
    );
  } else if (!entries) {
    body = (
      <div className="history-skeleton" role="status" aria-busy="true" aria-label="Loading history">
        <span className="sr">Loading history…</span>
        <span className="history-day-skel" />
        {Array.from({ length: 6 }, (_, index) => <div key={index} className="history-skel-row"><i /><span><em /><em /></span></div>)}
      </div>
    );
  } else if (!entries.length) {
    body = filtered ? (
      <div className="history-state">
        <b>No matching activity</b>
        <span>Try another search or filter.</span>
        <button type="button" className="btn" onClick={clear}>Clear Filters</button>
      </div>
    ) : (
      <div className="history-state">
        <b>No history yet</b>
        <span>Cleanups, moves and transfers show up here, and most can be undone.</span>
      </div>
    );
  } else {
    body = (
      <>
        {groups.map((group) => (
          <section key={group.label} className="history-group" aria-label={group.label}>
            <h2 className="history-day">{group.label}</h2>
            <ul className="history-list">
              {group.entries.map((entry) => (
                <Row key={entry.key} entry={entry} now={now} props={props} open={openKey === entry.key}
                  onToggle={() => props.onOpen(openKey === entry.key ? null : entry.key)} />
              ))}
            </ul>
          </section>
        ))}
        {error && (
          <p className="history-inline-error" role="alert">
            <TriangleAlert size={14} aria-hidden="true" /><span>Couldn’t load older entries. {error}</span>
            <button type="button" className="btn sm" onClick={props.onLoadMore}>Try Again</button>
          </p>
        )}
        {props.hasMore && !error && (
          <div className="history-load-more">
            <button type="button" className="btn sm" disabled={props.loadingMore} onClick={props.onLoadMore}>
              {props.loadingMore ? "Loading…" : "Show Older Activity"}
            </button>
          </div>
        )}
      </>
    );
  }

  return (
    <div className="history-page">
      <header className="history-head">
        <div>
          <h1>History</h1>
          <p>{props.retention}</p>
        </div>
        {props.headExtra}
      </header>
      {props.notice}
      <div className="history-chips" role="group" aria-label="Show">
        {props.filters.map((key) => (
          <button key={key} type="button" className={`history-chip${filter === key ? " on" : ""}`} aria-pressed={filter === key}
            onClick={() => props.onFilter(key)}>{FILTER_LABELS[key]}</button>
        ))}
      </div>
      <div className="history-tools" role="search">
        <label className="history-search">
          <Search size={18} aria-hidden="true" />
          <input type="search" placeholder="Search history" aria-label="Search history" value={query}
            onChange={(e) => props.onQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && query) { e.preventDefault(); props.onQuery(""); } }} />
          {query && <button type="button" className="history-search-clear" aria-label="Clear search" onClick={() => props.onQuery("")}><X size={14} aria-hidden="true" /></button>}
        </label>
      </div>
      <p className="sr" role="status">{entries && filtered ? `${entries.length.toLocaleString()} ${entries.length === 1 ? "entry" : "entries"} shown` : ""}</p>
      <div className="history-body" aria-busy={!entries && !error}>{body}{props.footer}</div>
      <UndoConfirm request={props.confirm} starting={props.confirmStarting} load={props.loadUndo} onCancel={props.onCancelUndo} onConfirm={props.onConfirmUndo} />
    </div>
  );
}
