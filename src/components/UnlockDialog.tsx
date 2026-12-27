import { useLayoutEffect, useRef, useState } from "react";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { closeUnlock, useLicence } from "../backend/licence";
import { LicenceKey } from "./LicenceKey";
import { size } from "./clean/model";
import "../styles/licence.css";

/** Shown when the free plan reaches something it doesn't include: deleting, or sending a file over 1 GB. */
export function UnlockDialog() {
  const { status, asked } = useLicence();
  const ref = useRef<HTMLDialogElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const open = !!asked && !!status;

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !open) return;
    setProblem(null);
    setOpened(false);
    dialog.showModal();
    return () => { dialog.close(); };
  }, [open]);

  if (!asked || !status) return null;
  const buy = async () => {
    setProblem(null);
    try { await api.licenceBuy(); setOpened(true); }
    catch (e) { setProblem(toAppError(e).message); }
  };
  const done = () => { const next = asked.then; closeUnlock(); next?.(); };
  const sending = asked.why === "fileSize";
  const title = sending ? "Send files larger than 1 GB" : asked.bytes ? `Get ${size(asked.bytes)} back` : "Unlock deleting";
  return (
    <dialog ref={ref} className="unlock-dialog" aria-labelledby="unlock-title" aria-describedby="unlock-text"
      onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeUnlock(); } }}
      onCancel={(event) => { event.preventDefault(); closeUnlock(); }}>
      <h2 id="unlock-title">{title}</h2>
      <p id="unlock-text">{status.ended ? "The licence on this computer is no longer active. "
        : ""}{sending ? "The free plan sends files up to 1 GB each. A licence removes the limit and unlocks cleaning too."
        : "Scanning is free. Deleting needs a licence: pay once, with no subscription."}</p>
      <p>Porter covers 2 computers. Fleet covers 10.</p>
      <button type="button" className="btn pri unlock-buy" onClick={() => { void buy(); }} autoFocus>See Plans and Buy</button>
      {opened && <p className="unlock-note" role="status">The plans opened in your browser. Your key arrives by email right after you pay.</p>}
      {problem && <p className="licence-problem" role="alert">{problem}</p>}
      <LicenceKey label="Already have a key?" onDone={done} />
      <div className="unlock-end"><button type="button" className="btn" onClick={closeUnlock}>Not Now</button></div>
    </dialog>
  );
}
