import { useEffect, useMemo, useState } from "react";
import type { CategorySummary } from "@bindings/CategorySummary";
import type { FileKind } from "@bindings/FileKind";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { forgetScan, useKnownScans } from "../backend/knownScans";

const pathKey = (path: string) => path.replace(/[\\/]+$/, "").normalize("NFC").toLowerCase();
const isInside = (child: string, parent: string) => { const c = pathKey(child); const p = pathKey(parent); return c !== p && (c.startsWith(`${p}/`) || c.startsWith(`${p}\\`)); };

export interface Breakdown {
  key: string;
  /** All indexed locations combined (nested ones counted once, through their parent). */
  categories: CategorySummary[];
  /** File types per indexed location, by folder id. */
  byFolder: Map<string, CategorySummary[]>;
  /** Every indexed location (nested ones too), for the location switcher. */
  indexed: GrantedFolder[];
  /** Top-level indexed locations, the ones summed into `categories`. */
  locations: GrantedFolder[];
  pending: GrantedFolder[];
  loading: boolean;
}

/**
 * File types across every authorised location FilePorter has indexed (the newest scan of each). A location inside
 * another indexed one is counted once, through its parent. Authorised locations without an index are returned as
 * `pending`, never guessed.
 */
export function useIndexedBreakdown(folders: GrantedFolder[] | null, revision: unknown): Breakdown {
  const known = useKnownScans();
  const available = (folders ?? []).filter((folder) => folder.available);
  const indexed = available.filter((folder) => known[folder.id]);
  // A folder inside another indexed one normally counts through its parent. But the parent's scan may have been
  // unable to read it (macOS privacy can block Desktop, Documents or Pictures), so check with real files first.
  const parentOf = (folder: GrantedFolder) => indexed.filter((other) => other !== folder && isInside(folder.path, other.path))
    .sort((a, b) => b.path.length - a.path.length)[0];
  const nested = indexed.flatMap((folder) => {
    const parent = parentOf(folder);
    return parent ? [`${folder.id}>${known[folder.id].scanId}>${known[parent.id].scanId}`] : [];
  }).join(",");
  const [missing, setMissing] = useState<{ key: string; ids: Set<string> }>({ key: "", ids: new Set() });
  useEffect(() => {
    if (!nested) { setMissing({ key: nested, ids: new Set() }); return; }
    let active = true;
    Promise.all(nested.split(",").map(async (entry) => {
      const [folderId, childScan, parentScan] = entry.split(">");
      try {
        const sample = (await api.filesList({ scanId: childScan, limit: 1 })).items[0];
        if (!sample) return null;
        const inParent = (await api.filesList({ scanId: parentScan, query: sample.name, limit: 100 })).items.some((item) => item.path === sample.path);
        return inParent ? null : folderId;
      } catch { return null; }
    })).then((ids) => { if (active) setMissing({ key: nested, ids: new Set(ids.filter((id): id is string => !!id)) }); });
    return () => { active = false; };
  }, [nested, revision]);
  const notCovered = missing.key === nested ? missing.ids : new Set<string>();
  const roots = indexed.filter((folder) => !parentOf(folder) || notCovered.has(folder.id));
  const pending = available.filter((folder) => !known[folder.id] && !roots.some((root) => isInside(folder.path, root.path)));
  const key = indexed.map((folder) => `${folder.id}=${known[folder.id].scanId}`).join(",");
  const rootIds = roots.map((folder) => folder.id).join(",");
  const [loaded, setLoaded] = useState<{ key: string; byFolder: Map<string, CategorySummary[]> }>({ key: "", byFolder: new Map() });
  useEffect(() => {
    if (!key) { setLoaded({ key, byFolder: new Map() }); return; }
    let active = true;
    const pairs = key.split(",").map((pair) => pair.split("=") as [string, string]);
    Promise.all(pairs.map(([folderId, scanId]) => api.categoriesSummary({ scanId }).then((rows) => [folderId, rows] as const).catch((e: unknown) => {
      if (toAppError(e).code === "E_NOT_FOUND") forgetScan(scanId);
      return [folderId, [] as CategorySummary[]] as const;
    }))).then((rows) => { if (active) setLoaded({ key, byFolder: new Map(rows) }); });
    return () => { active = false; };
  }, [key, revision]);
  const byFolder = loaded.key === key ? loaded.byFolder : new Map<string, CategorySummary[]>();
  const categories = useMemo(() => {
    const totals = new Map<FileKind, CategorySummary>();
    for (const id of rootIds.split(",")) for (const row of byFolder.get(id) ?? []) {
      const sum = totals.get(row.kind) ?? { kind: row.kind, fileCount: 0, totalBytes: 0 };
      totals.set(row.kind, { kind: row.kind, fileCount: sum.fileCount + row.fileCount, totalBytes: sum.totalBytes + row.totalBytes });
    }
    return [...totals.values()];
  }, [byFolder, rootIds]);
  return { key, categories, byFolder, indexed, locations: roots, pending, loading: !!key && loaded.key !== key };
}
