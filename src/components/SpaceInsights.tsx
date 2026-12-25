import type { Os } from "@bindings/Os";
import type { SpaceInsightsSummary } from "@bindings/SpaceInsightsSummary";
import { fmt } from "../lib/format";

/** Known locations the backend can preview for cleaning, per system. The rest are only measured. */
const CLEANABLE: Record<Os, readonly string[]> = {
  macos: ["user-caches", "xcode-derived-data", "xcode-documentation-cache", "simulator-caches"],
  windows: ["user-temp", "directx-shader-cache"],
  linux: ["user-caches", "legacy-thumbnail-cache"],
};

export function InsightRows({ summary, os, canPreview, busy, onPreview }: {
  summary: SpaceInsightsSummary; os: Os; canPreview: boolean; busy: boolean; onPreview: (id: string) => void;
}) {
  if (!summary.supported) return <p className="org-fact">Known storage locations are not supported on this computer.</p>;
  return <>
    <ul className="org-rows">{summary.items.map((item) => {
      const measured = item.status === "measured" || item.status === "partial";
      const cleanable = CLEANABLE[os].includes(item.id);
      const note = item.status === "partial" ? "Not fully counted" : cleanable ? (canPreview ? "" : "Preview needs a newer backend") : "Measurement only";
      return <li key={item.id} className="plan-file">
        <span className="org-row-text"><b>{item.label}</b><span title={item.note}>{[note, item.location].filter(Boolean).join(", ")}</span></span>
        <span className="plan-count">{item.bytes === undefined ? "Unavailable" : `${item.status === "partial" ? "At least " : ""}${fmt(item.bytes)}`}</span>
        {cleanable && canPreview && <button type="button" className="btn sm" aria-label={`Preview ${item.label}`} disabled={busy || !measured} onClick={() => onPreview(item.id)}>Preview…</button>}
      </li>;
    })}</ul>
    <p className="org-fact">{!summary.complete && "Some locations are incomplete or unavailable. "}These places can overlap, so don’t add them up. A preview lists only files FilePorter has scanned, and its size is not guaranteed reclaimed space.</p>
  </>;
}
