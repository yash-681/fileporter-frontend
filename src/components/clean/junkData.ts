// Turns the backend's junk measurements into ordinary Clean items, so they sit in the same categories, selection
// and confirmation as everything else. Items carry rule or app ids only; the backend never accepts a path back.
import type { JunkItem } from "@bindings/JunkItem";
import type { JunkScanSummary } from "@bindings/JunkScanSummary";
import type { OrphanScanSummary } from "@bindings/OrphanScanSummary";
import type { SystemJunkSummary } from "@bindings/SystemJunkSummary";
import { SYSTEM_ASKS } from "../../lib/osWords";
import type { CleanItem } from "./model";

/** Fallback only: the real number is the plan's quarantineDays, known once a preview exists. */
export const QUARANTINE_DAYS = 7;

/** Follows the mode the backend sends. `days` is plan.quarantineDays; before a preview exists the count is not known. */
export function handlingFor(mode: JunkItem["mode"], trashLabel: string, days?: number): string {
  if (mode === "quarantine") return `Kept for ${days ? `${days} day${days === 1 ? "" : "s"}` : "a few days"}. You can undo.`;
  if (mode === "trash") return `Moved to ${trashLabel}.`;
  return "Runs a cleanup tool. This can’t be undone.";
}

const base = { scanId: "", fileKind: "other" as const };

export function ruleItems(summary: JunkScanSummary, trashLabel: string): CleanItem[] {
  if (!summary.supported) return [];
  return summary.items
    .filter((item) => (item.status === "measured" || item.status === "partial") && item.reclaimableBytes > 0)
    .map((item): CleanItem => {
      const notes = [
        item.ownerApp ? `Close ${item.ownerApp} first; it is skipped while open.` : "",
        ...(item.notes ?? []),
        item.sizeBasis === "logical" ? "Size is the file sizes added up; the space freed on disk may differ." : "",
        item.status === "partial" ? `Partly measured: some entries couldn’t be read${item.accessDenied ? " (access denied)" : ""}, so the size is a minimum.` : "",
        item.totalBytes > item.reclaimableBytes ? `${item.minAgeDays}-day minimum age: newer files are left alone.` : "",
      ].filter(Boolean);
      return {
        ...base, key: `junk:rule:${item.id}`, category: "junk", target: { type: "junk", kind: "rule", id: item.id },
        name: item.label, path: item.location, folder: item.location, sizeBytes: item.reclaimableBytes, measuredAt: item.measuredAt, cached: item.cached,
        reason: item.rebuildNote, proof: item.risk === "safe", preselect: item.risk === "safe" && item.mode === "quarantine",
        fileCount: item.fileCount, handling: handlingFor(item.mode, trashLabel), caution: notes.join("\n") || undefined,
      };
    });
}

// Backend evidence strings (fp-fs orphans.rs). Order is not guaranteed, so match on text.
export const LIBRARY_CACHE_NOTE = "Looks like a library cache, not an app. Usually rebuilt when needed; check before removing.";
export const WEAK = /could not be asked|name match only/i;
export const LIBRARY = /looks like a library cache/i;
const isLibraryCache = (evidence: string[]) => evidence.some((line) => LIBRARY.test(line));

export function orphanItems(summary: OrphanScanSummary, trashLabel: string): CleanItem[] {
  if (!summary.supported) return [];
  return summary.apps.filter((app) => app.bytes > 0).map((app): CleanItem => ({
    ...base, key: `junk:orphan:${app.id}`, category: "leftovers", target: { type: "junk", kind: "orphan", id: app.id },
    name: isLibraryCache(app.evidence) ? `${app.id} (library cache)` : app.id, path: app.locations.join(", "), folder: app.locations[0] ?? "", sizeBytes: app.bytes, modifiedAt: app.lastModified,
    reason: isLibraryCache(app.evidence) ? LIBRARY_CACHE_NOTE : (app.evidence.find((line) => !WEAK.test(line) && !LIBRARY.test(line)) ?? "No longer installed."),
    proof: false, preselect: false,
    handling: `Moved to ${trashLabel}. Skipped if the app is running.`,
    // One line per piece of evidence; the details panel tags each by what it is.
    caution: [...app.evidence.filter((line) => line !== app.evidence.find((l) => !WEAK.test(l) && !LIBRARY.test(l))), app.locations.length > 1 ? `Would remove: ${app.locations.join(", ")}.` : ""].filter(Boolean).join("\n") || undefined,
  }));
}

export function systemItems(summary: SystemJunkSummary): CleanItem[] {
  if (!summary.supported || !summary.helperEnabled) return [];
  return summary.items.filter((item) => (item.status === "measured" || item.status === "partial") && item.totalBytes > 0).map((item): CleanItem => ({
    ...base, key: `junk:system:${item.id}`, category: "system", target: { type: "junk", kind: "system", id: item.id },
    name: item.label, path: item.location, folder: item.location, sizeBytes: item.totalBytes, measuredAt: summary.measuredAt,
    reason: item.rebuildNote, proof: false, preselect: false, fileCount: item.entryCount,
    handling: `${SYSTEM_ASKS.short} once, then removes it for good. This can’t be undone.`,
    caution: [item.note, `Only files older than ${item.minAgeDays} days are removed.`].filter(Boolean).join(" "),
  }));
}

export const isJunk = (item: CleanItem) => item.target.type === "junk";
