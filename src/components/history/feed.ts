import type { OperationKind } from "@bindings/OperationKind";
import type { OperationStatus } from "@bindings/OperationStatus";
import type { OperationSummary } from "@bindings/OperationSummary";
import type { OperationItem } from "@bindings/OperationItem";
import type { TransferSummary } from "@bindings/TransferSummary";
import type { ActivityStatus } from "../../brain/brain-stage";
import { fmt } from "../../lib/format";

/** Filter chips on the History page. */
export type HistoryFilter = "all" | "cleanup" | "organize" | "transfers" | "scans";

export const FILTER_LABELS: Record<HistoryFilter, string> = {
  all: "All", cleanup: "Clean", organize: "Organize", transfers: "Transfers", scans: "Scans",
};

/** One row of the unified History list, whatever produced it. */
export interface HistoryEntryView {
  key: string;
  source: "operation" | "transfer";
  id: string;
  filter: Exclude<HistoryFilter, "all"> | "other";
  title: string;
  detail: string;
  /** Epoch ms, used for ordering and grouping. */
  at: number;
  undoable: boolean;
  undone: boolean;
  /** Why undo isn't possible, user-facing. */
  undoReason?: string;
  /** How it ended; decides the round mark. */
  outcome: ActivityStatus;
  /** Said before the details unless everything went well, e.g. "Partly done". */
  outcomeText?: string;
  /** Still going. */
  running?: boolean;
  /** Transfers that can be sent again. */
  retryLabel?: string;
  /** The transfer behind the row, needed to send it again. */
  transfer?: TransferSummary;
  itemCount: number;
}

const OP_FILTER: Record<OperationKind, HistoryEntryView["filter"]> = {
  cleanup: "cleanup", duplicates: "cleanup", categorize: "organize", rule: "organize", scan: "scans", undo: "other",
};

/** Backend operation kinds behind each chip (Clean covers duplicates too). */
export const FILTER_KINDS: Record<HistoryFilter, OperationKind[] | null> = {
  all: null, cleanup: ["cleanup", "duplicates"], organize: ["categorize", "rule"], transfers: [], scans: ["scan"],
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

const time = (value: string | undefined) => {
  const t = value ? Date.parse(value) : NaN;
  return Number.isNaN(t) ? 0 : t;
};

const OP_OUTCOME: Record<OperationStatus, [ActivityStatus, string?]> = {
  running: ["done"], completed: ["done"], partial: ["partial", "Partly done"], partiallyUndone: ["partial", "Partly undone"],
  failed: ["failed", "Failed"], cancelled: ["stopped", "Stopped"], undone: ["undone", "Undone"],
};

export function operationEntry(op: OperationSummary): HistoryEntryView {
  const parts = op.detail.trim().replace(/\.$/, "").split(/\.\s+/).filter(Boolean);
  if (op.failed > 0 && !/fail/i.test(op.detail)) parts.push(`${op.failed.toLocaleString()} failed`);
  if (!parts.length) parts.push(plural(op.itemCount, "file"));
  if (op.bytesAffected) parts.push(fmt(op.bytesAffected));
  const [outcome, outcomeText] = OP_OUTCOME[op.status === "completed" && op.failed + op.skipped > 0 ? "partial" : op.status];
  // "12 moved to Trash, 2 skipped", but a new sentence stays one: "Disk was disconnected. Nothing was changed".
  const detail = parts.reduce((text, part) => `${text}${/^[A-Z]/.test(part) ? ". " : ", "}${part}`);
  return {
    key: `op:${op.operationId}`, source: "operation", id: op.operationId, filter: OP_FILTER[op.kind], title: op.title, detail,
    at: time(op.startedAt), undoable: op.undoable && op.status !== "running", undone: op.status === "undone",
    undoReason: op.undoable ? undefined : op.undoUnavailableReason, running: op.status === "running",
    // The backend's own sentence may already start with it, like "Failed: destination drive was disconnected".
    outcome, outcomeText: outcomeText && !detail.toLowerCase().startsWith(outcomeText.toLowerCase()) ? outcomeText : undefined,
    itemCount: op.itemCount,
  };
}

export const FINAL_TRANSFER: readonly TransferSummary["state"][] = ["completed", "failed", "cancelled", "declined"];

export function transferEntry(t: TransferSummary): HistoryEntryView {
  const sent = t.direction === "sent", done = t.state === "completed";
  const what = t.title.replace(/ \(folder, [^)]*\)$/, "");
  const parts = [plural(t.fileCount, "file"), fmt(t.totalBytes)];
  if (t.state === "failed" && t.error?.message) parts.push(t.error.message.replace(/\.$/, ""));
  const retryable = sent && (t.state === "cancelled" || t.state === "declined" || (t.state === "failed" && t.error?.retryable === true));
  return {
    key: `tx:${t.transferId}`, source: "transfer", id: t.transferId, filter: "transfers",
    title: `${done ? sent ? "Sent " : "Received " : ""}${what} ${sent ? "to" : "from"} ${t.deviceName}`,
    detail: parts.join(", "), at: time(t.startedAt), undoable: false, undone: false, itemCount: t.fileCount, transfer: t,
    outcome: done ? "done" : t.state === "failed" ? "failed" : t.state === "declined" ? "undone" : "stopped",
    outcomeText: t.state === "failed" ? "Failed" : t.state === "declined" ? "Declined" : t.state === "cancelled" ? "Cancelled" : undefined,
    ...(retryable ? { retryLabel: t.state === "declined" ? "Send Again" : "Try Again" } : {}),
  };
}

