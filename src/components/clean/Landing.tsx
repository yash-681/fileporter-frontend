// The Clean tab's screens before the review: first run, what to scan, scanning, preparing, what was found, and errors.
// One column, one main button, one fact below it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "lucide-react";
import { StateSwitch } from "../ui";
import { JunkTidy } from "../junk/JunkTidy";
import { isDesktop } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { stopJunk } from "../junk/JunkOptimize";
import { requestSettingsSection } from "../settings/nav";
import { useApp } from "../../state/AppContext";
import { useHasCleanJob } from "./cleanJob";
import type { ScanFolder } from "./liveStore";
import { ago, firstOfGroup, groupTotals, plural, size, type CleanGroup } from "./model";
import { requestCategory } from "./nav";
import { Check } from "./ReviewParts";
import { Ring } from "./Ring";
import { useClean, type ChooseView, type ScanView } from "./useClean";
import "../../styles/clean.css";

const GROUP_TITLES: Record<CleanGroup, string> = { large: "Large and old files", duplicates: "Duplicate files", unnecessary: "Unnecessary files" };
const GROUP_LABELS: [CleanGroup, string][] = [["large", "large files"], ["duplicates", "duplicates"], ["unnecessary", "unnecessary files"]];

const FOLDER_STATE: Record<ScanFolder["status"], string> = { waiting: "Waiting", scanning: "Checking", copies: "Finding copies", done: "Done", failed: "Couldn’t scan", stopped: "Stopped" };
const FOLDER_RING = { waiting: "waiting", scanning: "working", copies: "working", done: "done", failed: "failed", stopped: "neutral" } as const;

/** One row per folder of a run: how far it is, or how it ended. */
function FolderRows({ folders }: { folders: ScanFolder[] }) {
  return <ul className="clean-lines" aria-label="Folders">{folders.map((folder) => <li key={folder.id}>
    <Ring state={FOLDER_RING[folder.status]} share={folder.share} />
    <span className="review-cleanname"><b>{folder.name}</b>{folder.reason && <small>{folder.reason}</small>}</span>
    <span className="clean-line-state">{FOLDER_STATE[folder.status]}</span></li>)}</ul>;
}

export function ScanProgress({ scan }: { scan: ScanView }) {
  const pct = scan.percent === undefined ? null : Math.round(scan.percent * 100);
  return <>
    <p className="clean-sub" aria-live="polite">{scan.detail}</p>
    <div className="review-running"><div className="review-progress" role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
      <i className={pct === null ? "turning" : undefined} style={pct === null ? undefined : { width: `${pct}%` }} /></div>{pct !== null && <b>{pct}%</b>}</div>
    <div className="clean-scroll"><FolderRows folders={scan.folders} /></div>
    {scan.cancel && <div className="clean-actions"><button type="button" className="btn clean-xl" disabled={scan.stopping} onClick={scan.cancel}>{scan.stopping ? "Stopping…" : "Stop Scanning"}</button></div>}
    <p className="clean-break">Nothing is changed while scanning.</p>
  </>;
}

/** A bar for work whose length isn't known. */
const Turning = ({ label }: { label: string }) => <div className="review-running"><div className="review-progress" role="progressbar" aria-label={label}><i className="turning" /></div></div>;

/** The pieces of the total, ticked off as they are counted. A piece that takes long can be left out. */
function Counting({ parts, skip }: { parts: { name: string; done: boolean }[]; skip?: () => void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => { const timer = window.setTimeout(() => setSlow(true), 20_000); return () => window.clearTimeout(timer); }, []);
  return <>
    <ul className="clean-lines clean-counting" aria-label="What is being counted">{parts.map((part) => <li key={part.name}>
      <Ring state={part.done ? "done" : "working"} />
      <span className="review-cleanname"><b>{part.name}</b></span>
      <span className="clean-line-state">{part.done ? "Counted" : "Counting"}</span></li>)}</ul>
    {slow && skip && <p className="clean-break">App caches are taking long. <button type="button" className="clean-link" onClick={skip}>Go On Without Them</button></p>}
  </>;
}

