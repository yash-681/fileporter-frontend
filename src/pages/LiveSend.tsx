import { useState } from "react";
import type { AppError } from "@bindings/AppError";
import type { PickedItems } from "@bindings/PickedItems";
import type { TransferProgress } from "@bindings/TransferProgress";
import { toAppError } from "../backend/call";
import { KeepAwakeNote } from "../components/KeepAwakeNote";
import { cx } from "../lib/cx";
import { fmt } from "../lib/format";
import { FINAL_TRANSFER_STATES, INTERRUPT_LABELS, resumeErrorMessage, resumeNeedsRetry } from "../lib/transfers";
import { useApp } from "../state/AppContext";
import { useSharing } from "../state/SharingContext";
import { useTransferProgress } from "../state/transferProgress";
import { osText, TransferBar } from "../components/ShareVisuals";
import { aboutItem, Ring, speedAndTime, XferHead, type XferHeadState } from "./xferHead";

const errorText = (error: AppError) => error.code === "E_INTERNAL" ? "Something unexpected went wrong." : error.message;

export function LiveSend() {
  const { go } = useApp();
  const { devices, send, selectItems, selectDevice, startSend, cancelSend, retrySend, resumeTransfer, resetSend } = useSharing();
  const [step, setStep] = useState(send.selection ? 2 : 1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [resumeError, setResumeError] = useState<AppError | null>(null);
  const device = devices.find((item) => item.deviceId === send.deviceId);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try { await action(); }
    catch (e) { setError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const resume = async () => {
    if (!send.transferId) return;
    setBusy(true);
    setResumeError(null);
    try { await resumeTransfer(send.transferId); }
    catch (e) { setResumeError(toAppError(e)); }
    finally { setBusy(false); }
  };
  const selection = send.selection;
  const trusted = devices.filter((item) => item.state === "trusted");
  const others = devices.filter((item) => item.state !== "trusted");
  const count = selection?.items.length ?? 0;
  const finished = !!send.state && FINAL_TRANSFER_STATES.includes(send.state);
  const live = !!send.transferId && !finished;
  const paused = send.state === "interrupted";
  const asked = send.state === "awaitingApproval";
  const waiting = live && !["transferring", "verifying", "interrupted", "resuming"].includes(send.state ?? "");
  const toName = device?.name ?? "the other computer";

  const head = (): XferHeadState => {
    if (!send.transferId) {
      if (step === 2) return { title: "Send to", sub: "Step 2 of 6. Paired computers that are online", back: { label: "Files", onClick: () => setStep(1) } };
      return count ? { sub: `Step 1 of 6. ${count.toLocaleString()} ${count === 1 ? "item" : "items"}, ${fmt(selection!.totalBytes)}` } : { sub: "What do you want to send?" };
    }
    switch (send.state) {
      case "completed": return { title: "Sent", sub: `To ${toName}. Every file arrived and was verified`, badge: "done" };
      case "declined": return { title: "Declined", sub: `${toName} didn’t accept the files`, badge: "stopped" };
      case "cancelled": return { title: "Cancelled", sub: `This computer to ${toName}`, badge: "stopped" };
      case "failed": return { title: "Didn’t send", sub: `This computer to ${toName}`, badge: "failed" };
      case "interrupted": return { title: "Paused", sub: send.reason ? INTERRUPT_LABELS[send.reason] : "The transfer stopped" };
      case "resuming": return { title: "Reconnecting", sub: `This computer to ${toName}` };
      case "verifying": return { title: "Verifying", sub: `This computer to ${toName}` };
      case "transferring": return { title: "Sending", sub: `This computer to ${toName}` };
      case "awaitingApproval": return { title: "Waiting for approval", sub: `Step 3 of 6. Someone at ${toName} needs to accept` };
      default: return { title: "Connecting", sub: `Step 3 of 6. Asking ${toName}` };
    }
  };
  const headProps = head();
  return (
    <div className="share-page xfer-send">
      <XferHead {...headProps} />
      <p className="sr" role="status">{send.transferId ? `${headProps.title}. ${headProps.sub}` : ""}</p>
      {error && <div className="op-banner err" role="alert"><div className="op-banner-body"><b>Couldn’t continue</b><span>{errorText(error)}</span></div><button className="op-dismiss" aria-label="Dismiss" onClick={() => setError(null)}>×</button></div>}

      {!send.transferId && step === 1 && <section className="xfer-section" aria-label="Choose files">
        {count ? <>
          <div className="xfer-list">
            {selection!.items.map((item, index) => <div key={`${item.name}:${index}`} className="xfer-line">
              <span className="xfer-line-text"><b title={item.name}>{item.name}</b><span>{aboutItem(item)}</span></span>
              <span className="xfer-fig">{fmt(item.sizeBytes)}</span>
            </div>)}
          </div>
          <div className="xfer-foot">
            <div className="xfer-btns">
              <button className="btn pri" disabled={!selection?.selectionId || busy} onClick={() => setStep(2)}>Choose a Computer</button>
              <button className="btn" disabled={busy} onClick={resetSend}>Clear</button>
            </div>
          </div>
        </> : <>
          <div className="xfer-list send-pick">
            <button type="button" className="xfer-line nav" disabled={busy} onClick={() => { void run(() => selectItems("files")); }}>
              <span className="xfer-line-text"><b>Choose files</b><span>One or more files</span></span><span className="fp-arrow" aria-hidden="true">›</span>
            </button>
            <button type="button" className="xfer-line nav" disabled={busy} onClick={() => { void run(() => selectItems("folder")); }}>
              <span className="xfer-line-text"><b>Choose a folder</b><span>Everything inside goes too</span></span><span className="fp-arrow" aria-hidden="true">›</span>
            </button>
          </div>
          <div className="xfer-foot"><p className="xfer-note">Files go straight to the other computer, encrypted.</p></div>
        </>}
      </section>}

      {!send.transferId && step === 2 && <section className="xfer-section" aria-label="Choose a computer">
        {trusted.length ? <div className="xfer-list dev-list" role="radiogroup" aria-label="Paired computers">
          {trusted.map((item) => <button key={item.deviceId} role="radio" aria-checked={item.deviceId === send.deviceId} className={cx("xfer-line radio", item.deviceId === send.deviceId && "sel")} onClick={() => selectDevice(item.deviceId)}>
            <span className="xfer-radio" aria-hidden="true" />
            <span className="xfer-line-text"><b>{item.name}</b><span>{osText(item.os, item.osVersion)}, paired, online</span></span>
          </button>)}
        </div> : <div className="xfer-list"><div className="xfer-empty share-empty"><b>No paired computers online</b><p>Pair a computer in Nearby Devices, then come back.</p></div></div>}
        <div className="xfer-foot">
          <div className="xfer-btns">
            <button className="btn pri" disabled={busy || device?.state !== "trusted" || !selection?.selectionId} onClick={() => { void run(startSend); }}>{busy ? "Sending Request…" : device?.state === "trusted" ? `Send to ${device.name}` : "Send"}</button>
          </div>
          <p className="xfer-note">Don’t see it? <button type="button" className="clean-link" onClick={() => go("devices")}>Nearby Devices</button></p>
          {others.length > 0 && <p className="xfer-note">{others.length} other {others.length === 1 ? "computer isn’t" : "computers aren’t"} paired or online.</p>}
        </div>
      </section>}

      {waiting && <section className="xfer-section share-live" aria-label="Transfer in progress">
        <div className="xfer-list">
          <div className="xfer-line"><Ring value={asked ? 1 : 0} active /><span className="xfer-line-text"><b>{asked ? "Asked" : "Ask"} {toName}</b></span><span className="xfer-fig soft">{asked ? "Done" : "Connecting"}</span></div>
          <div className="xfer-line"><Ring /><span className="xfer-line-text"><b>Accept on the other computer</b></span><span className="xfer-fig soft">Waiting</span></div>
          <div className="xfer-line"><Ring /><span className="xfer-line-text"><b>Transfer</b></span><span className="xfer-fig soft">{selection ? fmt(selection.totalBytes) : ""}</span></div>
          <div className="xfer-line"><Ring /><span className="xfer-line-text"><b>Verify</b></span><span className="xfer-fig soft">Every file</span></div>
        </div>
        <div className="xfer-foot"><div className="xfer-btns"><button className="btn" disabled={busy} onClick={() => { void run(cancelSend); }}>Cancel</button></div></div>
      </section>}

      {live && !waiting && <section className={`xfer-section share-live${paused ? " paused" : ""}`} aria-label="Transfer in progress">
        <Moving transferId={send.transferId!} selection={selection} verifying={send.state === "verifying"} paused={paused} />
        <div className="xfer-foot">
          {resumeError && <div className="op-banner err" role="alert"><div className="op-banner-body"><span>{resumeErrorMessage(resumeError)}</span></div></div>}
          <div className="xfer-btns">
            {paused && <button className="btn pri" disabled={busy} onClick={() => { void resume(); }}>Resume</button>}
            {paused && resumeError && resumeNeedsRetry(resumeError) && <button className="btn" disabled={busy} onClick={() => { setResumeError(null); void run(retrySend); }}>Retry From Start</button>}
            <button className="btn" disabled={busy} onClick={() => { void run(cancelSend); }}>Cancel Transfer</button>
          </div>
          <MovingNote transferId={send.transferId!} state={send.state} toName={toName} />
          {paused && <p className="xfer-note warn">{send.error ? errorText(send.error) : "It can continue where it left off."} FilePorter keeps retrying for 10 minutes.</p>}
          <KeepAwakeNote />
        </div>
      </section>}

      {send.transferId && finished && <section className="xfer-section" aria-label="Transfer result">
        <div className="xfer-list">
          {send.state === "completed" || send.state === "declined" ? (selection?.items ?? []).map((item, index) => <div key={`${item.name}:${index}`} className="xfer-line">
            <span className={cx("xfer-ring", send.state === "completed" ? "done" : "stop")} aria-hidden="true" /><span className="xfer-line-text"><b title={item.name}>{item.name}</b></span>
            <span className="xfer-fig soft">{send.state === "completed" ? fmt(item.sizeBytes) : "Not sent"}</span></div>)
            : <div className="xfer-line"><span className={cx("xfer-ring", send.state === "failed" ? "fail" : "stop")} aria-hidden="true" /><span className="xfer-line-text wrap"><b>{send.state === "cancelled" ? "The transfer was cancelled" : "The transfer failed"}</b>
              <span>{send.error ? errorText(send.error) : "Files that hadn’t finished were not sent."}</span></span></div>}
        </div>
        <div className="xfer-foot"><div className="xfer-btns">
          {(send.state === "cancelled" || send.state === "declined" || (send.state === "failed" && send.error?.retryable)) && <button className="btn pri" disabled={busy} onClick={() => { void run(retrySend); }}>{send.state === "declined" ? "Send Again" : "Try Again"}</button>}
          <button className={cx("btn", send.state === "completed" && "pri")} onClick={() => { resetSend(); setStep(1); }}>Done</button>
          <button className="btn" onClick={() => go("history")}>View in History</button>
        </div></div>
      </section>}
    </div>
  );
}

/**
 * How far each picked item is, 0 to 1 (undefined = under way, share unknown). Items go out one after another in the order
 * they were picked, so the byte count says which are done; when the other side skips some, only the current item is known.
 */
function shares(selection: PickedItems, progress: TransferProgress): (number | undefined)[] {
  if (progress.totalBytes === selection.totalBytes) {
    let before = 0;
    return selection.items.map((item) => {
      const sent = progress.bytesDone - before;
      before += item.sizeBytes;
      return item.sizeBytes ? Math.max(0, Math.min(1, sent / item.sizeBytes)) : sent > 0 ? 1 : 0;
    });
  }
  const now = selection.items.findIndex((item) => progress.currentItem === item.name || progress.currentItem?.startsWith(`${item.name}/`));
  return selection.items.map((_, index) => index < now ? 1 : index === now ? undefined : 0);
}

/** The bar and one line per item. Kept small: this is all that redraws while files move. */
function Moving({ transferId, selection, verifying, paused }: { transferId: string; selection: PickedItems | null; verifying: boolean; paused: boolean }) {
  const progress = useTransferProgress(transferId);
  const done = verifying ? selection?.items.map(() => 1) : progress && selection ? shares(selection, progress) : [];
  const now = done?.findIndex((share) => share !== 1) ?? -1;
  const percent = verifying ? 100 : progress?.totalBytes ? Math.min(100, Math.round((progress.bytesDone / progress.totalBytes) * 100)) : null;
  return <>
    <div className="xfer-progress-row">
      <TransferBar done={verifying ? 1 : progress?.bytesDone} total={verifying ? 1 : progress?.totalBytes || undefined} tone={paused ? "warn" : "acc"} label="Transfer progress" />
      {percent !== null && <span className="op-percent">{percent}%</span>}
    </div>
    <div className="xfer-list">
      {(selection?.items ?? []).map((item, index) => {
        const share = done?.[index];
        const active = !!progress && !verifying && index === now;
        return <div key={`${item.name}:${index}`} className="xfer-line"><Ring value={share} active={active} /><span className="xfer-line-text"><b title={item.name}>{item.name}</b></span>
          <span className="xfer-fig soft">{share === 1 ? "Done" : !active ? "Waiting" : share === undefined ? (paused ? "Paused" : "Sending") : `${fmt(share * item.sizeBytes)} of ${fmt(item.sizeBytes)}`}</span></div>;
      })}
    </div>
  </>;
}

function MovingNote({ transferId, state, toName }: { transferId: string; state: string | null; toName: string }) {
  const progress = useTransferProgress(transferId);
  if (state === "verifying") return <p className="xfer-note">Everything was sent. {toName} is checking every file.</p>;
  if (!progress) return <p className="xfer-note">Getting ready…</p>;
  return <p className="xfer-note">{fmt(progress.bytesDone)} of {fmt(progress.totalBytes)}
    {state === "transferring" && speedAndTime(progress) && `, ${speedAndTime(progress)}`}
    {progress.resumedFromBytes ? `, resumed at ${fmt(progress.resumedFromBytes)}` : ""}.</p>;
}
