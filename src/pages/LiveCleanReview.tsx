import { withLicence } from "../backend/licence";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronLeft, XCircle } from "lucide-react";
import { StateSwitch } from "../components/ui";
import { CleanRun } from "../components/clean/CleanRun";
import { CleanupDialog } from "../components/clean/CleanupDialog";
import { CategoryRow, SelectionBar, type ItemDetailTools } from "../components/clean/ReviewParts";
import { useHasCleanJob } from "../components/clean/cleanJob";
import { ScanProgress } from "../components/clean/Landing";
import { bytesOf, plural, size, type CleanCategoryId, type CleanGroup, type CleanItem } from "../components/clean/model";
import { takeRequestedCategory } from "../components/clean/nav";
import { useClean } from "../components/clean/useClean";
import { RecentJunkNotice } from "../components/junk/RecentNotice";
import { useRemoveShortcut } from "../lib/removeShortcut";
import { useApp } from "../state/AppContext";
import { cx } from "../lib/cx";
import type { PageDef } from "../types";
import "../styles/clean.css";

/** Clean → Review results: every category the scan found, what is selected, and one Clean up action. */
export function LiveCleanReview() {
  const { state, go, modal } = useApp();
  const view = useClean();
  const { data, selection, setSelection } = view;
  const [open, setOpen] = useState<ReadonlySet<CleanCategoryId>>(() => new Set());
  const [focusCategory] = useState(takeRequestedCategory);
  const [tab, setTab] = useState<CleanGroup | "all">("all");
  const [confirming, setConfirming] = useState<CleanItem[] | null>(null);
  const hasJob = useHasCleanJob();
  const focusTarget = useRef<HTMLElement | null>(null);

  const items = useMemo(() => data.categories.flatMap((category) => category.items), [data]);
  const chosen = items.filter((item) => selection.has(item.key));
  const selectedBytes = bytesOf(chosen);
  const back = () => go("overview");

  // A breakdown link on the landing opens its category, scrolled into view.
  useEffect(() => {
    if (!focusCategory || !data.categories.some((category) => category.id === focusCategory)) return;
    setOpen((current) => new Set([...current, focusCategory]));
    requestAnimationFrame(() => {
      focusTarget.current?.scrollIntoView({ block: "nearest", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      focusTarget.current?.querySelector<HTMLElement>(".review-cat-main, input[type=search]")?.focus({ preventScroll: true });
    });
  }, [focusCategory, data.categories.length > 0]);

  // Esc leaves the open category first, then returns to Clean. Open dialogs handle their own Esc.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || confirming || hasJob || modal) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("dialog")) return;
      if (open.size) { setOpen(new Set()); return; }
      back();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const select = (keys: string[], on: boolean) => {
    const next = new Set(selection);
    keys.forEach((key) => (on ? next.add(key) : next.delete(key)));
    setSelection(next);
  };
  // One category fills the column at a time; opening another replaces it.
  const toggle = (id: CleanCategoryId) => setOpen((current) => (current.has(id) ? new Set() : new Set([id])));


  const total = data.totalBytes;
  const ready = view.phase === "ready";
  const openId = [...open][0];
  const openCategory = openId ? data.categories.find((category) => category.id === openId) : undefined;
  // Inside a category only its own ticked items are cleaned; the list cleans everything ticked.
  const going = openCategory ? openCategory.items.filter((item) => selection.has(item.key)) : chosen;
  const openCleanup = () => { if (going.length) withLicence(bytesOf(going), () => setConfirming(going)); };
  // ⌘ + Delete / Ctrl + Delete only opens the confirmation for the current selection; it never removes anything itself.
  useRemoveShortcut(openCleanup, state.page === "review" && ready && !confirming && !hasJob);
  const shownCategories = data.categories.filter((category) => tab === "all" || category.group === tab);
  const sub = openCategory ? openCategory.description : ready && data.itemCount
    ? `${size(selectedBytes)} selected of ${size(total)} found`
    : "Review what FilePorter found";
  const heading = openCategory ? openCategory.name : view.phase === "scanning" ? "Scanning" : "Ready to clean";
  const itemTools: ItemDetailTools = { onReveal: view.reveal ? (item) => view.reveal?.(item) : null, managerLabel: view.managerLabel, thumbnail: view.thumbnail };
  const dev = view.sample && state.mode === "development";

  let body;
  if (view.phase === "scanning" && view.scan) {
    body = <div className="review-scan"><ScanProgress scan={view.scan} /></div>;
  } else if (view.phase === "loading") {
    body = <div className="review-cats" aria-busy="true" role="status" aria-label="Loading your results">
      {Array.from({ length: 5 }, (_, index) => <div key={index} className="review-cat review-skeleton">
        <span className="review-skel" style={{ width: 18, height: 18 }} /><span className="review-skel" style={{ width: 20, height: 20 }} />
        <span className="review-skel-text"><span className="review-skel" style={{ width: 140 + ((index * 37) % 120) }} /><span className="review-skel" style={{ width: 260 + ((index * 53) % 140) }} /></span>
        <span className="review-skel" style={{ width: 64 }} />
      </div>)}
    </div>;
  } else if (view.phase === "error" && view.error) {
    body = <div className="review-note err review-error" role="alert"><XCircle size={18} aria-hidden="true" />
      <span><b>{view.error.title}.</b> {view.error.message}</span>
      <button type="button" className="btn" onClick={view.error.retry}>{view.error.retryLabel}</button></div>;
  } else if (view.phase === "never") {
    body = <div className="review-empty"><b>Nothing scanned yet</b><span>Choose what to scan first. Nothing is removed until you say so.</span>
      <button type="button" className="btn pri" onClick={back}>Go to Clean</button></div>;
  } else if (!data.categories.length) {
    body = <div className="review-empty"><CheckCircle2 size={34} strokeWidth={1.5} aria-hidden="true" /><b>You’re all clear</b>
      <span>No copies, leftovers or large files were found{view.sample ? "" : " in the folders FilePorter can see"}.</span>
      {view.rescan && <button type="button" className="btn" onClick={view.rescan}>Scan Again</button>}</div>;
  } else {
    body = <div className="review-cats">
      {(openCategory ? [openCategory] : shownCategories).map((category) => <CategoryRow key={category.id} category={category} selection={selection} open={open.has(category.id)}
        onToggle={() => toggle(category.id)} onSelect={select} onDismiss={view.dismiss} tools={itemTools}
        focusRef={category.id === focusCategory ? (element) => { focusTarget.current = element; } : undefined} />)}
      {!openCategory && shownCategories.length === 0 && <p className="review-more-note">You’re all clear here.</p>}
    </div>;
  }

  const tabs: [CleanGroup | "all", string][] = [["all", "All"], ["duplicates", "Duplicates"], ["unnecessary", "Unnecessary"], ["large", "Large and old"]];
  const showTabs = ready && data.categories.length > 0 && !openCategory;
  return <div className={cx("review-page", openCategory && "in-cat", (confirming || hasJob) && "is-confirming")}>
    <header className="review-head">
      <button type="button" className="review-back" onClick={openCategory ? () => setOpen(new Set()) : back} aria-label={openCategory ? "Back to Ready to clean" : "Close and go back to Clean"} title="Back (Esc)">
        <ChevronLeft size={20} aria-hidden="true" /><span>{openCategory ? "Ready to clean" : "Back"}</span></button>
      <h1 className={heading.length > 24 ? "t44" : heading.length > 15 ? "t50" : undefined}>{heading}</h1>
      {view.phase !== "scanning" && <p aria-live="polite">{sub}{view.refreshing && <span className="review-updating">. Updating…</span>}</p>}
      {dev && !openCategory && <StateSwitch page="review" options={[["loading", "Loading"], ["empty", "Nothing found"], ["error", "Error"]]} />}
    </header>
    {showTabs && <div className="review-tabs" role="group" aria-label="Show">
      {tabs.map(([id, label]) => <button key={id} type="button" className={cx(tab === id && "on")} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>)}
    </div>}
    {!openCategory && <>
      {!view.sample && <RecentJunkNotice refreshKey={data} />}
      {view.runNote && <p className="review-note warn">{view.runNote}</p>}
      {ready && data.duplicatesUnchecked.length > 0 && <p className="review-note">{data.duplicatesUnchecked.join(", ")} {data.duplicatesUnchecked.length === 1 ? "hasn’t" : "haven’t"} been checked for identical copies yet.
        {view.rescan && <> <button type="button" className="clean-link" onClick={view.rescan}>Scan Again</button></>}</p>}
    </>}
    {body}
    {ready && data.categories.length > 0 && !confirming && !hasJob && <SelectionBar count={going.length} bytes={bytesOf(going)} onClear={openCategory ? null : () => setSelection(new Set())} onClean={openCleanup}
      note={openCategory ? `Cleans only ${openCategory.name.charAt(0).toLowerCase()}${openCategory.name.slice(1)}.` : undefined} />}
    {hasJob ? <CleanRun trashLabel={view.trashLabel} /> : confirming && <CleanupDialog items={confirming} trashLabel={view.trashLabel} backLabel={openCategory ? openCategory.name : "Ready to clean"}
      onClose={() => setConfirming(null)} onSample={view.removed} />}
    {ready && chosen.length === 0 && data.categories.length > 0 && <p className="sr" aria-live="polite">{plural(0, "item")} selected</p>}
  </div>;
}

export const reviewPage: PageDef = {
  title: "Ready to clean",
  sub: "Everything the scan found, grouped by why it can go.",
  ownHeading: true,
  spec: {
    purpose: "Review what Clean found and choose what to remove. Only evidence-backed items (identical copies, temporary and rebuildable files) start selected.",
    avail: [
      "Categories from the backend's suggestions: duplicates, temporary files, developer folders, installers, large and old files",
      "Select a whole category or single files; expand a category to see each file and why it is listed",
      "Details panel with preview, Show in Finder / File Explorer and Not now",
      "Clean up: Trash, a review folder or a zip, previewed by the backend before anything changes",
      "System junk, leftovers from removed apps and system-wide junk, measured by the backend and previewed before anything changes",
    ],
    flow: ["Review results", "Choose items", "Clean up", "Preview", "Confirm", "Undo in History"],
    cmds: ["junk_scan", "junk_orphans_scan", "junk_system_scan", "junk_preview", "junk_apply", "junk_undo", "junk_system_clean", "suggestions_list", "regenerable_folders_list", "cleanup_preview", "regenerable_folders_preview", "operation_apply", "suggestions_dismiss"],
    states: ["Loading", "Results", "Nothing found", "Error"],
  },
  Body: LiveCleanReview,
};
