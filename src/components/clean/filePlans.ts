// Backend previews for the files and rebuildable folders of a clean-up, and which chosen item each step belongs to.
import type { AppError } from "@bindings/AppError";
import type { CleanupAction } from "@bindings/CleanupAction";
import type { PingResponse } from "@bindings/PingResponse";
import type { Plan } from "@bindings/Plan";
import type { PlannedAction } from "@bindings/PlannedAction";
import { api } from "../../backend/api";
import { hasCommand } from "../../backend/features";
import { loadPlanActions } from "../../backend/plans";
import type { CleanCategoryId, CleanItem } from "./model";

const MAX_FILES = 10_000;

export interface FilePlan {
  plan: Plan;
  /** The chosen items this plan was asked for. */
  items: CleanItem[];
  /** Whole rebuildable folders: these always go to the Trash. */
  folders: boolean;
}

/** One plan per scan and target type: files through cleanup_preview, rebuildable folders through their own preview. */
export async function prepareFiles(items: CleanItem[], action: CleanupAction, archiveName: string, ping: PingResponse | null | undefined): Promise<FilePlan[]> {
  const byScan = new Map<string, CleanItem[]>();
  for (const item of items) byScan.set(item.scanId, [...(byScan.get(item.scanId) ?? []), item]);
  const requests: Promise<FilePlan>[] = [];
  const ask = (request: Promise<Plan>, of: CleanItem[], folders: boolean) => requests.push(request.then(loadPlanActions).then((plan) => ({ plan, items: of, folders })));
  for (const [scanId, list] of byScan) {
    const files = list.filter((item) => item.target.type === "file");
    const folders = list.filter((item) => item.target.type === "folder");
    if (files.length && !hasCommand(ping, "cleanup_preview")) throw { code: "E_INVALID_INPUT", message: "This version of FilePorter can’t clean up files. Update FilePorter and try again.", retryable: false } satisfies AppError;
    if (folders.length && !hasCommand(ping, "regenerable_folders_preview")) throw { code: "E_INVALID_INPUT", message: "This version of FilePorter can’t remove developer folders. Deselect them and try again.", retryable: false } satisfies AppError;
    for (let start = 0; start < files.length; start += MAX_FILES) {
      const part = files.slice(start, start + MAX_FILES);
      const fileIds = part.flatMap((item) => item.target.type === "file" ? [item.target.fileId] : []);
      ask(api.cleanupPreview({ scanId, fileIds, action, ...(action === "archive" && archiveName.trim() ? { archiveName: archiveName.trim() } : {}) }), part, false);
    }
    if (folders.length) ask(api.regenerableFoldersPreview({ scanId, folderPaths: folders.flatMap((item) => item.target.type === "folder" ? [item.target.relPath] : []) }), folders, true);
  }
  return Promise.all(requests);
}

/** The chosen item behind every planned step, in plan order. */
export function itemsOf({ plan, items }: FilePlan): (CleanItem | undefined)[] {
  const byPath = new Map(items.map((item) => [item.path, item]));
  const byId = new Map(items.map((item) => [item.target.type === "file" ? item.target.fileId : item.target.type === "folder" ? item.target.relPath : item.key, item]));
  return plan.actions.map((action) => byPath.get(action.from) ?? byId.get(action.fileId));
}

/** The category of every planned step, in plan order. */
export const categoriesOf = (part: FilePlan): CleanCategoryId[] => itemsOf(part).map((item) => item?.category ?? part.items[0].category);

export const actionBytes = (actions: PlannedAction[]) => actions.reduce((sum, action) => sum + action.sizeBytes, 0);
