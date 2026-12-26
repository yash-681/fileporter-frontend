// Clean up confirmation: exactly what goes (the backend's preview), where it goes (Trash, a review folder or a zip),
// the warnings, and a second question. cleanJob.ts runs it; CleanRun.tsx shows the progress and the result.
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronLeft, Folder, Info, XCircle } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { CleanupAction } from "@bindings/CleanupAction";
import type { JunkHandling } from "@bindings/JunkHandling";
import { isDesktop, toAppError } from "../../backend/call";
import { hasCommand } from "../../backend/features";
import { FILE_ICONS } from "../FileVisuals";
import { cx } from "../../lib/cx";
import { SYSTEM_ASKS } from "../../lib/osWords";
import { inferFileKind } from "../../lib/categoryFiles";
import { useApp } from "../../state/AppContext";
import { useActions } from "../../state/useActions";
import { requestSettingsSection } from "../settings/nav";
import { runClean } from "./cleanJob";
import { ColumnDialog, ColumnTitle } from "./ColumnDialog";
import { categoriesOf, prepareFiles, type FilePlan } from "./filePlans";
import { prepareJunk, type JunkPrep } from "./junkClean";
import { bytesOf, CATEGORY_BY_ID, plural, size, type CleanCategoryId, type CleanItem } from "./model";

