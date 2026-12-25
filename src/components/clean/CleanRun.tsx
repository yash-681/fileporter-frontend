// A clean-up while it runs, its result, and undoing it. All of it is one screen in the column (cleanJob.ts does the work).
import { useEffect, useRef, useState } from "react";
import { Check, ChevronLeft, Minus, X } from "lucide-react";
import { useApp } from "../../state/AppContext";
import { closeCleanJob, stopClean, undoClean, useCleanJob, type CleanJob, type CleanResult, type LeftRow } from "./cleanJob";
import { ColumnDialog, ColumnTitle } from "./ColumnDialog";
import { plural, size } from "./model";
import { Ring } from "./Ring";

type Tone = "done" | "partial" | "failed" | "neutral";

export function CleanRun({ trashLabel }: { trashLabel: string }) {
  const job = useCleanJob();
  const { go } = useApp();
  const [asking, setAsking] = useState(false);
  if (!job) return null;
  const screen = job.stage === "result" && asking ? "ask" : job.stage;
  const close = screen === "ask" ? () => setAsking(false) : screen === "result" || screen === "undone" ? closeCleanJob : undefined;
  const history = () => { closeCleanJob(); go("history"); };
  return <ColumnDialog className={`is-${screen}`} onEscape={close}>
    {screen === "running" ? <Running job={job} />
      : screen === "undoing" ? <Undoing share={job.share} />
      : screen === "undone" ? <Undone job={job} onHistory={history} />
      : job.result && (screen === "ask" ? <AskUndo result={job.result} trashLabel={trashLabel} onBack={() => setAsking(false)} />
        : <Result result={job.result} trashLabel={trashLabel} onUndo={() => setAsking(true)} onHistory={history} />)}
  </ColumnDialog>;
}

/** Moves the focus to a new screen: its main button, or the title where Return must not do anything. */
function useScreenFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return ref;
}

function Bar({ share, label }: { share: number | null; label: string }) {
  const pct = share === null ? null : Math.round(share * 100);
  return <div className="review-running">
    <div className="review-progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}><i className={pct === null ? "turning" : undefined} style={pct === null ? undefined : { width: `${pct}%` }} /></div>
    {pct !== null && <b>{pct}%</b>}
  </div>;
}

function Running({ job }: { job: CleanJob }) {
  const total = job.lines.reduce((sum, line) => sum + line.total, 0);
  const done = job.lines.reduce((sum, line) => sum + line.done, 0);
  // Caches and system locations report nothing until they are over, so no percentage is claimed for them.
  const blind = job.lines.some((line) => line.state === "working" && !line.counted);
  const passes = job.pass === "zip" ? "Adding files to the zip" : job.pass === "originals" ? "Moving the originals away" : null;
  const step = job.steps > 1 ? `Step ${job.step} of ${job.steps}, ` : "";
  return <>
    <ColumnTitle key="running" length={11}>{job.method === "archive" && job.pass !== "clean" ? "Zipping" : "Cleaning up"}</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead" role="status">{job.stopping ? "Stopping after the current item" : `${step}${passes ? `${step ? passes.charAt(0).toLowerCase() + passes.slice(1) : passes}` : `${done.toLocaleString()} of ${plural(total, "item")}`}`}</p>
    <Bar share={blind && !done ? null : job.share} label="Clean-up progress" />
    <ul className="clean-lines review-scroll">{job.lines.map((line) => <li key={line.id}>
      <Ring state={line.state} share={line.state === "working" && line.counted ? line.done / line.total : undefined} />
      <span className="review-cleanname"><b>{line.name}</b></span>
      <span className="clean-line-state">{line.state === "done" ? "Done" : line.state === "waiting" ? "Waiting" : line.counted ? `${line.done.toLocaleString()} of ${line.total.toLocaleString()}` : "Working"}</span>
    </li>)}</ul>
    <div className="review-dialog-foot"><button type="button" className="btn" disabled={job.stopping || !job.canStop} onClick={stopClean}>{job.stopping ? "Stopping…" : "Stop"}</button></div>
    <p className="review-dialog-hint">{job.canStop ? "What is already cleaned stays cleaned. The rest is left as it is." : "This step can’t be stopped once it has started."}</p>
  </>;
}

const BADGE = { completed: ["done", "Cleaned up"], partial: ["partial", "Partly done"], cancelled: ["neutral", "Stopped"], failed: ["failed", "Couldn’t clean up"] } as const;

