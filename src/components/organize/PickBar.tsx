import { useEffect, useRef } from "react";

/** Ticks a whole list, or nothing. It sits above the list and stays put while that scrolls. */
export function PickBar({ picked, total, all, busy = false, disabled = false, label, onAll, onNone }: {
  picked: number; total: number; all: boolean; busy?: boolean; disabled?: boolean;
  /** What the box says while nothing is ticked, e.g. "Select all 12 files". */
  label: string;
  onAll: () => void; onNone: () => void;
}) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (box.current) box.current.indeterminate = picked > 0 && !all; }, [picked, all]);
  return <div className="org-pick">
    <label><input ref={box} type="checkbox" checked={all} disabled={busy || disabled} onChange={() => { if (all) onNone(); else onAll(); }} />
      {busy ? "Selecting…" : picked ? `${picked.toLocaleString()} of ${total.toLocaleString()} selected` : label}</label>
    {picked > 0 && !busy && <span>{!all && <button type="button" className="org-link" disabled={disabled} onClick={onAll}>Select All</button>}
      <button type="button" className="org-link" disabled={disabled} onClick={onNone}>Deselect All</button></span>}
  </div>;
}
