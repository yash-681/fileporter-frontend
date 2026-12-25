import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OperationKind } from "@bindings/OperationKind";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { onBackendEvent, track } from "../backend/events";
import { useBrainFeed } from "../brain/feed";
import { ClearOld } from "../components/history/ClearOld";
import { DetailPanel } from "../components/history/DetailPanel";
import {
  addPage, emptySource, FILTER_KINDS, FINAL_TRANSFER, feedEntries, feedHasMore, matchesQuery, operationEntry, operationItem,
  retentionLine, sourcesToAdvance, transferEntry, type DetailPage, type FeedSource, type HistoryEntryView, type HistoryFilter,
} from "../components/history/feed";
import { HistoryView } from "../components/history/HistoryView";
import { Notice, type NoticeState } from "../components/history/Notice";
import type { UndoRequest } from "../components/history/UndoConfirm";
import { errorText } from "../components/history/usePages";
import { fmt } from "../lib/format";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import { JunkHistoryList } from "../components/junk/JunkOptimize";

const FILTERS: HistoryFilter[] = ["all", "cleanup", "organize", "transfers", "scans"];
const PAGE = 50;

type SourceSpec = { type: "operations"; kind?: OperationKind } | { type: "transfers" };

function specsFor(filter: HistoryFilter): SourceSpec[] {
  if (filter === "all") return [{ type: "operations" }, { type: "transfers" }];
  if (filter === "transfers") return [{ type: "transfers" }];
  return (FILTER_KINDS[filter] ?? []).map((kind) => ({ type: "operations", kind }));
}

async function fetchPage(spec: SourceSpec, cursor: string | undefined, query: string) {
  if (spec.type === "operations") {
    const page = await api.historyList({ limit: PAGE, ...(spec.kind ? { kind: spec.kind } : {}), ...(query ? { query } : {}), ...(cursor ? { cursor } : {}) });
    const entries = page.items.map(operationEntry);
    return { entries, rawTimes: entries.map((entry) => entry.at), nextCursor: page.nextCursor };
  }
  const page = await api.transfersList({ limit: PAGE, ...(cursor ? { cursor } : {}) });
  const entries = page.items.filter((item) => FINAL_TRANSFER.includes(item.state)).map(transferEntry).filter((entry) => matchesQuery(entry, query));
  return { entries, rawTimes: page.items.map((item) => Date.parse(item.startedAt) || 0), nextCursor: page.nextCursor };
}

/** Fetches the next page of whichever lists hold back the merged feed, until something new can be shown. */
async function advance(current: FeedSource[], specs: SourceSpec[], query: string): Promise<FeedSource[]> {
  let next = current;
  const before = feedEntries(current).length;
  for (let round = 0; round < 6; round++) {
    const indexes = sourcesToAdvance(next);
    if (!indexes.length) break;
    const pages = await Promise.all(indexes.map((index) => fetchPage(specs[index], next[index].cursor, query)));
    next = next.map((source, index) => indexes.includes(index) ? addPage(source, pages[indexes.indexOf(index)]) : source);
    if (feedEntries(next).length > before || !feedHasMore(next)) break;
  }
  return next;
}

const binName = () => /Windows/i.test(navigator.userAgent) ? "Recycle Bin" : "Trash";

function useDisplayPath() {
  const { state } = useApp();
  return useCallback((path: string) => {
    if (state.pathMode === "full") return path;
    const parts = path.split(/[\\/]/).filter(Boolean).slice(-2);
    return state.pathMode === "friendly" ? parts.join(" › ") : `…/${parts.join("/")}`;
  }, [state.pathMode]);
}

async function transferPage(transferId: string, cursor?: string): Promise<DetailPage> {
  const page = await api.transferItems({ transferId, limit: 100, ...(cursor ? { cursor } : {}) });
  return {
    items: page.items.map((item) => {
      const folder = item.relPath.split("/").slice(0, -1).join(" › ");
      return { id: item.itemId, name: item.name, place: folder ? `${folder}, ${fmt(item.sizeBytes)}` : fmt(item.sizeBytes) };
    }),
    nextCursor: page.nextCursor,
  };
}

