import { useState } from "react";
import { PopMenu } from "../settings/PopMenu";

type Days = "30" | "90" | "180" | "365";
const CHOICES: readonly (readonly [Days, string])[] = [["30", "30 days"], ["90", "90 days"], ["180", "6 months"], ["365", "1 year"]];

/** Clears what is needed to undo old entries; the entries themselves stay listed. */
export function ClearOld({ busy, onClear }: { busy?: boolean; onClear: (days: number) => void }) {
  const [days, setDays] = useState<Days>("90");
  return (
    <details className="history-foot" open>
      <summary>Clear old undo details</summary>
      <div className="history-foot-body">
        <span>Older than</span>
        <PopMenu label="Older than" value={days} options={CHOICES} onChange={setDays} />
        <button type="button" className="btn sm" disabled={busy} onClick={() => onClear(Number(days))}>{busy ? "Clearing…" : "Clear"}</button>
      </div>
      <p>Entries stay listed, but you can no longer undo them or see their files.</p>
    </details>
  );
}
