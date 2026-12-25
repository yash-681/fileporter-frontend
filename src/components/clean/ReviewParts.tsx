// Pieces of the "Ready to clean" review: tri-state checkbox, category rows, file rows with their details, and
// the selection bar.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import { FilePreview } from "../FileVisuals";
import { cx } from "../../lib/cx";
import { fileType } from "../../lib/categoryFiles";
import { LIBRARY, WEAK } from "./junkData";
import { ago, bytesOf, plural, size, type CleanCategory, type CleanItem } from "./model";

/** A real checkbox with a mixed state, drawn to match the design. */
export function Check({ checked, mixed = false, label, disabled, onChange }: { checked: boolean; mixed?: boolean; label: string; disabled?: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed && !checked; }, [mixed, checked]);
  return <label className="review-check">
    <input ref={ref} type="checkbox" checked={checked} disabled={disabled} aria-label={label}
      onChange={(event) => onChange(event.target.checked)} />
  </label>;
}

const PAGE = 20;

/** What the inline details of a file need: the Finder/Explorer action, its name and the thumbnail loader. */
export interface ItemDetailTools { onReveal: ((item: CleanItem) => void) | null; managerLabel: string; thumbnail: ((id: string) => Promise<string | null>) | null }

export function CategoryRow({ category, selection, open, onToggle, onSelect, onDismiss, tools, focusRef }: {
  category: CleanCategory;
  selection: ReadonlySet<string>;
  open: boolean;
  onToggle: () => void;
  onSelect: (keys: string[], on: boolean) => void;
  onDismiss: ((item: CleanItem) => void) | null;
  tools?: ItemDetailTools;
  focusRef?: (element: HTMLElement | null) => void;
}) {
  const [shown, setShown] = useState(PAGE);
  const [query, setQuery] = useState("");
  const chosen = category.items.filter((item) => selection.has(item.key));
  const all = category.items.length > 0 && chosen.length === category.items.length;
  const total = bytesOf(category.items) + category.more.bytes;
  const listId = `review-items-${category.id}`;
  const needle = query.trim().toLowerCase();
  const hits = needle ? category.items.filter((item) => `${item.name} ${item.folder}`.toLowerCase().includes(needle)) : category.items;
  const partial = chosen.length > 0 && chosen.length < category.items.length;
  return <section className={cx("review-cat", open && "open")} aria-labelledby={`review-cat-${category.id}`} ref={focusRef}>
    {open && <label className="review-search"><Search size={17} aria-hidden="true" />
        <input type="search" value={query} placeholder={`Search ${plural(category.items.length, "item")}`} aria-label={`Search ${category.name}`}
          onChange={(event) => { setQuery(event.target.value); setShown(PAGE); }} /></label>}
    <div className="review-cat-row">
      <Check checked={all} mixed={chosen.length > 0} label={`Select all in ${category.name}`} disabled={!category.items.length}
        onChange={(on) => onSelect(category.items.map((item) => item.key), on)} />
      {open ? <>
        <b id={`review-cat-${category.id}`} className="sr">{category.name}</b>
        <span className="review-cat-selected">{chosen.length ? `${chosen.length.toLocaleString()} of ${category.items.length.toLocaleString()} selected` : "Select all"}</span>
        <span className="review-cat-size">{size(chosen.length ? bytesOf(chosen) : total)}</span>
      </> : <button type="button" className="review-cat-main" aria-expanded={open} aria-controls={listId} onClick={onToggle}>
        <span className="review-cat-text">
          <span className="review-cat-title"><b id={`review-cat-${category.id}`}>{category.name}</b></span>
          <span className="review-cat-desc">{chosen.length > 0 ? `${chosen.length.toLocaleString()} of ${category.items.length.toLocaleString()} selected` : category.description}</span>
        </span>
        <span className="review-cat-fig">
          <span className="review-cat-size">{size(total)}</span>
          <span className="review-cat-count">{partial ? `${size(bytesOf(chosen))} ticked` : plural(category.items.length + category.more.count, "item")}</span>
        </span>
        <span className="fp-arrow" aria-hidden="true">›</span>
        <span className="sr">Show files</span>
      </button>}
    </div>
    {open && <>
      <div className="review-items" id={listId} role="list" aria-label={`${category.name} items`}>
        {hits.slice(0, shown).map((item) => <ItemRow key={item.key} item={item} selected={selection.has(item.key)} tools={tools}
          onSelect={(on) => onSelect([item.key], on)} onDismiss={onDismiss && item.suggestionId ? () => onDismiss(item) : null} />)}
        {needle && hits.length === 0 && <p className="review-more-note">No matches.</p>}
        {shown < hits.length && <button type="button" className="btn sm review-more" onClick={() => setShown((value) => value + PAGE)}>
          Show {Math.min(PAGE, hits.length - shown)} More of {(hits.length - shown).toLocaleString()}</button>}
        {category.more.count > 0 && <p className="review-more-note">{plural(category.more.count, "more item")} ({size(category.more.bytes)}) {category.more.count === 1 ? "isn’t" : "aren’t"} listed here. Clean these first, then scan again to see the rest.</p>}
        <p className="review-hint"><span className="review-dot proof" aria-hidden="true" /> A filled dot means FilePorter found proof, such as an identical copy. A hollow dot is only a hint, so you decide. Nothing changes until you confirm.</p>
      </div>
    </>}
  </section>;
}

