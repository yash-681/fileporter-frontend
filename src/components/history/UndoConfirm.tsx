import { useEffect, useId, useRef, useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { DetailPage } from "./feed";
import { FileList } from "./DetailPanel";
import { usePages } from "./usePages";

export interface UndoRequest {
  entryKey: string;
  title: string;
  detail?: string;
  /** Ask which files to put back instead of undoing all of it. */
  choose?: boolean;
  /** Put back only these files. */
  itemIds?: string[];
}
export type UndoLoader = (request: UndoRequest, cursor?: string) => Promise<DetailPage>;

/** "Undo this?" with the files that go back. Native modal dialog: traps focus, Escape cancels. */
export function UndoConfirm({ request, starting, load, onCancel, onConfirm }: {
  request: UndoRequest | null;
  starting: boolean;
  load: UndoLoader;
  onCancel: () => void;
  onConfirm: (request: UndoRequest) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (request && !dialog.open) {
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
      dialog.querySelector<HTMLElement>("[data-first]")?.focus();
    } else if (!request && dialog.open) {
      dialog.close();
      const target = returnFocus.current;
      returnFocus.current = null;
      if (target?.isConnected && !(target instanceof HTMLButtonElement && target.disabled)) target.focus();
    }
  }, [request]);
  return (
    <dialog ref={ref} className="history-dialog" aria-labelledby={titleId}
      onCancel={(e) => { e.preventDefault(); if (!starting) onCancel(); }}>
      {request && <Question key={`${request.entryKey} ${request.choose}`} {...{ request, starting, load, onCancel, onConfirm, titleId }} />}
    </dialog>
  );
}

function Question({ request, starting, load, onCancel, onConfirm, titleId }: {
  request: UndoRequest; starting: boolean; load: UndoLoader; onCancel: () => void; onConfirm: (request: UndoRequest) => void; titleId: string;
}) {
  const pages = usePages((cursor) => load(request, cursor));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const items = pages.items?.filter((item) => item.selectable) ?? null;
  const { choose } = request;
  const toggle = (id: string) => setTicked((old) => { const next = new Set(old); if (!next.delete(id)) next.add(id); return next; });
  const picked = items?.filter((item) => ticked.has(item.id)).map((item) => item.id) ?? [];
  return (
    <div className="history-dialog-body">
      <button type="button" className="xfer-back" data-first={choose || undefined} disabled={starting} onClick={onCancel}><ChevronLeft size={18} aria-hidden="true" />History</button>
      <h2 id={titleId}>{choose ? "Put back" : "Undo this?"}</h2>
      <p className="history-dialog-what">{request.detail && !choose ? `${request.title}, ${request.detail}` : request.title}</p>
      <div className="history-dialog-files">
        {pages.cantUndo ? <p className="history-dialog-cant" role="alert"><b>Can’t undo.</b> {pages.cantUndo}</p>
          : <FileList pages={pages} items={items} emptyText="The file list for this entry wasn’t kept." row={(item) => choose ? (
            <li key={item.id}><label className="history-file history-pick">
              <input type="checkbox" checked={ticked.has(item.id)} disabled={starting} onChange={() => toggle(item.id)} />
              <span><b>{item.name}</b><small>{item.place}</small></span>
            </label></li>
          ) : <li key={item.id} className="history-file"><span title={item.name}>{item.name}</span><span>Goes back</span></li>} />}
      </div>
      <div className="history-dialog-foot">
        <button type="button" className="btn pri" data-first={!choose || undefined} disabled={starting || !!pages.cantUndo || (choose && !picked.length)}
          onClick={() => onConfirm(choose ? { ...request, itemIds: picked } : request)}>
          {starting ? "Starting…" : !choose ? "Undo" : picked.length ? `Put Back ${picked.length.toLocaleString()}` : "Put Back"}
        </button>
        <button type="button" className="btn" disabled={starting} onClick={onCancel}>Keep It</button>
      </div>
      <p className="history-dialog-note">Files are put back only where it’s still safe. Anything that changed since stays as it is.</p>
    </div>
  );
}
