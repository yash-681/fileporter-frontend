// The one way to undo a junk or app-removal run, whichever screen asks.
import type { JunkUndoResult } from "@bindings/JunkUndoResult";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { removeRecent } from "./recent";

/** Undoes a run. It stays on the "can still be undone" list only while the backend can still restore some of it. */
export async function undoRun(opId: string): Promise<JunkUndoResult> {
  try {
    const result = await api.junkUndo({ opId });
    if (result.failed === 0) removeRecent(opId);
    return result;
  } catch (e) {
    // Expired or unknown: it can never be restored, so stop offering it.
    if (toAppError(e).code === "E_NOT_FOUND") removeRecent(opId);
    throw e;
  }
}