export function matchesQuery(entry: HistoryEntryView, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || `${entry.title} ${entry.outcomeText ?? ""} ${entry.detail}`.toLowerCase().includes(q);
}

export function matchesFilter(entry: HistoryEntryView, filter: HistoryFilter): boolean {
  return filter === "all" || entry.filter === filter;
}

/* ---------- Merging several cursor-paged lists into one newest-first feed ---------- */

/** One paged list (operations of some kind, or transfers). */
export interface FeedSource {
  entries: HistoryEntryView[];
  cursor?: string;
  done: boolean;
  /** Oldest timestamp fetched so far, before client-side filtering. Infinity before the first page. */
  oldest: number;
}

export const emptySource = (): FeedSource => ({ entries: [], done: false, oldest: Infinity });

export function addPage(source: FeedSource, page: { entries: HistoryEntryView[]; rawTimes: number[]; nextCursor?: string }): FeedSource {
  const seen = new Set(source.entries.map((entry) => entry.key));
  return {
    entries: [...source.entries, ...page.entries.filter((entry) => !seen.has(entry.key))],
    cursor: page.nextCursor,
    done: !page.nextCursor,
    oldest: Math.min(source.oldest, ...page.rawTimes),
  };
}

/** Entries older than this can't be shown yet: an unfinished list might still have newer ones. */
export function feedCutoff(sources: FeedSource[]): number {
  let cutoff = -Infinity;
  for (const source of sources) if (!source.done) cutoff = Math.max(cutoff, source.oldest);
  return cutoff;
}

export function feedEntries(sources: FeedSource[]): HistoryEntryView[] {
  const cutoff = feedCutoff(sources);
  return sources.flatMap((source) => source.entries).filter((entry) => entry.at >= cutoff)
    .sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
}

export const feedHasMore = (sources: FeedSource[]) => sources.some((source) => !source.done);

/** Lists whose next page decides what can be shown next. */
export function sourcesToAdvance(sources: FeedSource[]): number[] {
  const cutoff = feedCutoff(sources);
  return sources.flatMap((source, index) => !source.done && source.oldest >= cutoff ? [index] : []);
}

/* ---------- Dates ---------- */

const startOfDay = (t: number) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };

export function dayLabel(at: number, now = Date.now()): string {
  const today = startOfDay(now);
  const day = startOfDay(at);
  if (day === today) return "Today";
  if (day === startOfDay(today - 1)) return "Yesterday";
  const d = new Date(at);
  return d.toLocaleDateString(undefined, {
    weekday: "long", day: "numeric", month: "long",
    ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: "numeric" } : {}),
  });
}

