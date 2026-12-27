// Words for the preview, progress and result of an Organize plan.
import type { ActionKind } from "@bindings/ActionKind";
import type { AppError } from "@bindings/AppError";
import type { FileKind } from "@bindings/FileKind";
import type { Plan } from "@bindings/Plan";
import { CATEGORY_LABELS } from "../../lib/categoryFiles";

const isFolder = (kind: ActionKind) => kind === "trashFolder";
export const planAction = (plan: Plan): ActionKind => plan.actions[0]?.action ?? "move";

/** "1 file", "3 copies", "2 folders". */
export function things(plan: Plan, count: number, title = false): string {
  const [one, many] = isFolder(planAction(plan)) ? ["folder", "folders"] : plan.kind === "duplicates" ? ["copy", "copies"] : ["file", "files"];
  const word = count === 1 ? one : many;
  return `${count.toLocaleString()} ${title ? word[0].toUpperCase() + word.slice(1) : word}`;
}

export function planWords(plan: Plan, trashLabel: string) {
  switch (planAction(plan)) {
    case "trash": case "trashFolder": return { verb: "Move", tail: ` to ${trashLabel}`, running: "Moving", done: `moved to ${trashLabel}` };
    case "archive": return { verb: "Zip", tail: "", running: "Zipping", done: "zipped" };
    case "copy": return { verb: "Copy", tail: "", running: "Copying", done: "copied" };
    case "rename": return { verb: "Rename", tail: "", running: "Renaming", done: "renamed" };
    default: return { verb: "Move", tail: "", running: "Moving", done: "moved" };
  }
}

/** The question at the top of a preview. */
export function planQuestion(plan: Plan, count: number, trashLabel: string): string {
  const { verb, tail } = planWords(plan, trashLabel);
  const folders = plan.kind === "categorize" ? new Set(plan.actions.map((action) => lastName(folderOf(action.to ?? "")))) : null;
  const where = folders ? (folders.size === 1 ? ` to ${[...folders][0]}` : " into folders") : plan.kind !== "rule" && planAction(plan) === "move" ? " to a review folder" : "";
  return `${verb} ${things(plan, count)}${tail}${where}?`;
}

/** Big headings get smaller as they get longer, so they stay on two lines. */
export const titleSize = (text: string) => text.length > 24 ? "small" : text.length > 15 ? "medium" : undefined;

const separatorOf = (path: string) => path.includes("\\") && !path.includes("/") ? "\\" : "/";
/** Folder part of a path. */
export function folderOf(path: string): string {
  const separator = separatorOf(path);
  return path.slice(0, path.lastIndexOf(separator)) || separator;
}
export const lastName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
/** The home folder is shown as ~. */
export const tilde = (path: string) => path.replace(/^\/Users\/[^/]+|^\/home\/[^/]+|^[A-Za-z]:\\Users\\[^\\]+/, "~");

const FOLDER_KINDS = new Map(Object.entries(CATEGORY_LABELS).map(([kind, label]) => [label, kind as FileKind]));
/** The file type a category folder ("Documents", "Images"…) holds. */
export const kindOfFolder = (name: string): FileKind | undefined => FOLDER_KINDS.get(name);
export const KIND_HINTS: Record<FileKind, string> = {
  document: "PDFs, Word and Excel files", image: "Photos and screenshots", video: "Movies and screen recordings", audio: "Music and sound files",
  archive: "Zip files and disk images", code: "Scripts and source files", other: "Everything else",
};
/** Colour of a file type's square. */
export const KIND_SQUARES: Record<FileKind, string> = {
  document: "var(--type-documents)", image: "var(--type-images)", video: "var(--type-videos)", audio: "var(--type-audio)",
  archive: "var(--type-archives)", code: "var(--type-code)", other: "var(--type-other)",
};

/** Why a file stayed where it was. A skipped file without an error had its name taken. */
export function leftReason(error?: AppError): string {
  if (!error) return "Name already exists";
  switch (error.code) {
    case "E_FILE_IN_USE": return "Open in another app";
    case "E_PERMISSION_DENIED": return "No permission";
    case "E_PATH_NOT_FOUND": case "E_NOT_FOUND": return "No longer there";
    case "E_PATH_NOT_ALLOWED": return "Protected";
    case "E_CONFLICT": return "Name already exists";
    case "E_DISK_FULL": return "Disk is full";
    case "E_DEST_UNAVAILABLE": return "Destination unavailable";
    case "E_PLAN_STALE": return "Changed since the preview";
    case "E_CANCELLED": return "Stopped";
    default: return error.message;
  }
}
