// Optimize (user-started, visible, never automatic), the junk cancel button, and past junk clean-ups.
import { useCallback, useEffect, useState } from "react";
import type { JunkHistory } from "@bindings/JunkHistory";
import type { JunkOperation } from "@bindings/JunkOperation";
import type { JunkOptimizeResult } from "@bindings/JunkOptimizeResult";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { useApp } from "../../state/AppContext";
import { ago, plural, size } from "../clean/model";
import { undoRun } from "./undoRun";
import "../../styles/junk-optimize.css";

export const JUNK_STOPPED_TEXT = "Stopped. Items already moved can still be undone.";

/** Asks the backend to stop running junk work. Quiet: a failed stop is not worth an error. */
export async function stopJunk(): Promise<void> {
  try { await api.junkCancel(); } catch { /* nothing to report */ }
}

export function optimizeSummary(r: JunkOptimizeResult): string {
  const parts = [r.freedBytes > 0 ? `Freed ${size(r.freedBytes)}.` : "Nothing needed freeing."];
  if (r.waitingItems > 0) parts.push(`${plural(r.waitingItems, "item")} (${size(r.waitingBytes)}) still set aside and can be undone.`);
  if (r.reclaimableBytes > 0) parts.push(`${size(r.reclaimableBytes)} of rebuildable junk can be cleaned.`);
  return parts.join(" ");
}

function OptimizeResult({ result }: { result: JunkOptimizeResult }) {
  return <>
    <ul>{result.steps.map((step) => <li key={step.id}><span>{step.detail || step.label}</span>
      {step.status === "failed" && <span className="junk-err">Didn’t finish</span>}
      {step.status === "cancelled" && <span className="junk-sub">Stopped</span>}</li>)}</ul>
    <p>{optimizeSummary(result)}</p>
  </>;
}

/** The visible "Optimize" button with its steps and summary. `last` is the previous run from junk_history. */
export function JunkOptimize({ last, onDone }: { last?: JunkOptimizeResult; onDone?: () => void }) {
  const { state } = useApp();
  const ping = state.backend?.ping;
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<JunkOptimizeResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!hasCommand(ping, "junk_optimize")) return null;
  const run = async () => {
    setBusy(true); setError(null);
    try { setResult(await api.junkOptimize()); onDone?.(); }
    catch (e) { const err = toAppError(e); setError(err.code === "E_CANCELLED" ? JUNK_STOPPED_TEXT : `Couldn’t optimize. ${err.message}`); }
    finally { setBusy(false); }
  };
  const shown = result ?? last ?? null;
  return <div className="junk-box">
    <div className="junk-row">
      <button type="button" className="btn sm" disabled={busy} onClick={() => { void run(); }}>{busy ? "Optimizing…" : "Optimize"}</button>
      {busy && hasCommand(ping, "junk_cancel") && <button type="button" className="clean-link" onClick={() => { void stopJunk(); }}>Cancel</button>}
      <span className="junk-sub">Frees expired undo items and measures junk again. Nothing else is removed.</span>
    </div>
    {error && <p className={error === JUNK_STOPPED_TEXT ? "junk-sub" : "junk-err"} role="status">{error}</p>}
    {shown && <><p className="junk-sub">{result ? "Just now" : `Last run ${ago(shown.ranAt)}`}</p><OptimizeResult result={shown} /></>}
  </div>;
}

const KIND: Record<JunkOperation["kind"], string> = { cleanup: "Junk clean-up", leftovers: "Leftovers of removed apps", system: "System clean-up" };
const STATUS: Record<JunkOperation["status"], string> = { inProgress: "In progress", done: "Done", undone: "Undone", partlyUndone: "Partly undone", nothingChanged: "Nothing changed" };

/** Past junk clean-ups from junk_history, with Undo. Also hosts Optimize. */
export function JunkHistoryList() {
  const { state } = useApp();
  const ping = state.backend?.ping;
  const supported = hasCommand(ping, "junk_history");
  const [history, setHistory] = useState<JunkHistory | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const load = useCallback(() => { api.junkHistory().then(setHistory, () => setHistory(null)); }, []);
  useEffect(() => { if (supported) load(); }, [supported, load]);
  if (!supported) return null;
  const undo = async (opId: string) => {
    setUndoing(opId); setNote(null);
    try {
      const r = await undoRun(opId);
      setNote(r.failed > 0 ? `Restored ${plural(r.restored, "item")}. ${plural(r.failed, "item")} couldn’t be restored right now. You can try again.` : `Restored ${plural(r.restored, "item")}.`);
      load();
    } catch (e) { load(); setNote(`Couldn’t undo. ${toAppError(e).message}`); }
    finally { setUndoing(null); }
  };
  return <section className="junk-box" aria-label="Junk clean-ups">
    <h3>Junk clean-ups</h3>
    {history && history.operations.length === 0 && <p className="junk-sub">No junk clean-ups yet.</p>}
    {history && history.operations.length > 0 && <ul>{history.operations.map((op) => <li key={op.opId}>
      <span>{KIND[op.kind]} · {plural(op.items, "item")} · {STATUS[op.status]}
        <span className="junk-sub"> · {ago(op.startedAt)}
          {op.setAsideBytes > 0 && ` · ${size(op.setAsideBytes)} set aside`}
          {op.removedBytes + op.trashedBytes + (op.uninstalledBytes ?? 0) > 0 && ` · ${size(op.removedBytes + op.trashedBytes + (op.uninstalledBytes ?? 0))} freed`}
          {op.canUndo && op.undoUntil && ` · undo until ${new Date(op.undoUntil).toLocaleDateString()}`}</span></span>
      {op.canUndo && <button type="button" className="btn sm" disabled={undoing !== null} onClick={() => { void undo(op.opId); }}>{undoing === op.opId ? "Undoing…" : "Undo"}</button>}
    </li>)}</ul>}
    {note && <p role="status">{note}</p>}
    <JunkOptimize last={history?.lastOptimize} onDone={load} />
  </section>;
}
