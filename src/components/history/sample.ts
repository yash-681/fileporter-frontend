import type { HistoryEntry, Transfer } from "../../types";
import type { DetailItem, HistoryEntryView } from "./feed";
import { fmt } from "../../lib/format";

/* Sample data for the browser prototype only. The desktop app never shows it. */

const DAY = 86_400_000;

const KIND_MAP: Record<string, HistoryEntryView["filter"]> = {
  "rule applied": "organize",
  rule: "organize",
  categorize: "organize",
  organize: "organize",
  rename: "organize",
  copy: "organize",
  move: "organize",
  duplicates: "cleanup",
  "clean-up": "cleanup",
  "clean up": "cleanup",
  cleanup: "cleanup",
  scan: "scans",
};

export interface SampleOperation extends HistoryEntryView {
  /** Prototype-only: sample files and how many of them were skipped. */
  sample: { kind: string; count: number; skipped: number };
}

/** Turns an entry from the prototype's shared state into a History row. */
export function sampleOperation(h: HistoryEntry, at: number): SampleOperation {
  const kind = KIND_MAP[h.kind.toLowerCase()] ?? "other";
  const reason = !h.undo && h.status === "completed" ? h.detail.replace(/^Undo window closed:\s*/i, "") : undefined;
  const skipped = /(\d+) skipped/i.exec(h.detail);
  const detail = reason ? `${h.n.toLocaleString()} ${h.n === 1 ? "file" : "files"}` : h.detail.replace(/\.$/, "");
  return {
    key: `op:${h.id}`, source: "operation", id: h.id, filter: kind, title: h.title, detail, at,
    undoable: h.undo, undone: h.status === "undone", undoReason: reason, itemCount: h.n,
    ...(h.status === "undone" ? { outcome: "undone" } : h.status === "failed" ? { outcome: "failed" } : h.status === "cancelled" ? { outcome: "stopped", outcomeText: "Stopped" }
      : skipped ? { outcome: "partial", outcomeText: "Partly done" } : { outcome: "done" }),
    sample: { kind: h.kind.toLowerCase(), count: h.n, skipped: skipped ? Number(skipped[1]) : 0 },
  };
}

export function sampleTransfer(t: Transfer, at: number): HistoryEntryView {
  const sent = t.dir === "sent";
  const folder = /(\d+) files/.exec(t.what);
  const count = folder ? Number(folder[1]) : t.what.split(",").length;
  const done = t.status === "completed", failed = t.status === "failed";
  const parts = [`${count} ${count === 1 ? "file" : "files"}`, fmt(t.size)];
  if (failed && t.err) parts.push(t.err.replace(/\s+[–—-]\s+/g, ", ").replace(/\.$/, ""));
  return {
    key: `tx:${t.id}`, source: "transfer", id: t.id, filter: "transfers", at, undoable: false, undone: false, itemCount: count,
    title: `${done ? sent ? "Sent " : "Received " : ""}${t.what.replace(/ \(folder, [^)]*\)$/, "")} ${sent ? "to" : "from"} ${t.peer}`, detail: parts.join(", "),
    outcome: done ? "done" : failed ? "failed" : "stopped", outcomeText: done ? undefined : failed ? "Failed" : "Cancelled",
    ...(sent && !done ? { retryLabel: "Try Again" } : {}),
  };
}

/** Extra rows so every kind of entry can be tried in the prototype. */
export function extraSamples(now: number): SampleOperation[] {
  const base = { source: "operation" as const, undone: false, undoable: false };
  return [
    { ...base, key: "op:sample-scan", id: "sample-scan", filter: "scans", title: "Scanned Downloads", detail: "4,812 files checked, 9.6 GB", at: now - 26 * 60_000, itemCount: 0, outcome: "done", sample: { kind: "scan", count: 0, skipped: 0 } },
    { ...base, key: "op:sample-cache", id: "sample-cache", filter: "cleanup", title: "Cleared 3.2 GB of app caches", detail: "182 files moved to the Trash, then emptied", at: now - 3 * DAY - 2 * 3_600_000, itemCount: 182, undoReason: "The Trash was emptied, so these files can’t be put back.", outcome: "done", sample: { kind: "cleanup", count: 182, skipped: 0 } },
    { ...base, key: "op:sample-old", id: "sample-old", filter: "organize", title: "Sorted Desktop into folders", detail: "58 files", at: now - 96 * DAY, itemCount: 58, undoReason: "This is older than 90 days, so its undo details were cleared.", outcome: "done", sample: { kind: "categorize", count: 0, skipped: 0 } },
  ];
}