function ItemRow({ item, selected, onSelect, onDismiss, tools }: { item: CleanItem; selected: boolean; onSelect: (on: boolean) => void; onDismiss: (() => void) | null; tools?: ItemDetailTools }) {
  const [open, setOpen] = useState(false);
  const fileId = item.target.type === "file" ? item.target.fileId : undefined;
  const previewable = !!tools?.thumbnail && !!fileId && ["image", "video", "document"].includes(item.fileKind);
  const kind = item.target.type === "folder" ? `Folder, ${plural(item.fileCount ?? 0, "file")}` : item.target.type === "junk" ? "Location" : fileType(item.name);
  const when = item.measuredAt ? `Measured ${ago(item.measuredAt)}` : item.modifiedAt ? ago(item.modifiedAt) : "";
  return <div className={cx("review-item", selected && "selected", open && "open", `kind-${item.fileKind}`)} role="listitem">
    <div className="review-item-row">
      <Check checked={selected} label={`Select ${item.name}`} onChange={onSelect} />
      <button type="button" className="review-item-main" aria-expanded={open} onClick={() => setOpen((value) => !value)} aria-label={`${item.name}, ${item.folder}. ${open ? "Hide" : "Show"} details`}>
        <b>{item.name}</b>
        <span><span className={cx("review-dot", item.proof ? "proof" : "hint")} aria-hidden="true" />
          <span className="sr">{item.proof ? "Proof: " : "Hint: "}</span>{item.reason}, {item.folder}</span>
      </button>
      <span className="review-item-fig"><span className="review-size">{size(item.sizeBytes)}</span><span className="review-when">{when}</span></span>
      <span className="review-chev" aria-hidden="true">{open ? <ChevronUp size={17} /> : <ChevronDown size={17} />}</span>
    </div>
    {open && <div className="review-detail">
      {previewable && <FilePreview key={item.key} large load={tools!.thumbnail!}
        file={{ id: fileId!, name: item.name, kind: item.fileKind, size: item.sizeBytes, path: item.path, thumbnailId: fileId }} />}
      <dl>
        <dt>Kind</dt><dd>{kind}</dd>
        <dt>Location</dt><dd>{item.folder}</dd>
        {item.measuredAt && <><dt>Measured</dt><dd>{ago(item.measuredAt)}{item.cached ? ", from the last scan" : ""}</dd></>}
        {item.modifiedAt && <><dt>{item.target.type === "junk" ? "Last used" : "Last changed"}</dt><dd>{ago(item.modifiedAt)}</dd></>}
        <dt>{item.proof ? "Why it can go" : "Why it’s listed"}</dt><dd>{item.reason}</dd>
        {item.handling && <><dt>What happens</dt><dd>{item.handling}</dd></>}
        {item.caution && <><dt>Note</dt><dd className="review-notes">{item.caution.split("\n").map((line) => {
          const tag = LIBRARY.test(line) ? ["Library cache", "cache"] : WEAK.test(line) ? ["Weaker evidence", "weak"] : /^Not installed|^No installed|Spotlight also/i.test(line) ? ["Evidence", "ev"] : null;
          return <span key={line} className={cx("review-note-line", tag?.[1])}>{tag && <em className="review-tag">{tag[0]}</em>} {line}</span>;
        })}</dd></>}
      </dl>
      {!item.proof && <p className="review-detail-note">FilePorter can’t tell whether you still need this, so you decide.</p>}
      {(tools?.onReveal && item.target.type === "file" || onDismiss) && <div className="review-detail-actions">
        {tools?.onReveal && item.target.type === "file" && <button type="button" className="btn sm" onClick={() => tools.onReveal?.(item)}>Show in {tools.managerLabel}</button>}
        {onDismiss && <button type="button" className="btn sm" onClick={onDismiss} aria-label={`Not now: ${item.name}`}>Not Now</button>}
      </div>}
    </div>}
  </div>;
}

/** Renders into the window's main area, so the bar and panel stay put while the review scrolls. */
function InMain({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [main, setMain] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setMain(anchor.current?.closest("main") ?? null); }, []);
  return <><span ref={anchor} hidden />{main && createPortal(<div className="review-page review-portal">{children}</div>, main)}</>;
}

export function SelectionBar({ count, bytes, onClear, onClean, busy, note }: { count: number; bytes: number; onClear: (() => void) | null; onClean: () => void; busy?: boolean; note?: string }) {
  return <InMain>
    <div className="review-bar" role="region" aria-label="Selected items">
      <div className="review-bar-btns">
        <button type="button" className="btn pri review-bar-go" onClick={onClean} disabled={busy || count === 0} aria-label={`Clean up${count ? ` · ${size(bytes)}` : ""}`}>Clean Up{count ? ` ${size(bytes)}` : ""}…</button>
        {count > 0 && onClear && <button type="button" className="btn review-bar-clear" onClick={onClear} aria-label="Clear selection">Clear Selection</button>}
      </div>
      <p className="review-bar-info">{count > 0 ? note ?? `${plural(count, "item")} selected.` : "Tick something to clean."}</p>
    </div>
  </InMain>;
}
