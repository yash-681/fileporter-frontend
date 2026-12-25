import { useEffect, useState } from "react";
import type { CategorizePreviewRequest } from "@bindings/CategorizePreviewRequest";
import type { ConflictPolicy } from "@bindings/ConflictPolicy";
import type { PingResponse } from "@bindings/PingResponse";
import type { Plan } from "@bindings/Plan";
import type { PlannedAction } from "@bindings/PlannedAction";
import { api } from "./api";
import { isAppError } from "./call";
import { onBackendEvent } from "./events";
import { hasCommand } from "./features";

/** Files the plan really changes: one whose name is taken stays where it is under the "Skip" setting. */
export const changes = (action: PlannedAction) => action.conflict?.policy !== "skip";

/** Counts shown on the Organize tabs and Scan chips; each is undefined when the backend can't provide it. */
export interface OrganizeCounts {
  organise?: number;
  /** Of `organise`, the files a move would really change (the rest have a name that is taken, and the setting says skip). */
  movable?: number;
  /** Ids of every file to organize. Absent when the preview's first page doesn't hold them all. */
  organiseIds?: Set<string>;
  byKind?: Plan["byKind"];
  duplicateFiles?: number;
  duplicateGroups?: number;
  large?: number;
}

const previews = new Map<string, Promise<Plan>>();
/**
 * The organize preview, asked once when the counts and the list want the same one at the same moment: on a large folder it
 * takes seconds. Only a request still on its way is shared, and never one from before a scan or a change finished.
 */
export function organizePreview(request: CategorizePreviewRequest): Promise<Plan> {
  watch();
  const key = JSON.stringify(Object.entries(request).sort(([a], [b]) => a.localeCompare(b)));
  const known = previews.get(key);
  if (known) return known;
  const asked = api.categorizePreview(request);
  previews.set(key, asked);
  const settled = () => { if (previews.get(key) === asked) previews.delete(key); };
  asked.then(settled, settled);
  return asked;
}

const cache = new Map<string, Promise<OrganizeCounts>>();
const listeners = new Set<() => void>();
let watching = false;

/** Drops the cached counts, e.g. when a preview turned out to be out of date. */
export function refreshOrganizeCounts() {
  cache.clear();
  previews.clear();
  listeners.forEach((listener) => listener());
}

function watch() {
  if (watching) return;
  watching = true;
  onBackendEvent((event) => {
    if (event.name === "scan://completed" || event.name === "op://completed") refreshOrganizeCounts();
  });
}

async function load(scanId: string, conflictPolicy: ConflictPolicy, ping?: PingResponse | null): Promise<OrganizeCounts> {
  const [dups, totals, preview] = await Promise.allSettled([
    // Same source as the Duplicates list, so the chip matches what it shows.
    api.duplicatesList({ scanId, limit: 1 }),
    hasCommand(ping, "suggestions_list") ? api.suggestionsList({ scanId, limit: 1 }).then((page) => page.totals) : Promise.reject(),
    organizePreview({ scanId, conflictPolicy }).then((plan): OrganizeCounts => ({
      organise: plan.actionCount,
      // Under "Skip" every name clash is a file that stays.
      movable: plan.actionCount - (conflictPolicy === "skip" ? plan.conflictCount : 0),
      ...(plan.actions.length === plan.actionCount ? { organiseIds: new Set(plan.actions.map((action) => action.fileId)) } : {}),
      byKind: plan.byKind,
    }), (e: unknown): OrganizeCounts => { if (isAppError(e) && e.code === "E_PATH_NOT_ALLOWED") return { organise: 0, movable: 0 }; throw e; }),
  ]);
  const dup = dups.status === "fulfilled" && dups.value.checked ? dups.value : undefined;
  const large = totals.status === "fulfilled" ? totals.value.find((total) => total.kind === "large") : undefined;
  return {
    ...(preview.status === "fulfilled" ? preview.value : {}),
    duplicateFiles: dup?.fileCount,
    duplicateGroups: dup?.groupCount,
    large: totals.status === "fulfilled" ? large?.count ?? 0 : undefined,
  };
}

/** Shared, cached per scan and refreshed after scans and operations finish. `pending` while newer counts are on their way. */
export function useOrganizeCounts(scanId: string | undefined, policy: ConflictPolicy | null, ping?: PingResponse | null): OrganizeCounts & { pending: boolean } {
  const [counts, setCounts] = useState<OrganizeCounts & { pending: boolean }>({ pending: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    watch();
    const listener = () => setRevision((value) => value + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);
  useEffect(() => {
    if (!scanId || !policy) { setCounts({ pending: true }); return; }
    let active = true;
    setCounts((value) => ({ ...value, pending: true }));
    const key = `${scanId}:${policy}`;
    let pending = cache.get(key);
    if (!pending) { pending = load(scanId, policy, ping); cache.set(key, pending); }
    pending.then((value) => { if (active) setCounts({ ...value, pending: false }); }).catch(() => {});
    return () => { active = false; };
  }, [scanId, policy, ping, revision]);
  return counts;
}

/**
 * The saved "If a file name already exists" choice, for every Organize preview; null until it is known.
 * Read again whenever `refresh` changes (Settings opens over Organize, so the page never remounts).
 */
export function useConflictPolicy(refresh: unknown): ConflictPolicy | null {
  const [policy, setPolicy] = useState<ConflictPolicy | null>(null);
  useEffect(() => {
    let active = true;
    api.settingsGet().then((settings) => { if (active) setPolicy(settings.defaultConflictPolicy); })
      // Keeping both files loses nothing, and it is what the backend does when it isn't told.
      .catch(() => { if (active) setPolicy((value) => value ?? "keepBoth"); });
    return () => { active = false; };
  }, [refresh]);
  return policy;
}