function ChooseFolders({ choose, title, onBack, onStart }: { choose: ChooseView; title: ReactNode; onBack: () => void; onStart: () => void }) {
  return <>
    <button type="button" className="review-back" onClick={onBack}><ChevronLeft size={20} aria-hidden="true" /><span>Back</span></button>
    {title}
    <p className="clean-sub">Only folders you have allowed are listed</p>
    <ul className="clean-lines clean-scroll" aria-label="Folders to scan">{choose.rows.map((row) => <li key={row.id}>
      <Check checked={row.ticked} disabled={row.fixed} label={`Scan ${row.name}`} onChange={(on) => choose.toggle(row.id, on)} />
      <span className="review-cleanname"><b>{row.name}</b><small>{row.about}</small></span></li>)}</ul>
    <div className="clean-actions"><button type="button" className="btn pri clean-xl" disabled={!choose.count} onClick={onStart}>Scan</button></div>
    <p className="clean-break" aria-live="polite">{choose.count ? `${plural(choose.count, "folder")} selected.` : choose.rows.length ? "Tick at least one folder." : "Add a folder first."}</p>
    <p className="clean-break">Looking for another folder? <button type="button" className="clean-link" disabled={choose.adding} onClick={choose.add}>{choose.adding ? "Waiting for Your Choice…" : "Add a Folder…"}</button></p>
    {choose.note && <p className="clean-break" role="status">{choose.note}</p>}
  </>;
}