/** The time of day; the day itself is the heading above the row. */
export function clockTime(at: number, now = Date.now()): string {
  if (now >= at && now - at < 60_000) return "just now";
  return new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

export function groupByDay(entries: HistoryEntryView[], now = Date.now()): { label: string; entries: HistoryEntryView[] }[] {
  const groups: { label: string; entries: HistoryEntryView[] }[] = [];
  for (const entry of entries) {
    const label = dayLabel(entry.at, now);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.entries.push(entry);
    else groups.push({ label, entries: [entry] });
  }
  return groups;
}

/** Retention copy under the heading. 0 days keeps undo details until the user clears them. */
export function retentionLine(days: number | null | undefined): string {
  if (days === null || days === undefined) return "Older entries stay listed but can’t be undone";
  return days <= 0 ? "Undo works until you clear old details" : `Undo works for ${plural(days, "day")}. Older entries stay listed`;
}

/* ---------- One file of an entry ---------- */

export interface DetailItem {
  id: string;
  name: string;
  /** Where it was and went, or what happened to it. */
  place: string;
  tone?: "warn" | "err";
  /** Can still be put back. */
  selectable?: boolean;
}

const cut = (path: string) => Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
const folderOf = (path: string) => path.slice(0, Math.max(cut(path), 1));
const nameOf = (path: string) => path.slice(cut(path) + 1);

export function operationItem(item: OperationItem, index: number, undoable: boolean, binName: string, show: (folder: string) => string): DetailItem {
  const id = item.itemId ?? `item-${index}`, why = item.error?.message;
  const base = { id, name: item.name, selectable: undoable && !!item.itemId && item.outcome === "done" };
  if (item.outcome === "undone") return { ...base, place: "Put back" };
  if (item.outcome === "pending") return { ...base, place: "Not done" };
  if (item.outcome !== "done") {
    const said = item.outcome === "skipped" ? "Skipped" : "Failed";
    return { ...base, place: why ? `${said}: ${why.replace(/\.$/, "")}` : said, tone: item.outcome === "skipped" ? "warn" : "err" };
  }
  const from = show(folderOf(item.from));
  if (item.action === "trash" || item.action === "trashFolder") return { ...base, place: `${from} to ${binName}` };
  if (!item.to) return { ...base, place: from };
  if (item.action === "rename") return { ...base, place: nameOf(item.to) === item.name ? `Was ${nameOf(item.from)}` : `Now ${nameOf(item.to)}` };
  if (item.action === "archive") return { ...base, place: `Archived in ${nameOf(item.to)}` };
  return { ...base, place: item.action === "copy" ? `Copied to ${show(folderOf(item.to))}` : `${from} to ${show(folderOf(item.to))}` };
}

/** One page of an entry's files. */
export interface DetailPage {
  items: DetailItem[];
  nextCursor?: string;
  /** Why it can't be undone after all; absent while it can. */
  cantUndo?: string;
}

/* ---------- Prototype ---------- */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Reads the sample data's "Today, 11:42" / "Yesterday, 17:05" / "8 Dec, 09:30" / "Just now". */
export function parseSampleWhen(when: string, now = Date.now()): number {
  const text = when.trim().toLowerCase();
  if (!text || text === "just now") return now;
  const clock = /(\d{1,2}):(\d{2})/.exec(text);
  const [h, m] = clock ? [Number(clock[1]), Number(clock[2])] : [12, 0];
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (text.startsWith("today")) return Math.min(d.getTime(), now);
  if (text.startsWith("yesterday")) { d.setDate(d.getDate() - 1); return d.getTime(); }
  const date = /(\d{1,2})\s+([a-z]{3})/.exec(text);
  if (date && MONTHS.includes(date[2])) {
    d.setMonth(MONTHS.indexOf(date[2]), Number(date[1]));
    if (d.getTime() > now) d.setFullYear(d.getFullYear() - 1);
    return d.getTime();
  }
  return now;
}
