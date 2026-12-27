// Every Organize change goes through here: preview → apply → progress → result. A plan applies only while it is
// complete, unexpired and (for Replace) confirmed; progress and completion come from op:// events.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronUp, X, XCircle } from "lucide-react";
import type { AppError } from "@bindings/AppError";
import type { FileKind } from "@bindings/FileKind";
import type { OpCompleted } from "@bindings/OpCompleted";
import type { OpProgress } from "@bindings/OpProgress";
import type { OperationItem } from "@bindings/OperationItem";
import type { Plan } from "@bindings/Plan";
import type { PlannedAction } from "@bindings/PlannedAction";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { track } from "../backend/events";
import { changes } from "../backend/organizeCounts";
import { loadPlanActions } from "../backend/plans";
import { Busy } from "../components/Busy";
import { OpenProtectedButton, ProtectedSkipNote, isAllProtected } from "../components/ProtectedNotice";
import { inferFileKind } from "../lib/categoryFiles";
import { cx } from "../lib/cx";
import { fmt } from "../lib/format";
import { KIND_HINTS, KIND_SQUARES, folderOf, kindOfFolder, lastName, leftReason, planAction, planQuestion, planWords, things, tilde, titleSize } from "../components/organize/planText";
import { usePlaceText } from "../lib/placeText";
import { useApp } from "../state/AppContext";
import { createCell, useCell } from "../state/cell";

/** Makes a plan. `only` holds the files (or folder paths) to keep to, when just part of it is wanted. */
export type MakePlan = (only?: string[]) => Promise<Plan>;

/** What the finished run left behind, read back from History's own record of it. */
interface Outcome { left: OperationItem[]; undoable: boolean; undoReason?: string }

/** Files left behind that are listed by name; the rest are counted. */
const LEFT_SHOWN = 200;

export async function readOutcome(result: OpCompleted): Promise<Outcome> {
  const wanted = Math.min(LEFT_SHOWN, result.failed + result.skipped);
  const left: OperationItem[] = [];
  let page = await api.operationDetail({ id: result.operationId, limit: 500 });
  const { undoable, undoUnavailableReason } = page.summary;
  for (;;) {
    left.push(...page.items.filter((item) => item.outcome === "failed" || item.outcome === "skipped"));
    if (left.length >= wanted || !page.nextCursor) break;
    page = await api.operationDetail({ id: result.operationId, cursor: page.nextCursor, limit: 500 });
  }
  return { left, undoable, undoReason: undoUnavailableReason };
}

/** Keeps only some files of an organize plan; the backend applies exactly their actions. */
function narrow(plan: Plan, only: ReadonlySet<string>): Plan {
  const actions = plan.actions.filter((action) => only.has(action.fileId));
  return { ...plan, actions, actionCount: actions.length, conflictCount: actions.filter((action) => action.conflict).length,
    totalBytes: actions.filter(changes).reduce((sum, action) => sum + action.sizeBytes, 0),
    needsReplaceConfirmation: actions.some((action) => action.conflict?.policy === "replace"), byKind: undefined, nextActionsCursor: undefined };
}

const IN_PLACE = "These files are already in their folders, or belong to a code project that stays together.";

