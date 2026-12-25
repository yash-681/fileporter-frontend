import type { ReactNode } from "react";
import type { DetailItem } from "./feed";
import { usePages, type PageLoader, type Pages } from "./usePages";

/** Loading, failed, empty, then the files with "Show More". `row` draws one file. */
export function FileList({ pages, items = pages.items, row, total, emptyText }: {
  pages: Pages;
  items?: DetailItem[] | null;
  row: (item: DetailItem) => ReactNode;
  total?: number;
  emptyText: string;
}) {
  const failed = pages.error && (
    <p className="history-detail-error" role="alert"><span>Couldn’t load the files. {pages.error}</span><button type="button" className="btn sm" onClick={pages.retry}>Try Again</button></p>
  );
  if (!items) return failed || <p className="history-detail-empty" role="status">Loading the files…</p>;
  if (!items.length && !pages.hasMore) return <p className="history-detail-empty">{emptyText}</p>;
  return <>
    <ul className="history-files">{items.map(row)}</ul>
    {failed}
    {pages.hasMore && !failed && (
      <button type="button" className="btn sm history-more" disabled={pages.loadingMore} onClick={pages.more}>
        {pages.loadingMore ? "Loading…" : total ? `Show More (${items.length.toLocaleString()} of ${total.toLocaleString()})` : "Show More"}
      </button>
    )}
  </>;
}

/** The opened part of a History row: the files, each with where it went, and a way to put back only some of them. */
export function DetailPanel({ load, version, total, note, onPutBack, putBackDisabled, emptyText = "No file details are kept for this entry." }: {
  load: PageLoader;
  /** A new value loads the files again. */
  version?: unknown;
  total?: number;
  note?: string;
  onPutBack?: () => void;
  putBackDisabled?: boolean;
  emptyText?: string;
}) {
  const pages = usePages(load, version);
  const several = (pages.items?.filter((item) => item.selectable).length ?? 0) > 1;
  return (
    <div className="history-detail">
      {note && <p className="history-detail-empty">{note}</p>}
      <FileList pages={pages} total={total} emptyText={emptyText} row={(item) => (
        <li key={item.id} className="history-file"><span title={item.name}>{item.name}</span><span className={item.tone} title={item.place}>{item.place}</span></li>
      )} />
      {several && onPutBack && <button type="button" className="btn sm" disabled={putBackDisabled} onClick={onPutBack}>Put Back Selected…</button>}
    </div>
  );
}