export function CleanupDialog({ items, trashLabel, backLabel, onClose, onSample }: {
  items: CleanItem[];
  trashLabel: string;
  /** Where Back goes: the review, or the category it was opened from. */
  backLabel: string;
  onClose: () => void;
  /** Browser prototype only: the sample clean-up finished. */
  onSample: (keys: ReadonlySet<string>) => void;
}) {
  const { state, go } = useApp();
  const actions = useActions();
  const desktop = isDesktop();
  const ping = state.backend?.ping;
  const trashUndo = !state.backend || state.backend.capabilities.trashUndo;
  const [method, setMethod] = useState<CleanupAction>("trash");
  const [archiveName, setArchiveName] = useState("");
  const [plans, setPlans] = useState<FilePlan[] | null>(null);
  const [junkPrep, setJunkPrep] = useState<JunkPrep | null>(null);
  const [junkError, setJunkError] = useState<AppError | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [sure, setSure] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const go1 = useRef<HTMLButtonElement>(null);
  // Files and folders of a scan use the scan-based pipeline; junk (caches, leftovers, system locations) has its own.
  const fileItems = items.filter((item) => item.target.type !== "junk");
  const junkItems = items.filter((item) => item.target.type === "junk");
  const system = junkItems.filter((item) => item.target.type === "junk" && item.target.kind === "system");
  const onlySystem = system.length === items.length;
  const junkHandling: JunkHandling = method === "moveToFolder" ? "reviewFolder" : "trash";

  // Desktop: ask the backend for the exact plan whenever the method changes (zip names after a short pause).
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setPlans(null);
    setError(null);
    setConfirmReplace(false);
    setPreparing(true);
    const timer = window.setTimeout(() => {
      prepareFiles(fileItems, method, archiveName, ping)
        .then((next) => { if (active) { setPlans(next); setNow(Date.now()); } })
        .catch((e: unknown) => { if (active) setError(toAppError(e)); })
        .finally(() => { if (active) setPreparing(false); });
    }, method === "archive" ? 400 : 0);
    return () => { active = false; window.clearTimeout(timer); };
    // items are fixed while the dialog is open.
  }, [desktop, method, archiveName, attempt]);
  // Junk is previewed again whenever the method changes: Trash or the review folder (a zip can't hold junk, so it goes to Trash).
  useEffect(() => {
    if (!desktop || !junkItems.length) return;
    let active = true;
    setJunkPrep(null);
    setJunkError(null);
    prepareJunk(junkItems, junkHandling).then((next) => { if (active) { setJunkPrep(next); setNow(Date.now()); } }, (e: unknown) => { if (active) setJunkError(toAppError(e)); });
    return () => { active = false; };
  }, [desktop, attempt, junkHandling]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  const files = plans ?? [];
  const junkPlans = junkPrep?.plans.map((part) => part.plan) ?? [];
  const folders = fileItems.filter((item) => item.target.type === "folder").length;
  const unproven = items.filter((item) => !item.proof);
  const ready = (!fileItems.length || (!!plans && !preparing)) && (!junkItems.length || !!junkPrep);
  const exact = desktop && ready;

  // What goes, per category: the backend's own numbers once the preview is there, the chosen items until then.
  const going = new Map<CleanCategoryId, { count: number; bytes: number }>();
  const add = (id: CleanCategoryId, count: number, bytes: number) => { const was = going.get(id); going.set(id, { count: (was?.count ?? 0) + count, bytes: (was?.bytes ?? 0) + bytes }); };
  if (exact) {
    files.forEach((part) => { const ids = categoriesOf(part); part.plan.actions.forEach((action, n) => add(ids[n], 1, action.sizeBytes)); });
    junkPrep?.plans.forEach(({ category, plan }) => add(category, plan.itemCount, plan.totalBytes));
    if (system.length) add("system", system.length, bytesOf(system));
  } else items.forEach((item) => add(item.category, 1, item.sizeBytes));
  const summary = [...going].filter(([, sum]) => sum.count > 0).map(([id, sum]) => {
    const places = items.filter((item) => item.category === id && item.target.type === "junk").length;
    return { id, ...sum, name: CATEGORY_BY_ID[id].name, group: CATEGORY_BY_ID[id].group,
      about: id === "system" ? `${plural(places, "location")}, deleted for good` : exact && places ? `${plural(sum.count, "item")} in ${plural(places, id === "leftovers" ? "app" : "location")}` : plural(sum.count, "item") };
  });
  const count = summary.reduce((sum, row) => sum + row.count, 0);
  const bytes = summary.reduce((sum, row) => sum + row.bytes, 0);
  const movable = count - system.length;

  const filePlanned = files.reduce((sum, { plan }) => sum + plan.actionCount, 0);
  const conflicts = files.reduce((sum, { plan }) => sum + plan.conflictCount, 0);
  const needsReplace = files.some(({ plan }) => plan.needsReplaceConfirmation);
  const online = files.reduce((sum, { plan }) => sum + (plan.skippedOnlineOnly ?? 0), 0);
  const guarded = files.reduce((sum, { plan }) => sum + (plan.skippedUserProtected ?? 0), 0);
  const changed = plans ? Math.max(0, fileItems.length - filePlanned - online - guarded) : 0;
  const expired = [...files.map(({ plan }) => plan), ...junkPlans].some((plan) => !(Date.parse(plan.expiresAt) > now));
  const tools = [...new Set(junkPlans.flatMap((plan) => plan.groups.flatMap((group) => group.mode === "tool" ? [group.tool ?? group.label] : [])))];
  const listed = exact
    ? [...files.flatMap(({ plan }) => plan.actions.map((action) => ({ key: `${plan.planId}:${action.actionId}`, name: action.name, sizeBytes: action.sizeBytes, folder: action.action === "trashFolder" }))),
      ...junkPlans.flatMap((plan) => plan.groups.filter((group) => group.itemCount > 0).map((group) => ({ key: `${plan.planId}:${group.id}`, name: `${group.label}, ${plural(group.itemCount, "item")}`, sizeBytes: group.bytes, folder: true }))),
      ...system.map((item) => ({ key: item.key, name: item.name, sizeBytes: item.sizeBytes, folder: true }))]
    : items.map((item) => ({ key: item.key, name: item.name, sizeBytes: item.sizeBytes, folder: item.target.type === "folder" }));
  const blocked = desktop && (!ready || !count || expired || (needsReplace && !confirmReplace) || !!error || (!!junkError && !junkPrep));

  useEffect(() => { setSure(false); }, [method, archiveName, attempt, ready]);
  // Return presses the main button as soon as it can be pressed.
  useEffect(() => { if (!blocked) go1.current?.focus({ preventScroll: true }); }, [blocked, sure]);

  const retry = () => setAttempt((value) => value + 1);
  const start = () => {
    if (desktop) { void runClean({ items, files, junk: junkPrep, method, confirmReplace, mac: trashUndo, canStopJunk: hasCommand(ping, "junk_cancel") }); onClose(); return; }
    const keys = new Set(items.map((item) => item.key));
    onClose();
    actions.applyOp({
      kind: "Clean up", title: method === "trash" ? `Moved ${plural(items.length, "item")} to ${trashLabel}` : method === "moveToFolder" ? `Moved ${plural(items.length, "item")} to a review folder` : `Zipped ${plural(items.length, "item")}`,
      n: items.length,
      after: (_draft, status) => { if (status !== "cancelled") queueMicrotask(() => onSample(keys)); },
    });
  };

  const options: [CleanupAction, string, string][] = [
    ["trash", `Move to the ${trashLabel}`, trashUndo ? "Easy to undo" : "You can put things back from there"],
    ["moveToFolder", "Move to a review folder", "Look through it later"],
    ["archive", "Zip into an archive", "Keeps a smaller copy"],
  ];
  const heading = sure ? "Are you sure?" : onlySystem ? `Delete ${plural(count, "location")}?` : `Clean up ${plural(count, "item")}?`;
  const total = size(bytes);
  const goneToo = system.length && !onlySystem ? "System-wide junk is deleted for good" : "";
  const lead = sure
    ? onlySystem ? `${total} of system-wide junk will be deleted for good. ${SYSTEM_ASKS.first}`
      : `${plural(movable, "item")}, ${size(bytes - bytesOf(system))}, will ${method === "trash" ? `move to ${trashLabel}. ${trashUndo ? "You can undo this from History" : `You can put them back from ${trashLabel}`}`
        : method === "moveToFolder" ? "move to a review folder. No space is freed until you delete that folder" : `be cleaned up. Files are zipped first, then the originals move to ${trashLabel}`}`
    : onlySystem ? `${total} will be freed. This can’t be undone`
    : method === "moveToFolder" ? `${total} will be set aside. ${goneToo || "Nothing is deleted"}`
    : method === "archive" ? `${total} will be cleaned up. ${goneToo || "The zip stays on your computer"}`
    : `${total} will be freed. Nothing is deleted for good${system.length ? ", except system-wide junk" : " yet"}`;
  const label = onlySystem ? "Delete for Good" : system.length ? `Clean Up ${plural(count, "Item")}` : method === "trash" ? `Move ${plural(count, "Item")} to ${trashLabel}` : method === "moveToFolder" ? `Move ${plural(count, "Item")} to Review Folder` : `Zip ${plural(count, "Item")}`;

  return <ColumnDialog className={sure ? "is-sure" : undefined} onEscape={sure ? () => setSure(false) : onClose}>
    <button type="button" className="review-back" onClick={sure ? () => setSure(false) : onClose}><ChevronLeft size={20} aria-hidden="true" /><span>{sure ? "Back" : backLabel}</span></button>
    <ColumnTitle key={sure ? "sure" : "ask"} length={heading.length}>{heading}</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead">{lead}</p>
    <div className="review-scroll" key={sure ? "sure-body" : "ask-body"}>
      {!sure && <>
        <h3 className="review-sec">What will be cleaned up</h3>
        <ul className="review-cleanlist" aria-busy={desktop && !ready}>{summary.map((row) => <li key={row.id}><i className="fp-sq" data-group={row.group} />
          <span className="review-cleanname"><b>{row.name}</b><small>{row.about}</small></span><span className="fp-val">{size(row.bytes)}</span></li>)}</ul>
        <details className="review-every">
          <summary>Show Every Item</summary>
          <div className="review-minilist" aria-label="Every item" role="list" aria-busy={preparing}>
            {listed.slice(0, 200).map((entry) => {
              const Icon = entry.folder ? Folder : FILE_ICONS[inferFileKind(entry.name)];
              return <div key={entry.key} className="review-mini" role="listitem"><span className="review-ficon" aria-hidden="true"><Icon size={13} /></span><b>{entry.name}</b><span className="review-size">{size(entry.sizeBytes)}</span></div>;
            })}
            {listed.length > 200 && <div className="review-mini-more">and {plural(listed.length - 200, "more item")}</div>}
          </div>
        </details>
        {desktop && !ready && !error && !junkError && <p className="review-dialog-status" role="status"><span className="spin" aria-hidden="true" /> Checking what can be cleaned. Looking for files in use, protected files and anything that changed since the scan. The button turns on when it is done.</p>}
        {!onlySystem && <>
          <h3 className="review-sec">Where it goes</h3>
          <fieldset className="review-methods">
            <legend className="sr">Where it goes</legend>
            {options.map(([value, title, hint]) => { const off = value === "archive" && !fileItems.length; return <label key={value} className={cx("review-method", method === value && "on", off && "off")}>
              <input type="radio" name="review-method" value={value} checked={method === value} disabled={off} onChange={() => setMethod(value)} />
              <span><b>{title}</b><span>{off ? "Only for files, not for caches" : hint}</span></span>
            </label>; })}
          </fieldset>
          {fileItems.length > 0 && method === "archive" && <label className="review-field"><span>Archive name</span>
            <input type="text" value={archiveName} maxLength={120} placeholder={`FilePorter Archive ${new Date().toISOString().slice(0, 10)}`}
              onChange={(event) => setArchiveName(event.target.value.replace(/[\\/]/g, ""))} /></label>}
        </>}
      </>}
      <div className="review-before">
        {error && <div className="review-note err" role="alert"><span>{error.message}</span>
          {error.retryable !== false && <button type="button" className="clean-link" onClick={retry}>Try Again</button>}</div>}
        {expired && <div className="review-note warn"><span>This preview has expired.</span><button type="button" className="clean-link" onClick={() => { setSure(false); retry(); }}>Preview Again</button></div>}
        {!sure && <>
          {exact && !count && !error && <div className="review-note"><span>Nothing to clean up: these items changed since the scan. Scan again to refresh.</span></div>}
          {unproven.length > 0 && !onlySystem && <div className="review-note warn"><span>
            <b>{plural(unproven.length, "item")} {unproven.length === 1 ? "is" : "are"} only a hint.</b> FilePorter has no proof {unproven.length === 1 ? "it is" : "they are"} unused: {unproven.slice(0, 2).map((item) => item.name).join(", ")}{unproven.length > 2 ? " and more" : ""}.</span></div>}
          {junkItems.length > 0 && <JunkNotes items={junkItems} prep={junkPrep} error={junkError} trashLabel={trashLabel} onRecheck={retry} onProtected={() => { requestSettingsSection("folders"); onClose(); go("settings"); }} />}
          {method === "archive" && (folders > 0 || movable > filePlanned) && <div className="review-note"><span>Only files can be zipped. Developer folders and junk move to {trashLabel}.</span></div>}
          {method === "moveToFolder" && folders > 0 && <div className="review-note"><span>Developer folders always move to {trashLabel}. Only files are set aside.</span></div>}
          {changed > 0 && <div className="review-note"><span>{plural(changed, "item")} changed or moved since the scan and will be left as {changed === 1 ? "it is" : "they are"}.</span></div>}
          {guarded > 0 && <div className="review-note"><span>{plural(guarded, "item")} left out because you protected {guarded === 1 ? "it" : "them"}.</span></div>}
          {online > 0 && <div className="review-note"><span>{plural(online, "online-only file")} left out, so {online === 1 ? "it isn’t" : "they aren’t"} downloaded.</span></div>}
          {conflicts > 0 && <div className="review-note warn"><span>{plural(conflicts, "item")} {conflicts === 1 ? "has" : "have"} the same name as something already there.</span></div>}
          {needsReplace && <label className="review-confirm"><input type="checkbox" checked={confirmReplace} onChange={(event) => setConfirmReplace(event.target.checked)} /> Replace the existing items with the same name</label>}
        </>}
        {sure && tools.length > 0 && <div className="review-note warn"><span>{tools.join(", ")} will run to clean up. That can’t be undone.</span></div>}
        {sure && system.length > 0 && !onlySystem && <div className="review-note warn"><span>System-wide junk is deleted for good and {SYSTEM_ASKS.also}.</span></div>}
      </div>
    </div>
    <div className="review-dialog-foot">
      <button ref={go1} type="button" className={cx("btn", sure && system.length ? "dan" : "pri", "review-confirm-btn")} disabled={blocked} aria-busy={desktop && !ready}
        // A held Return key must not answer the second question too.
        onKeyDown={(event) => { if (event.repeat) event.preventDefault(); }}
        onClick={() => { if (sure || !desktop) start(); else setSure(true); }}>{desktop && !ready && !error && !junkError ? "Checking…" : sure ? (onlySystem ? "Yes, Delete" : "Yes, Clean Up") : label}</button>
      {sure ? <button type="button" className="btn" onClick={() => setSure(false)}>Go Back</button> : <button type="button" className="btn" onClick={onClose}>Cancel</button>}
    </div>
  </ColumnDialog>;
}

