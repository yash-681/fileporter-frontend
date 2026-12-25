import { useEffect, useMemo, useRef, useState } from "react";
import { ClearOld } from "../components/history/ClearOld";
import { DetailPanel } from "../components/history/DetailPanel";
import { matchesFilter, matchesQuery, parseSampleWhen, retentionLine, type HistoryEntryView, type HistoryFilter } from "../components/history/feed";
import { HistoryView } from "../components/history/HistoryView";
import { extraSamples, extraTransfers, sampleOperation, sampleOperationItems, sampleTransfer, sampleTransferItems, type SampleOperation } from "../components/history/sample";
import type { UndoRequest } from "../components/history/UndoConfirm";
import { StateSwitch } from "../components/ui";
import { useApp } from "../state/AppContext";
import type { PageDef } from "../types";

const FILTERS: HistoryFilter[] = ["all", "cleanup", "organize", "transfers", "scans"];
const DETAIL_PAGE = 20;

/** Browser prototype: the same page as the desktop app, fed by sample data. */
function History() {
  const { state, update, consumeShortcut, toast, setPreviewState } = useApp();
  const [filter, setFilter] = useState<HistoryFilter>("all");
  const [query, setQuery] = useState("");
  const [confirm, setConfirm] = useState<UndoRequest | null>(null);
  const [starting, setStarting] = useState(false);
  const [undoing, setUndoing] = useState<{ entryKey: string; text: string } | null>(null);
  /** Sample-only rows undone in this session, and files put back one by one. */
  const [undoneSamples, setUndoneSamples] = useState<Set<string>>(new Set());
  const [putBack, setPutBack] = useState<Set<string>>(new Set());
  const [openKey, setOpenKey] = useState<string | null>(null);
  const handledShortcut = useRef(0);
  const timers = useRef<number[]>([]);
  const firstSeen = useRef(new Map<string, number>());
  const [now] = useState(() => Date.now());
  useEffect(() => () => timers.current.forEach((timer) => clearTimeout(timer)), []);

  const preview = state.states.history;
  const seen = (key: string, when: string) => {
    const known = firstSeen.current.get(key);
    if (known !== undefined) return known;
    const at = parseSampleWhen(when, Date.now());
    firstSeen.current.set(key, at);
    return at;
  };

  const all = useMemo(() => {
    const ops = state.history.map((h) => sampleOperation({ ...h, detail: h.detail.replace(/\s*\(E_[A-Z_]+\)/g, "") }, seen(`op:${h.id}`, h.when)));
    const extras = extraSamples(now).map((entry): SampleOperation => undoneSamples.has(entry.key)
      ? { ...entry, undoable: false, undone: true, outcome: "undone", outcomeText: "Undone" } : entry);
    const transfers = state.transfers.map((t) => sampleTransfer(t, seen(`tx:${t.id}`, t.when)));
    return [...ops, ...extras, ...transfers, ...extraTransfers(now)].sort((a, b) => b.at - a.at);
  }, [state.history, state.transfers, undoneSamples, now]);

  const entries = preview === "loading" || preview === "error" ? null
    : preview === "empty" ? [] : all.filter((entry) => matchesFilter(entry, filter) && matchesQuery(entry, query));

  // Ctrl/Cmd+Z opens the confirmation for the latest undoable entry.
  useEffect(() => {
    const request = state.shortcutRequest;
    if (!request || request.action !== "undoLatest" || state.page !== "history" || request.id <= handledShortcut.current) return;
    handledShortcut.current = request.id;
    consumeShortcut(request.id);
    const latest = all.find((entry) => entry.undoable);
    if (latest) setConfirm({ entryKey: latest.key, title: latest.title, detail: latest.detail });
    else toast("There’s nothing recent to undo.");
  }, [state.shortcutRequest, state.page, all, consumeShortcut, toast]);

  const finishUndo = (request: UndoRequest, count: number) => {
    const id = request.entryKey.replace(/^op:/, "");
    if (request.itemIds?.length) {
      setPutBack((previous) => new Set([...previous, ...request.itemIds!]));
      toast(`Put back ${count.toLocaleString()} ${count === 1 ? "file" : "files"}. Sample only, nothing was changed.`);
      return;
    }
    if (id.startsWith("sample-")) setUndoneSamples((previous) => new Set(previous).add(request.entryKey));
    else update((s) => {
      const h = s.history.find((x) => x.id === id);
      if (!h) return;
      h.status = "undone";
      h.undo = false;
      h.detail = "Undone just now. All files restored.";
      if (h.kind === "Duplicates" && s.removedDuplicates) {
        s.files.push(...s.removedDuplicates);
        s.removedDuplicates = null;
      }
    });
    toast(`Undone. ${count.toLocaleString()} ${count === 1 ? "file" : "files"} put back.`);
  };

  const startUndo = (request: UndoRequest) => {
    const entry = all.find((item) => item.key === request.entryKey);
    if (!entry || starting || undoing) return;
    const count = request.itemIds?.length ?? entry.itemCount;
    setStarting(true);
    timers.current.push(window.setTimeout(() => {
      setStarting(false);
      setConfirm(null);
      setUndoing({ entryKey: entry.key, text: `Putting back 0 of ${count.toLocaleString()}` });
      let step = 0;
      const tick = () => {
        step++;
        setUndoing({ entryKey: entry.key, text: `Putting back ${Math.min(count, Math.round((count * step) / 4)).toLocaleString()} of ${count.toLocaleString()}` });
        if (step < 4) timers.current.push(window.setTimeout(tick, 250));
        else timers.current.push(window.setTimeout(() => { setUndoing(null); finishUndo(request, count); }, 200));
      };
      timers.current.push(window.setTimeout(tick, 250));
    }, 300));
  };

  /** `cursor` is how many files are listed already. */
  const page = async (entry: HistoryEntryView, cursor = "0") => {
    const from = Number(cursor), to = from + DETAIL_PAGE;
    const items = entry.source === "transfer" ? sampleTransferItems(entry, to) : sampleOperationItems(entry as SampleOperation, putBack, to);
    return { items: items.slice(from), nextCursor: items.length === to && to < entry.itemCount ? String(to) : undefined };
  };

  return (
    <HistoryView
      retention={retentionLine(90)}
      entries={entries}
      error={preview === "error" ? "FilePorter couldn’t read its history. Your files weren’t changed." : null}
      onRetry={() => setPreviewState("history", "live")}
      filter={filter} filters={FILTERS} onFilter={setFilter}
      query={query} onQuery={setQuery}
      hasMore={false} loadingMore={false} onLoadMore={() => {}}
      undoing={undoing} confirm={confirm} confirmStarting={starting}
      onAskUndo={setConfirm} onCancelUndo={() => setConfirm(null)} onConfirmUndo={startUndo}
      onRetryTransfer={() => toast("Sample only. Nothing was sent.")}
      loadUndo={(request, cursor) => page(all.find((entry) => entry.key === request.entryKey)!, cursor)}
      openKey={openKey} onOpen={setOpenKey}
      renderDetail={(entry) => <DetailPanel key={entry.key} load={(cursor) => page(entry, cursor)} version={putBack} total={entry.itemCount}
        putBackDisabled={!!undoing || starting} onPutBack={() => setConfirm({ entryKey: entry.key, title: entry.title, choose: true })} />}
      headExtra={state.mode === "development" ? <StateSwitch page="history" options={[["loading", "Loading"], ["empty", "Empty"], ["error", "Error"]]} /> : undefined}
      footer={<ClearOld onClear={() => toast("Sample only. Nothing was cleared.")} />}
    />
  );
}

export const historyPage: PageDef = {
  title: "History",
  sub: "Everything FilePorter did, newest first. Undo puts files back where they were.",
  ownHeading: true,
  spec: {
    purpose: "One list of everything FilePorter did: clean-ups, organizing, rule runs, undos, scans and transfers. The single place to review and reverse changes.",
    avail: [
      "Newest first, grouped by day; search and filter chips (All, Clean, Organize, Transfers, Scans)",
      "Undo when it is still safe, with a confirmation; otherwise “Can’t undo” and the reason",
      "Expand a row for its files and per-file outcome; put back selected files",
      "Transfers show Completed, Failed with reason and Retry, Declined or Cancelled",
      "Clear old undo details; retention comes from Settings",
    ],
    flow: ["List", "Expand", "Undo confirm", "Undo progress", "Undone"],
    cmds: [
      "history_list(kind, query, cursor)",
      "transfers_list(cursor) · transfer_items · transfer_retry",
      "operation_detail(id) · history_item_thumbnail",
      "operation_undo(id, itemIds?) · op://progress · op://completed",
      "history_prune(olderThanDays)",
    ],
    states: ["Loading", "Empty history", "No matches", "Load error", "List", "Undo in progress", "Undo partial"],
  },
  Body: History,
};
