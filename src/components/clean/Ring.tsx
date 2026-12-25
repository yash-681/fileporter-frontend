// The status ring in front of a row: fills while something works, then shows how it ended.
import { Check, Minus, X } from "lucide-react";
import { cx } from "../../lib/cx";

export type RingState = "waiting" | "working" | "done" | "partial" | "failed" | "neutral";

/** `share` (0 to 1) fills the ring while working; without it the ring turns, because the real share isn't known. */
export function Ring({ state, share }: { state: RingState; share?: number }) {
  return <span className={cx("clean-ring", state)} aria-hidden="true">
    {(state === "waiting" || state === "working") && <svg viewBox="0 0 24 24" className={cx(state === "working" && share === undefined && "turning")}>
      <circle cx="12" cy="12" r="10.5" />
      {state === "working" && <circle className="fill" cx="12" cy="12" r="10.5" pathLength={100} strokeDasharray={`${Math.max(4, (share ?? 0.25) * 100)} 100`} />}
    </svg>}
    {state === "done" && <Check size={15} strokeWidth={3} />}
    {state === "failed" && <X size={15} strokeWidth={3} />}
    {state === "neutral" && <Minus size={15} strokeWidth={3} />}
    {state === "partial" && <b>!</b>}
  </span>;
}
