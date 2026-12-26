import { installUpdate, updateLater, updateStage, useUpdates } from "../backend/updates";
import type { UpdateProgress } from "@bindings/UpdateProgress";
import { useApp } from "../state/AppContext";

/** How far the update is: what it is doing now, with a bar that only fills for real progress. */
export function UpdateSteps({ progress }: { progress: UpdateProgress | null }) {
  const { text, share } = updateStage(progress);
  const pct = share === undefined ? null : Math.round(share * 100);
  return <span className="update-steps">
    <span role="status">{pct === null || progress?.phase !== "downloading" ? text : `${text} (${pct}%)`}</span>
    <span className="review-progress" role="progressbar" aria-label="Update progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
      <i className={pct === null ? "turning" : undefined} style={pct === null ? undefined : { width: `${pct}%` }} /></span>
  </span>;
}

export function UpdateBanner() {
  const { toast } = useApp();
  const { update, later, installing, progress, failed } = useUpdates();
  if (!update || later) return null;
  const install = () => { void installUpdate().then((result) => { if (result === "current") toast("FilePorter is already up to date."); }); };
  if (installing) return <div className="banner info update-banner">
    <div className="flex-1"><b>Updating to FilePorter {update.version}</b><UpdateSteps progress={progress} /></div>
  </div>;
  return <div className="banner info update-banner" role="status">
    <div className="flex-1"><b>FilePorter {update.version} is available</b> (you have {update.currentVersion}). {failed ? <span className="update-failed">{failed}</span> : "It downloads, then FilePorter restarts by itself."}
      {update.notes && !failed && <div className="small muted">{update.notes}</div>}</div>
    <button className="btn sm pri" onClick={install}>{failed ? "Try Again" : "Update Now"}</button>
    <button className="btn sm" onClick={updateLater}>Later</button>
  </div>;
}
