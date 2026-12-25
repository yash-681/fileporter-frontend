// Two quiet things under the Clean landing, both only when the user asks or opts in:
// "Free Up Space Now" (junk_sweep, never called automatically) and the optional "junk has piled up" line.
import { useEffect, useState } from "react";
import type { JunkIndexStatus } from "@bindings/JunkIndexStatus";
import type { JunkSweepResult } from "@bindings/JunkSweepResult";
import { api } from "../../backend/api";
import { toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { useApp } from "../../state/AppContext";
import { plural, size } from "../clean/model";
import { requestCategory } from "../clean/nav";
import { QUARANTINE_DAYS } from "../clean/junkData";
import { JunkOptimize } from "./JunkOptimize";

/** Plain words for what junk_sweep did. */
export function sweepMessage(result: JunkSweepResult): string {
  const waiting = result.quarantinedBytes > 0 ? ` ${size(result.quarantinedBytes)} is still set aside and will be removed when its ${QUARANTINE_DAYS} days end.` : "";
  const failed = result.failed > 0 ? ` ${plural(result.failed, "item")} couldn’t be removed.` : "";
  if (result.purged > 0) return `Freed ${size(result.purgedBytes)} by removing ${plural(result.purged, "item")} whose undo time had ended.${failed}${waiting}`;
  return `Nothing was ready to remove yet.${failed}${waiting || " Nothing is set aside right now."}`;
}

export function JunkTidy() {
  const { state, go } = useApp();
  const ping = state.backend?.ping;
  const canSweep = hasCommand(ping, "junk_sweep");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [status, setStatus] = useState<JunkIndexStatus | null>(null);
  useEffect(() => {
    if (!hasCommand(ping, "junk_index_status")) return;
    api.junkIndexStatus().then(setStatus, () => setStatus(null));
  }, [ping]);

  const sweep = async () => {
    setBusy(true);
    setMessage(null);
    try { setMessage({ text: sweepMessage(await api.junkSweep()), error: false }); }
    catch (e) { setMessage({ text: `Couldn’t free up space. ${toAppError(e).message}`, error: true }); }
    finally { setBusy(false); }
  };
  const showNudge = !!status?.nudgeEnabled && status.nudgeSuggested && status.safeReclaimableBytes > 0;
  if (!canSweep && !showNudge) return null;
  return <div className="clean-tidy">
    {showNudge && status && <p className="clean-break">About {size(status.safeReclaimableBytes)} of rebuildable junk has piled up.{" "}
      <button type="button" className="clean-link clean-link-acc" onClick={() => { requestCategory("junk"); go("review"); }}>Review It</button></p>}
    {showNudge && <p className="clean-note calm" role="status">Optimize suggested: it frees expired undo items and measures junk again.</p>}
    {showNudge && <JunkOptimize />}
    {canSweep && <p className="clean-break"><button type="button" className="clean-link" disabled={busy} onClick={() => { void sweep(); }}>{busy ? "Freeing Up Space…" : "Free Up Space Now"}</button></p>}
    {message && <p className={message.error ? "clean-note" : "clean-note calm"} role={message.error ? "alert" : "status"}>{message.text}</p>}
    {status && status.staleCount > 0 && <p className="clean-note calm">{plural(status.staleCount, "junk location")} may be out of date. Scan again to refresh {status.staleCount === 1 ? "it" : "them"}.</p>}
  </div>;
}
