// Junk cleanups aren't in History yet (the backend keeps them in their own journal), so the page remembers the
// last few runs that can still be undone. The backend decides what is actually restorable; this is only a list of ids.
const KEY = "fileporter:junk-recent";
const MAX = 8;
/** Quarantined items are kept this long (junk_plan.quarantineDays); older entries are dropped from the list. */
const DEFAULT_DAYS = 7;

export interface RecentJunkOp {
  opId: string;
  at: string;
  moved: number;
  quarantinedBytes: number;
  trashedBytes: number;
  /** Moved to the review folder. Absent on runs saved by older versions. */
  reviewedBytes?: number;
  /** Days the backend keeps quarantined items undoable. */
  days: number;
}

export function loadRecent(now = Date.now()): RecentJunkOp[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((op): op is RecentJunkOp => !!op && typeof op.opId === "string" && typeof op.at === "string" && Number.isFinite(Date.parse(op.at))
      && now - Date.parse(op.at) < (typeof op.days === "number" ? op.days : DEFAULT_DAYS) * 86_400_000);
  } catch {
    return [];
  }
}

function save(list: RecentJunkOp[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX))); } catch { /* private mode or full: the list is a convenience */ }
}

export function addRecent(op: RecentJunkOp): RecentJunkOp[] {
  const next = [op, ...loadRecent().filter((existing) => existing.opId !== op.opId)];
  save(next);
  return next.slice(0, MAX);
}

export function removeRecent(opId: string): RecentJunkOp[] {
  const next = loadRecent().filter((op) => op.opId !== opId);
  save(next);
  return next;
}