export function extraTransfers(now: number): HistoryEntryView[] {
  return [{
    key: "tx:sample-declined", source: "transfer", id: "sample-declined", filter: "transfers", title: "Holiday-video.mp4 to Studio iMac",
    detail: "1 file, 880 MB", at: now - 4 * DAY, undoable: false, undone: false, itemCount: 1,
    outcome: "undone", outcomeText: "Declined", retryLabel: "Send Again",
  }];
}

const NAMES: Record<string, string[]> = {
  "rule applied": ["Screenshot 2026-12-18 at 09.14.02.png", "Screenshot 2026-12-18 at 11.40.51.png", "Screenshot 2026-12-17 at 16.03.19.png", "Screenshot 2026-12-16 at 10.22.47.png", "Screenshot 2026-12-15 at 14.55.08.png", "Screenshot 2026-12-14 at 08.31.36.png"],
  duplicates: ["IMG_4021 (1).jpg", "IMG_4022 copy.jpg", "Beach panorama (2).jpg", "IMG_3980 copy.heic", "Family dinner (1).jpg", "IMG_4107 (1).jpg"],
  categorize: ["Invoice-2026-11.pdf", "Quarterly report.docx", "setup-installer.dmg", "holiday-playlist.mp3", "budget.xlsx", "brochure.pdf", "project-files.zip"],
  rename: ["Trip_0001.jpg", "Trip_0002.jpg", "Trip_0003.jpg", "Trip_0004.jpg", "Trip_0005.jpg"],
  cleanup: ["Cache.db", "thumbnails.cache", "update-log.txt", "temp-download.part", "crash-report.log"],
};
const ROUTES: Record<string, [string, string | undefined]> = {
  "rule applied": ["Desktop", "Pictures › Screenshots"],
  duplicates: ["Pictures › Holiday", undefined],
  categorize: ["Downloads", "Downloads › Sorted"],
  rename: ["Pictures › Trip", "Pictures › Trip"],
  cleanup: ["Library › Caches", undefined],
};

/** Files for an operation's detail view, `limit` at a time. */
export function sampleOperationItems(entry: SampleOperation, putBack: Set<string>, limit: number): DetailItem[] {
  const { kind, count, skipped } = entry.sample;
  const names = NAMES[kind] ?? NAMES.categorize;
  const [from, to] = ROUTES[kind] ?? ["Documents", "Documents › Sorted"];
  const total = Math.min(count, limit);
  return Array.from({ length: total }, (_, index) => {
    const base = names[index % names.length];
    const name = index < names.length ? base : base.replace(/(\.[^.]+)$/, ` ${Math.floor(index / names.length) + 1}$1`);
    const id = `${entry.id}-${index}`;
    const isSkipped = index >= count - skipped;
    const removed = kind === "duplicates" || kind === "cleanup";
    const done = entry.undone || putBack.has(id);
    return {
      id, name, selectable: entry.undoable && !done && !isSkipped,
      ...(done ? { place: "Put back" } : isSkipped ? { place: "Skipped: in use by another app", tone: "warn" }
        : { place: `${from} to ${to ?? (removed ? "Trash" : "Sorted")}` }),
    } satisfies DetailItem;
  });
}

export function sampleTransferItems(entry: HistoryEntryView, limit: number): DetailItem[] {
  const folder = /^(.*?) \(folder, (\d+) files\)$/.exec(entry.title);
  if (!folder) return entry.title.split(",").map((name, index) => ({ id: `${entry.id}-${index}`, name: name.trim(), place: "" }));
  const pool = ["hero-banner.png", "logo-dark.svg", "icon-set.zip", "brand-guide.pdf", "photo-shoot-01.jpg", "photo-shoot-02.jpg", "mockup.fig", "readme.txt"];
  const count = Math.min(Number(folder[2]), limit);
  return Array.from({ length: count }, (_, index) => {
    const name = index < pool.length ? pool[index] : pool[index % pool.length].replace(/(\.[^.]+)$/, `-${index}$1`);
    return { id: `${entry.id}-${index}`, name, place: `${folder[1]}, ${fmt(1.2e6 + ((index * 7919) % 9) * 0.8e6)}` };
  });
}
