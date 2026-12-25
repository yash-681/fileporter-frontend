// Cleaning junk goes through the backend's own pipeline (junk_preview → junk_apply, or junk_system_clean for system
// locations), not the scan-based one files use. cleanJob.ts runs what is prepared here.
import type { JunkApplyResult } from "@bindings/JunkApplyResult";
import type { JunkHandling } from "@bindings/JunkHandling";
import type { JunkPlan } from "@bindings/JunkPlan";
import { api } from "../../backend/api";
import { addRecent } from "../junk/recent";
import type { CleanItem } from "./model";

export interface JunkPart {
  category: "junk" | "leftovers";
  plan: JunkPlan;
  /** Items of FilePorter itself, already taken out of the plan's numbers. The backend skips them. */
  own: number;
}
export interface JunkPrep {
  plans: JunkPart[];
  /** System locations have no preview: the backend only measures them. */
  system: CleanItem[];
}

export const idsOf = (items: CleanItem[], kind: "rule" | "orphan" | "system") =>
  items.flatMap((item) => item.target.type === "junk" && item.target.kind === kind ? [item.target.id] : []);

const SELF = "com.fileporter.desktop";

/**
 * FilePorter's own cache is in the system's cache folder too. The backend skips what an open app holds, and FilePorter is
 * always open here, so "close the app first" would be asked of people who can't do it. Leave it out of the numbers.
 */
function withoutOwn(plan: JunkPlan): Pick<JunkPart, "plan" | "own"> {
  const groups = plan.groups.map((group) => {
    const mine = (group.busy ?? []).filter((entry) => entry.app === SELF);
    return !mine.length ? group : { ...group, itemCount: group.itemCount - mine.length, ownerBusyCount: group.ownerBusyCount - mine.length,
      bytes: group.bytes - mine.reduce((sum, entry) => sum + entry.bytes, 0), busy: group.busy?.filter((entry) => entry.app !== SELF) };
  });
  const own = plan.groups.reduce((sum, group, n) => sum + group.itemCount - groups[n].itemCount, 0);
  if (!own || own >= plan.itemCount) return { plan, own: 0 }; // nothing else in there: then say why it can't be cleaned
  return { plan: { ...plan, groups, itemCount: plan.itemCount - own, totalBytes: groups.reduce((sum, group) => sum + group.bytes, 0) }, own };
}

/** Rule ids and leftover apps are previewed separately: the backend takes one kind per plan. */
export async function prepareJunk(items: CleanItem[], handling: JunkHandling): Promise<JunkPrep> {
  const rules = idsOf(items, "rule");
  const orphans = idsOf(items, "orphan");
  const part = (category: JunkPart["category"], request: Promise<JunkPlan>) => request.then((plan): JunkPart => ({ category, ...withoutOwn(plan) }));
  const plans = await Promise.all([
    ...(rules.length ? [part("junk", api.junkPreview({ ids: rules, handling }))] : []),
    ...(orphans.length ? [part("leftovers", api.junkPreview({ ids: [], orphanApps: orphans, handling }))] : []),
  ]);
  return { plans, system: items.filter((item) => item.target.type === "junk" && item.target.kind === "system") };
}

/**
 * Remembers a run that can be put back, and says whether it can. Set-aside and review-folder items always can; items
 * sent to the Trash only where the backend knows the Trash location (macOS). Runs that only ran tools can't.
 */
export function rememberJunk(result: JunkApplyResult, plan: JunkPlan, trashUndoable: boolean): boolean {
  const can = result.moved > 0 && (result.quarantinedBytes > 0 || result.reviewedBytes > 0 || (trashUndoable && result.trashedBytes > 0));
  if (can) addRecent({ opId: result.opId, at: new Date().toISOString(), moved: result.moved, quarantinedBytes: result.quarantinedBytes, trashedBytes: result.trashedBytes, reviewedBytes: result.reviewedBytes, days: plan.quarantineDays });
  return can;
}