export function LiveHistory() {
  const { state, consumeShortcut, toast, go } = useApp();
  const { retryTransfer, transferVersion } = useSharing();
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [sources, setSources] = useState<FeedSource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reload, setReload] = useState(0);
  /** Bumped when files change through this page, so open details reload. */
  const [detailRevision, setDetailRevision] = useState(0);
  const [retention, setRetention] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<UndoRequest | null>(null);
  /** Runs whose undo was refused, with the reason. The list only checks the quick way, so it would offer Undo again. */
  const [refused, setRefused] = useState<Record<string, string>>({});
  const [starting, setStarting] = useState(false);
  const [undoing, setUndoing] = useState<{ entryKey: string; operationId: string; text: string } | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [retryingKey, setRetryingKey] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const generation = useRef(0);
  const listKey = useRef("");
  const stopTracking = useRef<(() => void) | null>(null);
  const handledShortcut = useRef(0);
  const specs = useMemo(() => specsFor(filter), [filter]);

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), query.trim() ? 300 : 0);
    return () => clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    let active = true;
    api.settingsGet().then((settings) => {
      if (!active) return;
      setRetention(settings.historyRetentionDays);
    }).catch(() => {});
    return () => { active = false; };
  }, []);

  // Load the first page of every list. A filter or search change shows the skeleton; a refresh keeps the rows on screen.
  useEffect(() => {
    const id = ++generation.current;
    const key = `${filter}|${appliedQuery}`;
    if (listKey.current !== key) { listKey.current = key; setSources(null); }
    setError(null);
    setMoreError(null);
    advance(specs.map(emptySource), specs, appliedQuery)
      .then((next) => { if (id === generation.current) setSources(next); })
      .catch((e: unknown) => { if (id === generation.current) { setSources(null); setError(errorText(e)); } });
  }, [specs, filter, appliedQuery, reload]);

  // Keep the list current when something finishes elsewhere (a clean-up, a transfer).
  const refreshSoon = useRef<number | undefined>(undefined);
  const scheduleRefresh = useCallback(() => {
    clearTimeout(refreshSoon.current);
    refreshSoon.current = window.setTimeout(() => setReload((value) => value + 1), 700);
  }, []);
  useEffect(() => onBackendEvent((event) => { if (event.name === "op://completed") scheduleRefresh(); }), [scheduleRefresh]);
  const firstVersion = useRef(transferVersion);
  useEffect(() => { if (transferVersion !== firstVersion.current) scheduleRefresh(); }, [transferVersion, scheduleRefresh]);
  useEffect(() => () => { clearTimeout(refreshSoon.current); stopTracking.current?.(); }, []);

  const loadMore = async () => {
    if (!sources || loadingMore) return;
    const id = generation.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const next = await advance(sources, specs, appliedQuery);
      if (id === generation.current) setSources(next);
    } catch (e) {
      if (id === generation.current) setMoreError(errorText(e));
    } finally {
      setLoadingMore(false);
    }
  };

  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // Ctrl/Cmd+Z: confirm undo of the latest undoable operation, or of the one a result screen asks for.
  useEffect(() => {
    const request = state.shortcutRequest;
    if (!request || request.action !== "undoLatest" || state.page !== "history" || request.id <= handledShortcut.current) return;
    handledShortcut.current = request.id;
    // Consuming the request re-runs this effect, so the answer is checked against the page being open, not this run.
    consumeShortcut(request.id);
    // One run asked for by name may be older than the first page of the list, so it is looked up on its own.
    const found = request.operationId ? api.operationDetail({ id: request.operationId, limit: 1 }).then((detail) => detail.summary)
      : api.historyList({ limit: PAGE }).then((page) => page.items.find((entry) => entry.undoable && entry.status !== "running" && !refused[`op:${entry.operationId}`]));
    found.then((run) => {
      if (!mounted.current) return;
      if (!run) { toast("There’s nothing recent to undo."); return; }
      const entry = operationEntry(run);
      if (entry.undoable) setConfirm({ entryKey: entry.key, title: entry.title, detail: entry.detail });
      else setNotice({ tone: "warn", title: `Can’t undo “${entry.title}”`, text: entry.undoReason ?? "It’s still running." });
    }).catch((e: unknown) => { if (mounted.current) setNotice({ tone: "err", title: "Couldn’t check what to undo", text: errorText(e) }); });
  }, [state.shortcutRequest, state.page, consumeShortcut, toast, refused]);

  const startUndo = async (request: UndoRequest) => {
    if (starting || undoing) return;
    const id = request.entryKey.replace(/^op:/, "");
    setStarting(true);
    setNotice(null);
    try {
      const started = await api.operationUndo({ id, ...(request.itemIds?.length ? { itemIds: request.itemIds } : {}) });
      setConfirm(null);
      setUndoing({ entryKey: request.entryKey, operationId: started.operationId, text: "Undoing…" });
      let stop = () => {};
      stop = track(started.operationId, (event) => {
        if (event.name === "op://progress") {
          const { completed, total } = event.payload;
          setUndoing((value) => value && { ...value, text: total ? `Putting back ${completed.toLocaleString()} of ${total.toLocaleString()}` : "Undoing…" });
        }
        if (event.name === "op://completed") {
          const result = event.payload;
          const back = `${result.succeeded.toLocaleString()} ${result.succeeded === 1 ? "file" : "files"} put back`;
          if (result.status === "completed" || result.status === "undone") toast(`Undone. ${back}.`);
          else if (result.status === "cancelled") setNotice({ tone: "warn", title: "Undo stopped", text: `${back} before it stopped. ${result.detail}` });
          else setNotice({
            tone: result.status === "failed" ? "err" : "warn",
            title: result.status === "failed" ? "Couldn’t undo" : "Partly undone",
            text: [result.succeeded ? back : "", result.failed ? `${result.failed.toLocaleString()} couldn’t be put back` : "", result.detail].filter(Boolean).join(". "),
          });
          setUndoing(null);
          stopTracking.current = null;
          setReload((value) => value + 1);
          setDetailRevision((value) => value + 1);
          queueMicrotask(() => stop());
        }
      });
      stopTracking.current = stop;
    } catch (e) {
      const error = toAppError(e);
      setConfirm(null);
      if (error.code === "E_UNDO_UNAVAILABLE" && !request.itemIds?.length) setRefused((previous) => ({ ...previous, [request.entryKey]: errorText(e) }));
      setNotice({ tone: "err", title: error.code === "E_UNDO_UNAVAILABLE" ? "Can’t undo this any more" : "Couldn’t undo", text: errorText(e) });
      setReload((value) => value + 1);
    } finally {
      setStarting(false);
    }
  };

  const retry = async (entry: HistoryEntryView) => {
    if (!entry.transfer || retryingKey) return;
    setRetryingKey(entry.key);
    setNotice(null);
    try {
      await retryTransfer(entry.transfer);
      go("send");
    } catch (e) {
      setNotice({ tone: "err", title: "Couldn’t send again", text: errorText(e) });
    } finally {
      setRetryingKey(null);
    }
  };

  const prune = async (days: number) => {
    setPruning(true);
    try {
      const { pruned } = await api.historyPrune({ olderThanDays: days });
      toast(pruned ? `Cleared undo details from ${pruned.toLocaleString()} ${pruned === 1 ? "entry" : "entries"}.` : "Nothing that old to clear.");
      setReload((value) => value + 1);
      setDetailRevision((value) => value + 1);
    } catch (e) {
      setNotice({ tone: "err", title: "Couldn’t clear old details", text: errorText(e) });
    } finally {
      setPruning(false);
    }
  };

  const entries = useMemo(() => sources ? feedEntries(sources).map((entry) => refused[entry.key] ? { ...entry, undoable: false, undoReason: refused[entry.key] } : entry) : null, [sources, refused]);
  const plain = filter === "all" && !appliedQuery;

  // The brain draws the newest nine of everything, whatever the filter shows.
  const [newest, setNewest] = useState<HistoryEntryView[] | null>(null);
  useEffect(() => { if (plain && entries) setNewest(entries.filter((entry) => !entry.running).slice(0, 9)); }, [plain, entries]);
  const opened = openKey ? entries?.find((entry) => entry.key === openKey) : undefined;
  useBrainFeed("hist", newest && {
    acts: newest.map((entry) => entry.outcome), at: newest.findIndex((entry) => entry.key === opened?.key),
    undone: newest.filter((entry) => entry.outcome === "undone").length, text: opened?.title ?? "", sub: opened?.detail ?? "",
  });

  const displayPath = useDisplayPath();
  const operationPage = async (id: string, cursor?: string): Promise<DetailPage> => {
    const { summary, items, nextCursor } = await api.operationDetail({ id, limit: 100, ...(cursor ? { cursor } : {}) });
    return {
      items: items.map((item, index) => operationItem(item, index, summary.undoable, binName(), displayPath)), nextCursor,
      cantUndo: summary.undoable ? undefined : summary.undoUnavailableReason ?? "It can’t be undone any more.",
    };
  };

  return (
    <HistoryView
      retention={retentionLine(retention)}
      entries={entries}
      error={error ?? moreError}
      onRetry={() => setReload((value) => value + 1)}
      filter={filter} filters={FILTERS} onFilter={setFilter}
      query={query} onQuery={setQuery}
      hasMore={!!sources && feedHasMore(sources)} loadingMore={loadingMore} onLoadMore={() => { void loadMore(); }}
      undoing={undoing && {
        entryKey: undoing.entryKey, text: undoing.text,
        onCancel: () => { api.operationCancel({ operationId: undoing.operationId }).catch((e: unknown) => setNotice({ tone: "err", title: "Couldn’t stop the undo", text: errorText(e) })); },
      }}
      confirm={confirm} confirmStarting={starting}
      onAskUndo={setConfirm} onCancelUndo={() => setConfirm(null)} onConfirmUndo={(request) => { void startUndo(request); }}
      onRetryTransfer={(entry) => { void retry(entry); }} retryingKey={retryingKey}
      loadUndo={(request, cursor) => operationPage(request.entryKey.replace(/^op:/, ""), cursor)}
      openKey={openKey} onOpen={setOpenKey}
      renderDetail={(entry) => entry.transfer
        ? <DetailPanel key={entry.key} load={(cursor) => transferPage(entry.id, cursor)} version={detailRevision} total={entry.itemCount}
          note={entry.transfer.verified ? "Every file was checked after it arrived" : undefined} emptyText="No file list was kept for this transfer." />
        : <DetailPanel key={entry.key} load={(cursor) => operationPage(entry.id, cursor)} version={detailRevision} total={entry.itemCount}
          putBackDisabled={!!undoing || starting} onPutBack={() => setConfirm({ entryKey: entry.key, title: entry.title, choose: true })}
          emptyText={entry.undoable || !entry.itemCount ? "No file details are kept for this entry." : "File details for this entry were cleared."} />}
      notice={notice && <Notice notice={notice} onDismiss={() => setNotice(null)} />}
      footer={!query.trim() && <>
        {(filter === "all" || filter === "cleanup") && <JunkHistoryList />}
        {filter === "all" && <ClearOld busy={pruning} onClear={(days) => { void prune(days); }} />}
      </>}
    />
  );
}
