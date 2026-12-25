import { useCallback, useEffect, useRef, useState } from "react";
import { toAppError } from "../../backend/call";
import type { DetailItem, DetailPage } from "./feed";

export type PageLoader = (cursor?: string) => Promise<DetailPage>;

export const errorText = (e: unknown) => {
  const error = toAppError(e);
  return error.code === "E_INTERNAL" ? "Something unexpected went wrong." : error.message;
};

export interface Pages {
  /** null until the first page is here. */
  items: DetailItem[] | null;
  hasMore: boolean;
  loadingMore: boolean;
  error: string | null;
  cantUndo?: string;
  more: () => void;
  retry: () => void;
}

/** The files of one entry, a page at a time. Loads again when `version` changes. */
export function usePages(load: PageLoader, version: unknown = 0): Pages {
  const [page, setPage] = useState<DetailPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(load);
  latest.current = load;
  const run = useRef(0);

  useEffect(() => {
    const id = ++run.current;
    setError(null);
    latest.current().then((value) => { if (id === run.current) setPage(value); },
      (e: unknown) => { if (id === run.current) { setPage(null); setError(errorText(e)); } });
    return () => { run.current++; };
  }, [version, attempt]);

  const more = useCallback(() => {
    if (!page?.nextCursor || loadingMore) return;
    const id = run.current;
    setLoadingMore(true);
    setError(null);
    latest.current(page.nextCursor).then(
      (next) => { if (id === run.current) setPage({ ...next, items: [...page.items, ...next.items] }); },
      (e: unknown) => { if (id === run.current) setError(errorText(e)); },
    ).finally(() => setLoadingMore(false));
  }, [page, loadingMore]);

  return {
    items: page?.items ?? null, hasMore: !!page?.nextCursor, loadingMore, error, cantUndo: page?.cantUndo, more,
    retry: () => { if (page) more(); else setAttempt((value) => value + 1); },
  };
}
