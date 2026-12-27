// The lists behind Organize's Files tab: indexed files and files to organize (a preview's actions).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppError } from "@bindings/AppError";
import type { CategorizePreviewRequest } from "@bindings/CategorizePreviewRequest";
import type { FileItem } from "@bindings/FileItem";
import type { FileListRequest } from "@bindings/FileListRequest";
import type { Plan } from "@bindings/Plan";
import { api } from "./api";
import { toAppError } from "./call";
import { organizePreview } from "./organizeCounts";
import { loadPlanActions } from "./plans";

interface Page<T> { items: T[]; next?: string; total?: number }

/** Loads a list page by page. `request` must keep its identity while nothing changed; null shows nothing. */
function usePages<R, T>(request: R | null, load: (request: R, cursor?: string) => Promise<Page<T>>, revision: number) {
  const [page, setPage] = useState<Page<T> | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const turn = useRef(0);
  const loader = useRef(load);
  loader.current = load;
  useEffect(() => {
    const id = ++turn.current;
    setError(null);
    setLoadingMore(false);
    if (request === null) { setPage(null); setLoading(false); return; }
    setLoading(true);
    loader.current(request).then((value) => { if (id === turn.current) setPage(value); })
      .catch((e: unknown) => { if (id === turn.current) { setPage(null); setError(toAppError(e)); } })
      .finally(() => { if (id === turn.current) setLoading(false); });
  }, [request, revision, attempt]);
  const more = useCallback(() => {
    if (request === null || !page?.next || loadingMore) return;
    const id = turn.current;
    setLoadingMore(true);
    loader.current(request, page.next).then((value) => { if (id === turn.current) setPage({ ...value, items: [...page.items, ...value.items], total: page.total }); })
      .catch((e: unknown) => { if (id === turn.current) setError(toAppError(e)); })
      .finally(() => { if (id === turn.current) setLoadingMore(false); });
  }, [request, page, loadingMore]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { page, loading, loadingMore, error, setError, more, reload };
}

export function useFileList(request: FileListRequest | null, revision: number) {
  return usePages<FileListRequest, FileItem>(request, (req, cursor) => api.filesList({ ...req, limit: 50, ...(cursor ? { cursor } : {}) })
    .then((page) => ({ items: page.items, next: page.nextCursor, total: page.total })), revision);
}

/** The most files one selection holds: more than this can't be moved in one go. */
export const PICK_MAX = 10_000;
/** Every file a list holds, for "Select all". */
export async function allFiles(request: FileListRequest): Promise<FileItem[]> {
  const found: FileItem[] = [];
  let cursor: string | undefined;
  do {
    const page = await api.filesList({ ...request, limit: 500, ...(cursor ? { cursor } : {}) });
    found.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor && found.length < PICK_MAX);
  return found.slice(0, PICK_MAX);
}

/** The organize preview itself. `everything` loads all its files, so a search covers the whole list and not only the first page. */
export function useOrganizePlan(request: CategorizePreviewRequest | null, everything: boolean, revision: number) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const turn = useRef(0);
  useEffect(() => {
    const id = ++turn.current;
    setPlan(null);
    setError(null);
    if (!request) { setLoading(false); return; }
    setLoading(true);
    organizePreview(request).then((value) => { if (id === turn.current) setPlan(value); })
      .catch((e: unknown) => { if (id === turn.current) setError(toAppError(e)); })
      .finally(() => { if (id === turn.current) setLoading(false); });
  }, [request, revision, attempt]);
  const rest = !!plan && plan.actions.length < plan.actionCount;
  useEffect(() => {
    if (!everything || !rest || !plan) return;
    const id = turn.current;
    loadPlanActions(plan).then((full) => { if (id === turn.current) setPlan({ ...full, nextActionsCursor: undefined }); })
      .catch((e: unknown) => { if (id === turn.current) setError(toAppError(e)); });
  }, [everything, rest, plan]);
  const reload = useCallback(() => setAttempt((value) => value + 1), []);
  return { plan, loading, error, complete: !!plan && !rest, reload };
}

const DATE_PAGES = 40;
/**
 * Ids of the files changed between two dates: a preview's files carry no date, the file list does. `ids` is null while
 * loading, and `known` turns false when the list is too long (or failed), so nobody acts on half an answer.
 */
export function useChangedBetween(scanId: string | undefined, after?: string, before?: string): { ids: Set<string> | null; known: boolean } {
  const [result, setResult] = useState<{ key: string; ids: Set<string> | null; known: boolean }>({ key: "", ids: null, known: true });
  const key = scanId && (after || before) ? `${scanId}|${after ?? ""}|${before ?? ""}` : "";
  useEffect(() => {
    if (!key || !scanId) return;
    let active = true;
    void (async () => {
      const ids = new Set<string>();
      let cursor: string | undefined;
      try {
        for (let page = 0; page < DATE_PAGES; page++) {
          const next = await api.filesList({ scanId, limit: 500, ...(after ? { modifiedAfter: after } : {}), ...(before ? { modifiedBefore: before } : {}), ...(cursor ? { cursor } : {}) });
          if (!active) return;
          next.items.forEach((file) => ids.add(file.id));
          cursor = next.nextCursor;
          if (!cursor) { setResult({ key, ids, known: true }); return; }
        }
      } catch { /* handled below: the set isn't known */ }
      if (active) setResult({ key, ids: null, known: false });
    })();
    return () => { active = false; };
  }, [key, scanId, after, before]);
  return useMemo(() => result.key === key ? { ids: result.ids, known: result.known } : { ids: null, known: true }, [result, key]);
}