/** A readable name for an owning app: a bundle id like com.spotify.client becomes "spotify client (com.spotify.client)". */
function appLabel(id: string): string {
  const parts = id.split(".");
  if (parts.length < 3 || /\s|\\|\//.test(id)) return id;
  const nice = parts.slice(2).join(" ").replace(/[-_]/g, " ");
  return `${nice.charAt(0).toUpperCase()}${nice.slice(1)} (${id})`;
}

/** What the backend will do with junk, in plain words: undo, Trash, tools, open apps and the password prompt. */
function JunkNotes({ items, prep, error, trashLabel, onRecheck, onProtected }: { items: CleanItem[]; prep: JunkPrep | null; error: AppError | null; trashLabel: string; onRecheck: () => void; onProtected: () => void }) {
  const [showBusy, setShowBusy] = useState(false);
  const groups = prep?.plans.flatMap((part) => part.plan.groups) ?? [];
  const days = prep?.plans[0]?.plan.quarantineDays ?? 7;
  const busy = groups.reduce((sum, group) => sum + group.ownerBusyCount, 0);
  const left = groups.reduce((sum, group) => sum + group.skippedCount, 0);
  const modes = new Set(groups.map((group) => group.mode));
  const quarSafe = groups.some((group) => group.mode === "quarantine" && group.risk === "safe");
  const quarReview = groups.some((group) => group.mode === "quarantine" && group.risk !== "safe");
  const tools = [...new Set(groups.flatMap((group) => group.tool ? [group.tool] : []))];
  const system = items.filter((item) => item.target.type === "junk" && item.target.kind === "system");
  return <>
    {error && !prep && <div className="review-note err" role="alert"><XCircle size={15} aria-hidden="true" /><span>{error.message}</span>
      {error.retryable !== false && <button type="button" className="clean-link" onClick={onRecheck}>Try Again</button>}</div>}
    {quarSafe && <div className="review-note"><span>Rebuildable caches are kept for {plural(days, "day")}. You can undo, then they are removed for good.</span></div>}
    {quarReview && <div className="review-note"><span>Some items may hold your own files. They are kept for {plural(days, "day")}. You can undo, then they are removed for good.</span></div>}
    {modes.has("trash") && <div className="review-note"><span>Items go to {trashLabel}. Empty it to get the space back.</span></div>}
    {modes.has("reviewFolder") && <div className="review-note"><span>Items go to the FilePorter Review folder on your Desktop. Delete them there when you are sure.</span></div>}
    {tools.length > 0 && <div className="review-note warn"><AlertTriangle size={15} aria-hidden="true" /><span>{tools.join(", ")} will run to clean up. That can’t be undone.</span></div>}
    {busy > 0 && <div className="review-note warn review-busy"><AlertTriangle size={15} aria-hidden="true" /><span>{plural(busy, "item")} belong{busy === 1 ? "s" : ""} to an app that is open and will be skipped. Close the app first to include {busy === 1 ? "it" : "them"}.</span>
      <button type="button" className="review-info" aria-expanded={showBusy} aria-controls="review-busy-list" aria-label={showBusy ? "Hide the items that are blocked" : "Show which items are blocked and which app holds them"} title="Which items, and which app?" onClick={() => setShowBusy((value) => !value)}><Info size={15} aria-hidden="true" /></button>
      {showBusy && <div id="review-busy-list" className="review-busy-list">
        {groups.filter((group) => group.ownerBusyCount > 0).map((group) => <div key={group.id} className="review-busy-group">
          <b>{group.label}</b>
          <ul>{(group.busy ?? []).map((entry) => <li key={`${entry.app}:${entry.name}`}><span className="review-busy-name">{entry.name}</span> <span className="review-busy-size">{size(entry.bytes)}</span> <span className="review-busy-app">held by {entry.appName ? `${entry.appName} (${entry.app})` : appLabel(entry.app)}</span>{entry.location && <span className="review-busy-loc"> in {entry.location}</span>}</li>)}</ul>
          {group.ownerBusyCount > (group.busy?.length ?? 0) && <p className="review-busy-more">and {plural(group.ownerBusyCount - (group.busy?.length ?? 0), "more item")}</p>}
          {!(group.busy?.length) && <p className="review-busy-more">The list of items is not available from this version of the backend. {plural(group.ownerBusyCount, "item")} in this group {group.ownerBusyCount === 1 ? "is" : "are"} blocked.</p>}
        </div>)}
        <p className="review-busy-more">Quit the app{[...new Set(groups.flatMap((group) => (group.busy ?? []).map((entry) => appLabel(entry.app))))].length > 1 ? "s" : ""} above, then <button type="button" className="linkish" onClick={onRecheck}>check again</button> to include these items.</p>
      </div>}
    </div>}
    {left > 0 && <div className="review-note"><span>{plural(left, "entry", "entries")} will be left alone because {left === 1 ? "it is" : "they are"} recent, <button type="button" className="linkish" onClick={onProtected}>protected</button> or changed.</span></div>}
    {system.length > 0 && <div className="review-note warn"><AlertTriangle size={15} aria-hidden="true" /><span><b>{SYSTEM_ASKS.title}</b>
      {SYSTEM_ASKS.once} {plural(system.length, "location")} will be cleaned for good: this can’t be undone.</span></div>}
  </>;
}