export function usePlanFlow(onFinished?: (result: OpCompleted) => void, onStale?: () => void) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [operationId, setOperationId] = useState<string | null>(null);
  /** The plan being applied, or the one the result belongs to. */
  const [applied, setApplied] = useState<Plan | null>(null);
  const [result, setResult] = useState<OpCompleted | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  // Its own store: progress arrives many times a second and only the progress bar needs it.
  const [progress] = useState(() => createCell<OpProgress | null>(null));
  const last = useRef<{ make: MakePlan; only?: string[] } | null>(null);
  const submitting = useRef(false);
  /** Counts previews: one that is still loading when the page closes it, or starts another, is dropped. */
  const turn = useRef(0);
  const callbacks = useRef({ onFinished, onStale });
  callbacks.current = { onFinished, onStale };

  /**
   * Shows what `make` would do; without arguments it repeats the last preview with fresh data. `only` keeps the plan to
   * those files, and `loaded` is a plan the page already has, so the numbers on screen are the ones that open.
   */
  const preview = async (make?: MakePlan, only?: string[], loaded?: Plan) => {
    if (busy || operationId) return;
    if (make) last.current = { make, only };
    if (!last.current) return;
    const request = last.current;
    const mine = ++turn.current;
    setBusy(true);
    setError(null);
    setResult(null);
    setPlan(null);
    setConfirmed(false);
    try {
      const full = await loadPlanActions(loaded ?? await request.make(request.only));
      if (mine !== turn.current) return;
      const planned = request.only && full.kind === "categorize" ? narrow(full, new Set(request.only)) : full;
      // Files that are in their folder already are not part of the plan. Say so here, rather than open an empty preview.
      if (planned !== full && !planned.actionCount) setError({ code: "E_INVALID_INPUT", message: IN_PLACE, retryable: false });
      else setPlan(planned);
    } catch (e) {
      if (mine !== turn.current) return;
      const failure = toAppError(e);
      setError(failure);
      if (failure.code === "E_PLAN_STALE" || failure.code === "E_NOT_FOUND") callbacks.current.onStale?.();
    } finally {
      if (mine === turn.current) setBusy(false);
    }
  };

  const run = async (planned: Plan | null, start: () => Promise<{ operationId: string }>) => {
    if (busy || operationId || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    setResult(null);
    setOutcome(null);
    progress.set(null);
    try {
      const started = await start();
      setPlan(null);
      setApplied(planned);
      setOperationId(started.operationId);
      let stop = () => {};
      stop = track(started.operationId, (event) => {
        if (event.name === "op://progress") progress.set(event.payload);
        if (event.name === "op://completed") {
          setResult(event.payload);
          setOperationId(null);
          readOutcome(event.payload).then(setOutcome).catch(() => setOutcome({ left: [], undoable: false, undoReason: "Open History to undo this." }));
          callbacks.current.onFinished?.(event.payload);
          queueMicrotask(() => stop());
        }
      });
    } catch (e) {
      const failure = toAppError(e);
      if (failure.code === "E_PLAN_STALE" || failure.code === "E_NOT_FOUND") { setPlan(null); callbacks.current.onStale?.(); }
      setError(failure);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const apply = async () => {
    if (!plan || !plan.actionCount || (plan.needsReplaceConfirmation && !confirmed)) return;
    const { planId, actions } = plan;
    const confirmReplace = plan.needsReplaceConfirmation && confirmed;
    // Part of a plan goes by action id, so nothing outside the preview can move.
    const part = plan.kind === "categorize" && !!last.current?.only;
    await run(plan, () => part ? api.operationApplySelected({ planId, actionIds: actions.map((action) => action.actionId), confirmReplace })
      : api.operationApply({ planId, confirmReplace }));
  };
  const applyPlan = (planId: string, confirmReplace = false) => run(null, () => api.operationApply({ planId, confirmReplace }));

  const cancel = () => {
    if (operationId) api.operationCancel({ operationId }).catch((e: unknown) => setError(toAppError(e)));
  };
  /** Previews again just the files the last run left behind. */
  const retryLeft = (ids: string[]) => { if (last.current) void preview(last.current.make, ids); };
  const close = () => {
    if (!submitting.current) { turn.current += 1; setBusy(false); }
    setPlan(null); setResult(null); setOutcome(null); setApplied(null); setError(null);
  };

  return { plan, setPlan, busy, error, setError, operationId, progress, applied, result, outcome, confirmed, setConfirmed, preview, retryLeft, apply, applyPlan, cancel, close,
    /** True while the preview, the run or its result takes over the column. */
    open: !!plan || (!!applied && (!!operationId || !!result)) };
}

export type PlanFlow = ReturnType<typeof usePlanFlow>;

/** Applying is disabled unless the returned plan contains every action. */
export const planComplete = (plan: Plan) => plan.actions.length === plan.actionCount;

/** Shown in the page itself: a preview on its way, or why there is none. */
export function PlanStatus({ flow }: { flow: PlanFlow; runningLabel?: string }) {
  const { error } = flow;
  const stale = error?.code === "E_PLAN_STALE" || error?.code === "E_NOT_FOUND";
  return (
    <div className="plan-status" aria-live="polite">
      {error && <div className="op-banner err" role="alert">
        <XCircle size={16} aria-hidden="true" />
        <div className="op-banner-body"><b>{isAllProtected(error) ? "Nothing to change" : error.code === "E_PLAN_STALE" ? "Files changed since the preview" : error.code === "E_NOT_FOUND" ? "This preview is no longer available" : error.message === IN_PLACE ? "Nothing to move" : "Couldn’t complete that"}</b>
          <span>{isAllProtected(error) ? "Everything you picked is protected, so nothing was changed." : stale ? "Nothing was changed. Preview again to see what would happen now." : error.code === "E_INTERNAL" ? "Something unexpected went wrong. Nothing was changed." : error.message}</span></div>
        {isAllProtected(error) && <OpenProtectedButton />}
        {(stale || error.retryable) && <button className="btn sm" onClick={() => { void flow.preview(); }}>Preview Again</button>}
        <button className="op-dismiss" aria-label="Dismiss" onClick={() => flow.setError(null)}><X size={14} aria-hidden="true" /></button>
      </div>}
      {flow.busy && !flow.plan && !flow.operationId && !error && !flow.result && <Busy className="op-wait">Preparing the preview… Nothing has changed yet.</Busy>}
    </div>
  );
}

type RingState = "waiting" | "working" | "done" | "left" | "failed";
/** The round mark in front of a row; `share` (0 to 1) fills it while the row is being worked on. */
export function PlanRing({ state, share = 0 }: { state: RingState; share?: number }) {
  return <span className={cx("org-ring", state)} aria-hidden="true">
    {state === "waiting" || state === "working" ? <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" />
      {state === "working" && <circle className="fill" cx="12" cy="12" r="10.5" pathLength={100} strokeDasharray={`${Math.max(4, share * 100)} 100`} />}</svg>
      : state === "done" ? <Check size={15} strokeWidth={3} /> : state === "failed" ? <X size={15} strokeWidth={3} /> : <b>!</b>}
  </span>;
}

export function PlanTitle({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, []);
  return <h1 ref={heading} tabIndex={-1} className="org-title" data-size={titleSize(children)}>{children}</h1>;
}

interface PlanGroup { key: string; name: string; hint: string; kind?: FileKind; actions: PlannedAction[]; indexes: number[]; stays?: boolean }

/** One row per destination folder. Files whose name is taken and that stay put get a row of their own. */
function groupActions(plan: Plan): PlanGroup[] {
  const groups = new Map<string, PlanGroup>();
  plan.actions.forEach((action, index) => {
    const stays = !changes(action);
    const folder = action.action === "archive" ? action.to! : folderOf(action.to!);
    const key = stays ? "" : folder;
    let group = groups.get(key);
    if (!group) {
      const name = lastName(folder);
      const kind = plan.kind === "categorize" ? kindOfFolder(name) : undefined;
      group = stays ? { key, name: "Staying where they are", hint: "Their names already exist", actions: [], indexes: [], stays }
        : { key, name, hint: kind ? KIND_HINTS[kind] : tilde(folderOf(folder)), kind, actions: [], indexes: [] };
      groups.set(key, group);
    }
    group.actions.push(action);
    group.indexes.push(index);
  });
  return [...groups.values()].sort((a, b) => Number(!!a.stays) - Number(!!b.stays) || b.actions.length - a.actions.length);
}

const grouped = (plan: Plan) => ["move", "copy", "archive"].includes(planAction(plan)) && plan.actions.every((action) => action.to);

function FileLines({ plan, actions }: { plan: Plan; actions: PlannedAction[] }) {
  const [shown, setShown] = useState(50);
  const placeText = usePlaceText();
  const where = (action: PlannedAction) => placeText(folderOf(action.from));
  return <>
    {actions.slice(0, shown).map((action) => {
      const kind = plan.kind === "categorize" ? kindOfFolder(lastName(folderOf(action.to ?? ""))) : undefined;
      const renamed = action.action === "rename" && action.to ? `Becomes ${lastName(action.to)}` : null;
      const clash = action.conflict?.policy === "keepBoth" && action.conflict.resolvedName ? `Saved as ${action.conflict.resolvedName}`
        : action.conflict?.policy === "replace" ? "Replaces the file already there" : null;
      return <li key={action.actionId} className="plan-file">
        <i className={cx("org-square", action.action === "trashFolder" && "folder")} style={{ background: KIND_SQUARES[kind ?? inferFileKind(action.name)] }} aria-hidden="true" />
        <span className="org-row-text"><b title={action.name}>{action.name}</b><span title={action.from}>{clash ?? renamed ?? where(action)}</span></span>
        <span className="plan-size">{action.sizeBytes ? fmt(action.sizeBytes) : ""}</span>
      </li>;
    })}
    {actions.length > shown && <li className="plan-more"><button type="button" className="org-link" onClick={() => setShown(shown + 50)}>Show 50 More</button> <span>{(actions.length - shown).toLocaleString()} not shown yet</span></li>}
  </>;
}

function FolderRow({ plan, group, alone }: { plan: Plan; group: PlanGroup; alone: boolean }) {
  const [open, setOpen] = useState(alone);
  const Chevron = open ? ChevronUp : ChevronDown;
  return <li className="plan-folder">
    <button type="button" className="org-row" aria-expanded={open} onClick={() => setOpen(!open)}>
      <i className="org-square" style={group.kind ? { background: KIND_SQUARES[group.kind] } : undefined} aria-hidden="true" />
      <span className="org-row-text"><b>{group.name}</b><span title={group.key}>{group.hint}</span></span>
      <span className="plan-count">{things(plan, group.actions.length)}</span>
      <Chevron size={18} aria-hidden="true" className="org-arrow" />
    </button>
    {open && <ul className="plan-files">{<FileLines plan={plan} actions={group.actions} />}</ul>}
  </li>;
}

export interface PlanScreenProps {
  flow: PlanFlow;
  /** Where the files are, e.g. "Downloads". */
  place?: string;
  /** Replaces the line under the title of the preview, without its closing "Nothing has changed yet". */
  about?: string;
  /** More buttons beside Cancel, e.g. Skip This Folder. */
  extra?: ReactNode;
  /** Runs when the preview is cancelled or the result is closed. */
  onClose?: () => void;
}

/** Takes over the column: what will happen, then its progress, then what happened. */
export function PlanScreen(props: PlanScreenProps) {
  const { flow } = props;
  if (flow.plan) return <PlanPreview key={flow.plan.planId} {...props} plan={flow.plan} />;
  if (flow.operationId && flow.applied) return <PlanRunning {...props} plan={flow.applied} />;
  if (flow.result && flow.applied) return <PlanResult key={flow.result.operationId} {...props} plan={flow.applied} result={flow.result} />;
  return null;
}
export const PlanCard = PlanScreen;

function PlanPreview({ flow, place, about, extra, onClose, plan }: PlanScreenProps & { plan: Plan }) {
  const { state } = useApp();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const trashLabel = state.backend?.capabilities.trashLabel ?? "the Trash";
  const kind = planAction(plan);
  const destructive = kind === "trash" || kind === "trashFolder";
  const groups = useMemo(() => grouped(plan) ? groupActions(plan) : null, [plan]);
  const moving = plan.actions.filter(changes).length;
  const folders = groups?.filter((group) => !group.stays).length ?? 0;
  const expires = Date.parse(plan.expiresAt);
  const expired = !Number.isFinite(expires) || now >= expires;
  const minutes = Math.max(1, Math.ceil((expires - now) / 60000));
  const complete = planComplete(plan);
  const words = planWords(plan, trashLabel);
  const clashes = plan.actions.filter((action) => action.conflict);
  const names = (count: number) => `${count.toLocaleString()} ${count === 1 ? "name already exists" : "names already exist"}.`;
  const kept = clashes.filter((action) => action.conflict!.policy === "keepBoth").length;
  const stay = clashes.filter((action) => action.conflict!.policy === "skip").length;
  const replaced = clashes.filter((action) => action.conflict!.policy === "replace").length;
  const zip = plan.actions.find((action) => action.action === "archive")?.to;
  const inPlace = place ? ` in ${place}` : "";
  const line = about ?? (plan.kind === "categorize" ? `Into ${folders.toLocaleString()} ${folders === 1 ? "folder" : "folders"}${inPlace}`
    : zip ? `Into ${lastName(zip)}` : `${plan.totalBytes ? fmt(plan.totalBytes) : things(plan, moving)}${inPlace}`);
  const back = () => { flow.close(); onClose?.(); };
  return <section className="org-plan" aria-label="Preview">
    <button type="button" className="org-back" disabled={flow.busy} onClick={back}><ChevronLeft size={18} aria-hidden="true" /><span>Back</span></button>
    <PlanTitle>{moving ? planQuestion(plan, moving, trashLabel) : "Nothing to change"}</PlanTitle>
    <p className="org-sub">{moving ? `${line}. Nothing has changed yet` : plan.actionCount ? "Every file here has a name that already exists" : "No files match any more"}</p>
    {plan.actionCount > 0 && <ul className="org-rows plan-rows">
      {groups ? groups.map((group) => <FolderRow key={group.key || "stay"} plan={plan} group={group} alone={groups.length === 1} />) : <FileLines plan={plan} actions={plan.actions} />}
    </ul>}
    {plan.needsReplaceConfirmation && <label className="plan-confirm"><input type="checkbox" checked={flow.confirmed} onChange={(e) => flow.setConfirmed(e.target.checked)} />
      <span>Replace {replaced === 1 ? "1 existing file" : `${replaced.toLocaleString()} existing files`}. The old {replaced === 1 ? "one moves" : "ones move"} to {trashLabel}.</span></label>}
    <div className="org-btns">
      {expired ? <button type="button" className="btn pri" disabled={flow.busy} onClick={() => { void flow.preview(); }}>Preview Again</button>
        : moving > 0 && <button type="button" className={cx("btn", destructive ? "dan" : "pri")} aria-busy={flow.busy}
          disabled={flow.busy || !complete || (plan.needsReplaceConfirmation && !flow.confirmed)} onClick={() => { void flow.apply(); }}>
          {flow.busy ? "Starting…" : `${words.verb} ${things(plan, moving, true)}${words.tail}`}</button>}
      {extra}
      <button type="button" className="btn" disabled={flow.busy} onClick={back}>{moving ? "Cancel" : "Done"}</button>
    </div>
    <div className="org-facts">
      {flow.error && <p className="org-fact err" role="alert">{flow.error.message}</p>}
      <p className="org-fact">{expired ? "This preview has expired. Nothing was changed." : `This preview is valid for ${minutes} min.`}</p>
      {!complete && <p className="org-fact err">The preview is incomplete, so it can’t be applied.</p>}
      {kept > 0 && <p className="org-fact">{names(kept)} Both files are kept.</p>}
      {stay > 0 && <p className="org-fact">{names(stay)} {stay === 1 ? "That file stays where it is." : "Those files stay where they are."}</p>}
      {zip && <p className="org-fact">The zip is saved in {tilde(folderOf(zip))} and checked, then the originals move to {trashLabel}. Undo puts them back.</p>}
      <ProtectedSkipNote count={plan.skippedUserProtected} />
      {!!plan.skippedOnlineOnly && <p className="org-fact">{plan.skippedOnlineOnly.toLocaleString()} online-only {plan.skippedOnlineOnly === 1 ? "file is" : "files are"} left out, so nothing is downloaded.</p>}
      {!!plan.skippedProjects && <p className="org-fact">{plan.skippedProjects.toLocaleString()} code {plan.skippedProjects === 1 ? "project is" : "projects are"} left out.</p>}
    </div>
  </section>;
}

function PlanRunning({ flow, plan }: PlanScreenProps & { plan: Plan }) {
  const { state } = useApp();
  const progress = useCell(flow.progress);
  const [stopping, setStopping] = useState(false);
  const words = planWords(plan, state.backend?.capabilities.trashLabel ?? "the Trash");
  const groups = useMemo(() => grouped(plan) ? groupActions(plan).filter((group) => !group.stays) : null, [plan]);
  const byBytes = progress?.phase === "archiving" && !!progress.bytesTotal;
  const done = byBytes ? progress.bytesDone ?? 0 : progress?.completed ?? 0;
  const total = byBytes ? progress.bytesTotal! : progress?.total ?? plan.actionCount;
  const percent = progress && total ? Math.min(100, Math.round((done / total) * 100)) : undefined;
  return <section className="org-plan" aria-label="Progress">
    <PlanTitle>{`${words.running} ${things(plan, plan.actions.filter(changes).length)}`}</PlanTitle>
    <p className="org-sub">You can stop at any time</p>
    <div className={cx("scn-progress plan-bar", percent === undefined && "indeterminate")} role="progressbar" aria-label={`${words.running} files`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <i style={percent === undefined ? undefined : { width: `${percent}%` }} /></div>
    <p className="org-fact" role="status">{!progress ? "Starting…" : byBytes ? `${fmt(done)} of ${fmt(total)}` : `${done.toLocaleString()} of ${total.toLocaleString()}`}</p>
    {groups && planAction(plan) !== "archive" && <ul className="org-rows plan-rows">{groups.map((group) => {
      // Files are done in the order of the plan, so the count tells how far each folder is.
      const finished = group.indexes.filter((index) => index < done).length;
      return <li key={group.key} className="plan-file">
        <PlanRing state={finished === group.actions.length ? "done" : finished ? "working" : "waiting"} share={finished / group.actions.length} />
        <span className="org-row-text"><b>{group.name}</b></span>
        <span className="plan-size">{finished.toLocaleString()} of {group.actions.length.toLocaleString()}</span>
      </li>;
    })}</ul>}
    <div className="org-btns"><button type="button" className="btn" disabled={stopping} onClick={() => { setStopping(true); flow.cancel(); }}>{stopping ? "Stopping…" : "Stop"}</button></div>
    {flow.error && <p className="org-fact err" role="alert">{flow.error.message}</p>}
  </section>;
}

function PlanResult({ flow, place, onClose, plan, result }: PlanScreenProps & { plan: Plan; result: OpCompleted }) {
  const { state, go, requestShortcut } = useApp();
  const { outcome } = flow;
  const trashLabel = state.backend?.capabilities.trashLabel ?? "the Trash";
  const words = planWords(plan, trashLabel);
  const total = plan.actionCount;
  const left = result.failed + result.skipped;
  const untouched = Math.max(0, total - result.succeeded - left);
  const behind = left + untouched;
  const mark = !behind && result.status !== "failed" ? "done" : result.succeeded ? "left" : "failed";
  const title = !result.succeeded ? (result.status === "cancelled" ? "Stopped, nothing changed" : `Nothing was ${words.done}`)
    : behind ? `${things(plan, result.succeeded)} ${words.done}, ${behind.toLocaleString()} left` : `${things(plan, result.succeeded)} ${words.done}`;
  const inPlace = place ? ` in ${place}` : "";
  const organized = plan.kind === "categorize" ? "Organized" : words.done[0].toUpperCase() + words.done.slice(1);
  const attention = left ? `, ${things(plan, left)} ${left === 1 ? "needs" : "need"} attention` : "";
  const sub = behind ? `${organized} ${result.succeeded.toLocaleString()} of ${things(plan, total)}${inPlace}${attention}` : `${fmt(plan.totalBytes)}${inPlace}${outcome?.undoable ? ". You can undo this from History" : ""}`;
  const leftPaths = new Set(outcome?.left.map((item) => item.from));
  const folders = grouped(plan) && planAction(plan) !== "archive"
    ? new Set(plan.actions.filter((action) => changes(action) && !leftPaths.has(action.from)).map((action) => folderOf(action.to!))).size : 0;
  const inUse = outcome?.left.some((item) => item.error?.code === "E_FILE_IN_USE");
  const close = () => { flow.close(); onClose?.(); };
  const retry = () => flow.retryLeft(plan.actions.filter((action) => leftPaths.has(action.from)).map((action) => action.fileId));
  // A file skipped because its name is taken would be skipped again; Try Again is for the others.
  const canRetry = !!outcome?.left.some((item) => item.error);
  return <section className="org-plan" aria-label="Result">
    <div className="plan-headline"><span className={cx("plan-badge", mark)}><PlanRing state={mark} /></span><PlanTitle>{title}</PlanTitle></div>
    <p className="org-sub" role="status">{sub}</p>
    <ul className="org-rows plan-rows">
      {result.succeeded > 0 && <li className="plan-file"><PlanRing state="done" />
        <span className="org-row-text"><b>{words.done[0].toUpperCase() + words.done.slice(1)}{folders > 0 && !untouched && ` into ${folders === 1 ? "1 folder" : `${folders.toLocaleString()} folders`}`}</b></span>
        <span className="plan-size">{things(plan, result.succeeded)}</span></li>}
      {outcome?.left.slice(0, LEFT_SHOWN).map((item, index) => <li key={item.itemId ?? index} className="plan-file">
        <PlanRing state={item.outcome === "failed" ? "failed" : "left"} />
        <span className="org-row-text"><b title={item.from}>{item.name}</b></span>
        <span className={cx("plan-reason", item.outcome)}>{leftReason(item.error)}</span></li>)}
      {left > (outcome?.left.length ?? 0) && <li className="plan-file"><PlanRing state="left" />
        <span className="org-row-text"><b>{things(plan, left - (outcome?.left.length ?? 0))} not {words.done}</b></span>
        <span className="plan-reason">{outcome ? "See History" : "Reading why…"}</span></li>}
      {untouched > 0 && <li className="plan-file"><PlanRing state="waiting" /><span className="org-row-text"><b>Not started</b></span><span className="plan-size">{things(plan, untouched)}</span></li>}
    </ul>
    <div className="org-btns">
      {canRetry && <button type="button" className="btn pri" disabled={flow.busy} onClick={retry}>Try Again</button>}
      {result.succeeded > 0 && outcome?.undoable && <button type="button" className="btn" onClick={() => { requestShortcut("undoLatest", result.operationId); close(); }}>Undo</button>}
      <button type="button" className={cx("btn", !canRetry && "pri")} onClick={close}>Done</button>
    </div>
    <div className="org-facts">
      {flow.error && <p className="org-fact err" role="alert">{flow.error.message}</p>}
      {result.error && <p className="org-fact">{result.error.message}</p>}
      {inUse && <p className="org-fact">Close these files, then try again.</p>}
      {result.succeeded > 0 && outcome && !outcome.undoable && outcome.undoReason && <p className="org-fact">{outcome.undoReason}</p>}
      <p className="org-fact"><button type="button" className="org-link" onClick={() => { close(); go("history"); }}>View in History</button></p>
    </div>
  </section>;
}
