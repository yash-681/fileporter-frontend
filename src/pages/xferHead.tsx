import { createContext, useContext, useLayoutEffect, useRef } from "react";
import { Check, Square, X } from "lucide-react";
import type { TransferProgress } from "@bindings/TransferProgress";
import { inferFileKind } from "../lib/categoryFiles";
import { formatDuration, speedText } from "../lib/transfers";

/** What a Transfer screen puts in the shared head (back link, title, one line under it). Presentation only. */
export interface XferHeadState {
  title?: string;
  sub?: string;
  /** A back link above the title. Screens with one hide the section tabs. */
  back?: { label: string; onClick: () => void };
  /** How a finished transfer ended, as a large mark beside the title. */
  badge?: "done" | "failed" | "stopped";
}
export const XferHeadContext = createContext<((head: XferHeadState | null) => void) | null>(null);

/** Renders nothing; asks the Transfer workspace to show this head while the screen is mounted. */
export function XferHead({ title, sub, back, badge }: XferHeadState) {
  const set = useContext(XferHeadContext);
  const click = useRef<() => void>(() => {});
  click.current = back?.onClick ?? (() => {});
  const backLabel = back?.label;
  useLayoutEffect(() => {
    set?.({ title, sub, badge, back: backLabel ? { label: backLabel, onClick: () => click.current() } : undefined });
    return () => set?.(null);
  }, [set, title, sub, badge, backLabel]);
  return null;
}

const MARKS = { done: Check, failed: X, stopped: Square };
/** The round mark of a finished step: green tick, red cross, grey stop. */
export function XferBadge({ tone }: { tone: keyof typeof MARKS }) {
  const Icon = MARKS[tone];
  return <span className={`xfer-badge ${tone}`} aria-hidden="true"><Icon size="58%" strokeWidth={2.6} /></span>;
}

/** The status ring of a running step: fills blue with the share done and turns into a green tick at the end. */
export function Ring({ value = 0, active = false }: { value?: number; active?: boolean }) {
  if (value >= 1) return <span className="xfer-ring done" aria-hidden="true" />;
  return <svg className="xfer-ring" viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="12" r="10.5" />
    {active && <circle className="now" cx="12" cy="12" r="10.5" pathLength={1} strokeDasharray={`${Math.max(0.03, value)} 1`} transform="rotate(-90 12 12)" />}
  </svg>;
}

const KINDS: Record<string, string> = { video: "Video", image: "Image", audio: "Audio", document: "Document", archive: "Archive", code: "Code" };
/** "18 files" for a folder, else the kind of file. */
export const aboutItem = (item: { name: string; isFolder: boolean; fileCount: number }) =>
  item.isFolder ? `${item.fileCount.toLocaleString()} ${item.fileCount === 1 ? "file" : "files"}`
    : /\.pdf$/i.test(item.name) ? "PDF" : KINDS[inferFileKind(item.name)] ?? "File";

/** "48 MB/s (384 Mbps), about 18 sec left". Empty until the backend has measured a speed. */
export function speedAndTime({ bytesPerSecond, secondsLeft }: TransferProgress): string {
  if (!bytesPerSecond) return "";
  const speed = speedText(bytesPerSecond);
  if (secondsLeft === undefined) return speed;
  return `${speed}, ${secondsLeft < 60 ? `about ${Math.max(1, secondsLeft)} sec` : formatDuration(secondsLeft)} left`;
}