function Badge({ tone }: { tone: Tone }) {
  return <span className={`review-badge ${tone}`} aria-hidden="true">{tone === "done" ? <Check size={32} strokeWidth={3} /> : tone === "failed" ? <X size={32} strokeWidth={3} /> : tone === "neutral" ? <Minus size={32} strokeWidth={3} /> : <b>!</b>}</span>;
}

/** One sentence for what happened, from what the backend confirmed. */
function summary(result: CleanResult, trashLabel: string) {
  if (!result.succeeded) return result.status === "cancelled" ? "Nothing was changed" : `${plural(result.left.reduce((sum, row) => sum + row.count, 0), "item")} left as before`;
  const n = plural(result.succeeded, "item"), known = result.rows.every((row) => row.bytes !== null), amount = known && result.bytes ? `, ${size(result.bytes)}` : "";
  const went = [...result.went];
  if (went.length === 1) {
    if (went[0] === "trash") return `Moved ${n} to ${trashLabel}${amount}`;
    if (went[0] === "review") return `Moved ${n} to the review folder${amount}`;
    if (went[0] === "zip") return `Zipped ${n}${amount}`;
    if (went[0] === "forGood") return `Deleted ${n} for good${amount}`;
  }
  return `Cleaned ${n}${amount}`;
}

const LEFT_WORD = { partial: "skipped", failed: "failed", neutral: "not cleaned" } as const;

/** Something that was left: how many, which ones where known, and why. */
function LeftLine({ row }: { row: LeftRow }) {
  const [all, setAll] = useState(false);
  const names = all ? row.names : row.names.slice(0, 2);
  const hidden = row.names.length - names.length;
  const short = row.reason.length <= 22;
  return <li className={`clean-left ${row.tone}`}><Ring state={row.tone} />
    <span className="review-cleanname"><b>{plural(row.count, "item")} {LEFT_WORD[row.tone]}</b>
      {!short && <small className="clean-why">{row.reason}</small>}
      {names.length > 0 && <small>{names.join(", ")}{row.count > row.names.length ? ` and ${plural(row.count - row.names.length, "more item")}` : ""}
        {row.names.length > 2 && <>{" "}<button type="button" className="clean-link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show Fewer" : `Show ${hidden} More`}</button></>}</small>}</span>
    {short && <span className="clean-line-state clean-why">{row.reason}</span>}</li>;
}

function Result({ result, trashLabel, onUndo, onHistory }: { result: CleanResult; trashLabel: string; onUndo: () => void; onHistory: () => void }) {
  const done = useScreenFocus<HTMLButtonElement>();
  const nothing = !result.succeeded && result.status === "failed" && !result.left.some((row) => row.tone === "failed");
  const [tone, title] = nothing ? ["neutral", "Nothing was cleaned"] as const : result.status === "cancelled" && result.succeeded ? ["partial", "Stopped"] as const : BADGE[result.status];
  const { went } = result;
  const left = result.left.reduce((sum, row) => sum + row.count, 0);
  const canUndo = result.undoFiles.length + result.undoJunk.length > 0;
  const facts = [
    result.status === "cancelled" && canUndo && "What was already cleaned can still be undone.",
    went.has("trash") && `Empty ${trashLabel === "Trash" ? "the Trash" : `the ${trashLabel}`} to get the space back.`,
    went.has("review") && "No space is freed until you delete the review folder.",
    went.has("zip") && `The originals are in ${trashLabel === "Trash" ? "the Trash" : `the ${trashLabel}`}.`,
    went.has("kept") && `Caches are kept for ${plural(result.keptDays, "day")}, then removed for good.`,
    went.has("forGood") && "System-wide junk was deleted for good, so it can’t be undone.",
    ...result.noUndo,
  ].filter(Boolean);
  return <>
    <ColumnTitle key="result" length={title.length + 4} badge={<Badge tone={tone} />}>{title}</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead" role="status">{summary(result, trashLabel)}{result.succeeded > 0 && left > 0 ? `. ${left.toLocaleString()} not cleaned` : ""}</p>
    <ul className="clean-lines review-scroll" aria-label="What happened">
      {result.rows.map((row) => <li key={row.id}><Ring state="done" /><span className="review-cleanname"><b>{row.name}</b>{row.id === "system" && <small>Deleted for good</small>}</span>
        <span className="clean-line-state">{plural(row.count, "item")}{row.bytes ? `, ${size(row.bytes)}` : ""}</span></li>)}
      {result.left.map((row) => <LeftLine key={row.tone + row.reason} row={row} />)}
    </ul>
    <div className="review-dialog-foot">
      <button ref={done} type="button" className="btn pri" onClick={closeCleanJob}>Done</button>
      {canUndo && <button type="button" className="btn" onClick={onUndo}>Undo</button>}
      <button type="button" className="btn" onClick={onHistory}>View in History</button>
    </div>
    {facts.length > 0 && <p className="review-dialog-hint">{facts.join(" ")}</p>}
  </>;
}