export function CleanLanding() {
  const { state, go } = useApp();
  const ping = state.backend?.ping;
  const view = useClean();
  const { data } = view;
  const [choosing, setChoosing] = useState(false);
  const hasJob = useHasCleanJob();
  // A clean-up goes on when its screen is left; coming back to Clean shows it again.
  useEffect(() => { if (hasJob) go("review"); }, [hasJob]);

  const startReview = () => {
    requestCategory(null);
    go("review");
  };
  const openCategory = (group: CleanGroup) => {
    requestCategory(firstOfGroup(data, group) ?? null);
    go("review");
  };
  const openAccess = () => { requestSettingsSection("folders"); go("settings"); };

  const preparing = view.phase !== "scanning" && view.preparing;
  const screen = view.phase === "scanning" ? "scanning" : preparing ? "preparing" : choosing && (view.phase === "ready" || view.phase === "never" || view.phase === "error") ? "choose" : view.phase;
  const found = screen === "ready" && data.itemCount > 0;
  const totals = groupTotals(data);
  const dev = view.sample && state.mode === "development";

  // The pressed button is gone on the next screen: put the focus on its title, so the keyboard and readers follow.
  const title = useRef<HTMLHeadingElement>(null);
  const shown = useRef(screen);
  useEffect(() => {
    if (shown.current !== screen && (document.activeElement === document.body || !document.activeElement)) title.current?.focus({ preventScroll: true });
    shown.current = screen;
  }, [screen]);
  const h1 = (text: string) => <h1 ref={title} tabIndex={-1} className={text.length > 24 ? "clean-found t44" : text.length > 18 ? "clean-found t50" : "clean-found"}>{text}</h1>;

  useEffect(() => {
    if (screen !== "choose") return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]")) setChoosing(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [screen]);

  const chooseLink = <button type="button" className="clean-link" onClick={() => setChoosing(true)}>Choose Folders…</button>;
  let text;
  if (screen === "loading" || screen === "preparing") {
    text = <>{h1(view.waiting.title)}<p className="clean-sub clean-narrow" role="status">{view.waiting.detail}</p>
      {view.waiting.parts ? <Counting parts={view.waiting.parts} skip={view.waiting.skip} /> : <Turning label="Loading" />}</>;
  } else if (screen === "scanning" && view.scan) {
    text = <>{h1("Scanning")}<ScanProgress scan={view.scan} /></>;
  } else if (screen === "choose") {
    text = <ChooseFolders choose={view.choose} title={h1("What to scan")} onBack={() => setChoosing(false)} onStart={() => { setChoosing(false); view.choose.start(); }} />;
  } else if (screen === "error" && view.error) {
    text = <>
      {h1(view.error.title)}
      <p className="clean-sub clean-narrow" role="alert">{view.error.message}</p>
      {view.failedFolders.length > 1 && <div className="clean-scroll"><FolderRows folders={view.failedFolders} /></div>}
      <div className="clean-actions"><button type="button" className="btn pri clean-xl" onClick={view.error.retry}>{view.error.retryLabel}</button>
        {view.error.access && <button type="button" className="btn clean-xl" onClick={openAccess}>Check Access</button>}</div>
      {view.error.access && <p className="clean-break">Or scan something else. {chooseLink}</p>}
    </>;
  } else if (screen === "never") {
    text = <>
      {h1("Find space you can free up")}
      <p className="clean-sub clean-narrow">FilePorter looks for duplicates, junk and large files. Nothing is removed until you say so</p>
      <div className="clean-actions">{view.scanAll
        ? <button type="button" className="btn pri clean-xl" onClick={view.scanAll}>Start Your First Scan</button>
        : <button type="button" className="btn pri clean-xl" onClick={() => setChoosing(true)}>Choose What to Scan</button>}</div>
      {view.scanAll && <p className="clean-break">It looks through your {ping?.os === "macos" ? "Mac" : "computer"} only when you start it. Only want part of it? {chooseLink}</p>}
      {view.footer.disk && <p className="clean-break">{view.footer.disk}</p>}
    </>;
  } else if (!found) {
    text = <>
      {h1("All clear")}
      <p className="clean-sub">Nothing to clean up right now</p>
      {view.rescan && <div className="clean-actions"><button type="button" className="btn clean-xl" onClick={view.rescan} aria-label="Scan again">Scan Again</button></div>}
    </>;
  } else {
    const categories = data.categories.length;
    const links = GROUP_LABELS.filter(([group]) => totals[group] > 0);
    const countOf = (group: CleanGroup) => data.categories.filter((category) => category.group === group).reduce((sum, category) => sum + category.items.length, 0);
    text = <>
      <h1 ref={title} tabIndex={-1} className="clean-found fp-total" aria-label={`${size(data.totalBytes)} found`}>{size(data.totalBytes)}</h1>
      <p className="clean-sub">found, {plural(data.itemCount, "item")} in {plural(categories, "category", "categories")}</p>
      <ul className="fp-groups">{links.map(([group, label]) => <li key={group}>
        <button type="button" className="fp-grouprow" data-group={group} onClick={() => openCategory(group)} aria-label={`Review ${size(totals[group])} of ${label}`}>
          <i className="fp-sq" /><span className="fp-grouptext"><b>{GROUP_TITLES[group]}</b><small>{plural(countOf(group), "item")}</small></span><span className="fp-val">{size(totals[group])}</span><span className="fp-arrow" aria-hidden="true">›</span>
        </button></li>)}</ul>
      <div className="clean-actions"><button type="button" className="btn pri clean-xl" onClick={startReview} aria-label="Review results">Review Results</button>
        {view.rescan && <button type="button" className="btn clean-xl" onClick={view.rescan} aria-label="Scan again">Scan Again</button>}</div>
    </>;
  }

  const home = screen === "ready";
  const facts = [home && view.footer.scannedAt ? `Last scanned ${ago(view.footer.scannedAt)}.` : null, home && view.footer.junk ? `${view.footer.junk}.` : null].filter(Boolean).join(" ");
  const updating = home && view.refreshing;
  return <div className="clean-page">
    <div className={`clean-landing is-${screen}`}>
      {text}
      {(facts || updating || dev) && <footer className="clean-foot">
        {facts && <span>{facts}</span>}
        {updating && <span>Updating…</span>}
        {updating && hasCommand(ping, "junk_cancel") && <button type="button" className="clean-link" onClick={() => { void stopJunk(); }}>Cancel</button>}
        {home && !updating && isDesktop() && chooseLink}
        {dev && <StateSwitch page="overview" options={[["never", "Never scanned"], ["scanning", "Scanning"], ["empty", "Nothing found"], ["error", "Error"], ["loading", "Loading"]]} />}
      </footer>}
      {home && view.runNote && <p className="clean-note" role="status">{view.runNote}{view.runAccess && <> <button type="button" className="clean-link" onClick={openAccess}>Allow Access…</button></>}</p>}
      {isDesktop() && home && <JunkTidy />}
    </div>
  </div>;
}
