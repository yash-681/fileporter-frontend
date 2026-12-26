// A line at the top of "Ready to clean" for junk the user set aside recently and can still put back.
import { useEffect, useState } from "react";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { useApp } from "../../state/AppContext";
import { ago, plural, size } from "../clean/model";
import * as live from "../clean/liveStore";
import { loadRecent, removeRecent, type RecentJunkOp } from "./recent";
import { undoRun } from "./undoRun";

/** Where the items of a run are now. One run can end in more than one place. */
function whereItWent(op: RecentJunkOp, trashLabel: string, canRelease: boolean, trashUndoable: boolean): string {
  const days = plural(op.days, "day"), reviewed = op.reviewedBytes ?? 0;
  return [
    op.quarantinedBytes > 0 && `${size(op.quarantinedBytes)} is kept for ${days}. Your free space grows after the ${days}${canRelease ? ", or now if you delete them" : ""}.`,
    reviewed > 0 && `${size(reviewed)} was moved to your review folder.`,
    op.trashedBytes > 0 && `${size(op.trashedBytes)} was moved to ${trashLabel}.`,
    // Without a known place in the Trash, the person puts them back from there.
    op.trashedBytes > 0 && !trashUndoable ? `You can undo the rest; put these back from ${trashLabel} itself.` : "You can undo.",
  ].filter(Boolean).join(" ");
}

export function RecentJunkNotice({ refreshKey }: { refreshKey: unknown }) {
  const { toast, state } = useApp();
  const canRelease = hasCommand(state.backend?.ping, "junk_release");
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const trashLabel = state.backend?.capabilities.trashLabel ?? "the Trash";
  const [recent, setRecent] = useState<RecentJunkOp[]>(() => loadRecent());
  // A clean-up changes the list, and so does the passing of time.
  useEffect(() => { setRecent(loadRecent()); }, [refreshKey]);
  if (!recent.length) return null;
  const release = async (op: RecentJunkOp) => {
    setBusy(true);
    try {
      const result = await api.junkRelease({ opIds: [op.opId] });
      setAsking(null);
      setRecent(removeRecent(op.opId));
      toast(`Freed ${size(result.purgedBytes)}.`);
      live.junkCleaned(new Set());
    } catch (e) {
      toast(`Couldn’t delete them. ${toAppError(e).message}`);
    } finally { setBusy(false); }
  };
  const undo = async (op: RecentJunkOp) => {
    setBusy(true);
    try {
      const result = await undoRun(op.opId);
      toast(`Put back ${plural(result.restored, "item")}.${result.failed ? ` ${plural(result.failed, "item")} couldn’t be restored right now. You can try again.` : ""}${result.notUndoable ? ` ${plural(result.notUndoable, "item")} can’t be undone.` : ""}`);
      live.junkCleaned(new Set());
    } catch (e) {
      toast(`Couldn’t undo. ${toAppError(e).message}`);
    } finally {
      // undoRun keeps a run on the list while some of it can still be put back.
      setRecent(loadRecent());
      setBusy(false);
    }
  };
  return <>{recent.slice(0, 3).map((op) => {
    const held = op.quarantinedBytes > 0;
    if (held && canRelease && asking === op.opId) return <div key={op.opId} className="review-note">
      <span>Delete {size(op.quarantinedBytes)} for good? This can’t be undone.</span>
      <button type="button" className="btn sm" disabled={busy} onClick={() => { void release(op); }}>Delete Now</button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => setAsking(null)}>Keep for Undo</button>
    </div>;
    return <div key={op.opId} className="review-note">
      <span>You cleaned {plural(op.moved, "item")} {ago(op.at)}. {whereItWent(op, trashLabel, canRelease, !!state.backend?.capabilities.trashUndo)}</span>
      <button type="button" className="btn sm" disabled={busy} onClick={() => { void undo(op); }}>Undo</button>
      {held && canRelease && <button type="button" className="btn sm" disabled={busy} onClick={() => setAsking(op.opId)}>Delete Now</button>}
    </div>;
  })}</>;
}