function AskUndo({ result, trashLabel, onBack }: { result: CleanResult; trashLabel: string; onBack: () => void }) {
  const yes = useScreenFocus<HTMLButtonElement>();
  const fixed = (id: string) => id === "system" || (["junk", "leftovers"].includes(id) ? !result.rows.some((row) => row.id === id && row.opId && result.undoJunk.includes(row.opId)) : !result.undoFiles.length);
  const back = result.rows.filter((row) => !fixed(row.id)), stays = result.rows.filter((row) => fixed(row.id));
  return <>
    <button type="button" className="review-back" onClick={onBack}><ChevronLeft size={20} aria-hidden="true" /><span>Back</span></button>
    <ColumnTitle key="ask" length={20}>Undo this clean-up?</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead">{plural(back.reduce((sum, row) => sum + row.count, 0), "item")} will go back where {back.length === 1 && back[0].count === 1 ? "it was" : "they were"}</p>
    <ul className="clean-lines review-scroll" aria-label="What goes back">
      {back.map((row) => <li key={row.id}><Ring state="waiting" /><span className="review-cleanname"><b>{row.name}</b></span><span className="clean-line-state">{plural(row.count, "item")}</span></li>)}
      {stays.map((row) => <li key={row.id}><Ring state="partial" /><span className="review-cleanname"><b>{row.name}</b><small>{row.id === "system" ? "Deleted for good" : `Can’t be put back from here`}</small></span><span className="clean-line-state">Stays</span></li>)}
    </ul>
    <div className="review-dialog-foot"><button ref={yes} type="button" className="btn pri" onClick={() => { void undoClean(); }}>Yes, Undo</button><button type="button" className="btn" onClick={onBack}>Cancel</button></div>
    {result.went.has("trash") && <p className="review-dialog-hint">Anything you already removed from {trashLabel === "Trash" ? "the Trash" : `the ${trashLabel}`} can’t be put back.</p>}
  </>;
}

function Undoing({ share }: { share: number | null }) {
  return <>
    <ColumnTitle key="undoing" length={11}>Undoing</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead" role="status">Putting everything back where it was</p>
    <Bar share={share} label="Undo progress" />
  </>;
}

function Undone({ job, onHistory }: { job: CleanJob; onHistory: () => void }) {
  const done = useScreenFocus<HTMLButtonElement>();
  const rows = job.undone ?? [];
  const failed = rows.length > 0 && rows.every((row) => row.tone === "failed" || row.text === "Deleted for good");
  const tone: Tone = failed ? "failed" : rows.some((row) => row.tone !== "neutral") ? "partial" : "done";
  const title = failed ? "Couldn’t undo" : tone === "partial" ? "Partly undone" : "Undone";
  return <>
    <ColumnTitle key="undone" length={title.length + 4} badge={<Badge tone={tone} />}>{title}</ColumnTitle>
    <p className="review-dialog-lead" id="review-dialog-lead" role="status">{failed ? "Nothing was put back" : tone === "partial" ? "Not everything could be put back" : "Everything is back where it was"}</p>
    <ul className="clean-lines review-scroll" aria-label="What was put back">{rows.map((row) => <li key={row.name}><Ring state={row.tone === "neutral" ? "done" : row.tone} />
      <span className="review-cleanname"><b>{row.name}</b>{row.note && <small>{row.note}</small>}</span><span className="clean-line-state">{row.text}</span></li>)}</ul>
    <div className="review-dialog-foot"><button ref={done} type="button" className="btn pri" onClick={closeCleanJob}>Done</button><button type="button" className="btn" onClick={onHistory}>View in History</button></div>
  </>;
}
