import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronUp, ChevronsUpDown, X } from "lucide-react";
import { OrganizeHead } from "../components/ScopeGate";
import type { AppError } from "@bindings/AppError";
import type { ConflictPolicy } from "@bindings/ConflictPolicy";
import type { FileKind } from "@bindings/FileKind";
import type { GrantedFolder } from "@bindings/GrantedFolder";
import type { OperationItem } from "@bindings/OperationItem";
import type { Rule } from "@bindings/Rule";
import type { RuleAction } from "@bindings/RuleAction";
import type { RuleCondition } from "@bindings/RuleCondition";
import type { RuleMatch } from "@bindings/RuleMatch";
import type { RuleSuggestion } from "@bindings/RuleSuggestion";
import type { RuleTrigger } from "@bindings/RuleTrigger";
import { api } from "../backend/api";
import { toAppError } from "../backend/call";
import { onBackendEvent } from "../backend/events";
import { hasCommand } from "../backend/features";
import { useConflictPolicy } from "../backend/organizeCounts";
import { scanFolder, scanLocations } from "../backend/scans";
import { Busy } from "../components/Busy";
import { CATEGORY_LABELS } from "../lib/categoryFiles";
import { cx } from "../lib/cx";
import { errorDetail } from "../lib/duplicates";
import { fmt } from "../lib/format";
import { leftReason } from "../components/organize/planText";
import { requestSettingsSection } from "../components/settings/nav";
import { saveUsesExistingFolder, subfolderNames, uniqueFolderName, usesExistingFolder } from "../lib/ruleRun";
import { useApp } from "../state/AppContext";
import { PlanRing, PlanScreen, PlanStatus, PlanTitle, readOutcome, usePlanFlow } from "./LivePlan";

type CondType = RuleCondition["type"];
const COND: Record<CondType, { label: string; hint: string }> = {
  nameContains: { label: "Name contains", hint: "invoice, receipt" },
  nameStartsWith: { label: "Name starts with", hint: "Screenshot" },
  extension: { label: "Extension is", hint: "dmg, exe, msi" },
  kind: { label: "Type is", hint: "" },
  olderThan: { label: "Older than", hint: "days" },
  largerThan: { label: "Larger than", hint: "MB" },
};
const KINDS = Object.keys(CATEGORY_LABELS) as FileKind[];

function condText(c: RuleCondition) {
  switch (c.type) {
    case "olderThan": return `Older than ${c.days} ${c.days === 1 ? "day" : "days"}`;
    case "largerThan": return `Larger than ${fmt(c.bytes)}`;
    case "kind": return `Type is ${c.values.map((value) => CATEGORY_LABELS[value]).join(" or ")}`;
    default: return `${COND[c.type].label} "${c.values.join('", "')}"`;
  }
}

/** One condition as the editor holds it. An untouched one is saved exactly as it was. */
interface CondDraft { type: CondType; value: string; original?: RuleCondition }
function condDraft(c: RuleCondition): CondDraft {
  return { type: c.type, original: c, value: "values" in c ? c.values.join(", ") : c.type === "olderThan" ? String(c.days) : String(c.bytes / 1e6) };
}
function condSave({ type, value, original }: CondDraft): RuleCondition | null {
  if (original && original.type === type && condDraft(original).value === value) return original;
  if (type === "olderThan" || type === "largerThan") {
    const number = Number(value);
    if (!value.trim() || !Number.isFinite(number) || number < 0) return null;
    return type === "olderThan" ? { type, days: Math.floor(number) } : number > 0 ? { type, bytes: Math.round(number * 1e6) } : null;
  }
  const values = value.split(",").map((part) => part.trim()).filter(Boolean);
  return !values.length ? null : type === "kind" ? { type, values: values as FileKind[] } : { type, values };
}

export function triggerText(t: RuleTrigger) {
  return t.type === "daily" ? `Daily at ${t.time}` : t.type === "onChange" ? "When files change" : "Manually";
}

function actText(a: RuleAction, folders: GrantedFolder[]) {
  if (a.type === "rename") return `Rename using ${a.pattern}`;
  const f = folders.find((x) => x.id === a.destFolderId);
  return `${a.type === "copy" ? "Copy" : "Move"} to ${[f ? f.displayName : "a folder that was removed", ...a.destination].join("/")}`;
}

const ADD_FOLDER = "__add_folder__";
const parts = (text: string) => text.split(/\s*[/›\\]\s*/).filter(Boolean);

function Pop({ children, ...select }: { children: ReactNode } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return <span className="org-pop"><select {...select}>{children}</select><ChevronsUpDown size={16} aria-hidden="true" /></span>;
}

const STEPS = [["Name it", "So you can find it later"], ["Which files", "Only files that match are touched"], ["What to do", "With every file that matches"], ["When to run", "You can also run it by hand"]];

/** New or existing rule, one question at a time. */
function RuleEditor({ rule, folders, onSaved, onClose }: { rule: Rule | null; folders: GrantedFolder[]; onSaved: (name: string) => void; onClose: () => void }) {
  const action = rule?.action;
  const [step, setStep] = useState(0);
  const [name, setName] = useState(rule?.name ?? "");
  const [match, setMatch] = useState<RuleMatch>(rule?.match ?? "all");
  const [conditions, setConditions] = useState<CondDraft[]>(rule?.conditions.length ? rule.conditions.map(condDraft) : [{ type: "nameContains", value: "" }]);
  const [act, setAct] = useState<RuleAction["type"]>(action?.type ?? "move");
  const [granted, setGranted] = useState(folders);
  const usable = granted.filter((f) => f.available);
  const [folderId, setFolderId] = useState(action && action.type !== "rename" ? action.destFolderId : usable[0]?.id ?? "");
  const [dest, setDest] = useState(action && action.type !== "rename" ? action.destination.join(" / ") : "");
  const [useExisting, setUseExisting] = useState(usesExistingFolder(rule?.id));
  const [pattern, setPattern] = useState(action?.type === "rename" ? action.pattern : "{date} {name}");
  const [trigger, setTrigger] = useState<RuleTrigger["type"]>(rule?.trigger.type ?? "manual");
  const [time, setTime] = useState(rule?.trigger.type === "daily" ? rule.trigger.time : "09:00");
  const [error, setError] = useState<AppError | null>(null);
  const [saving, setSaving] = useState(false);
  const destName = parts(dest).pop() ?? "";
  const saved = conditions.map(condSave);
  const ready = [!!name.trim(), saved.every(Boolean), act === "rename" ? !!pattern.trim() : !!folderId, true][step];
  const patch = (index: number, next: Partial<CondDraft>) => setConditions((all) => all.map((item, at) => at === index ? { ...item, ...next } : item));

  const save = async () => {
    setError(null);
    setSaving(true);
    try {
      const done = await api.rulesSave({ ...(rule?.id ? { id: rule.id } : {}), name: name.trim(), enabled: rule?.enabled ?? true, match, conditions: saved as RuleCondition[],
        action: act === "rename" ? { type: "rename", pattern } : { type: act, destFolderId: folderId, destination: parts(dest) },
        trigger: trigger === "daily" ? { type: "daily", time } : { type: trigger }, order: rule?.order ?? 0 });
      if (done.id) saveUsesExistingFolder(done.id, useExisting);
      onSaved(name.trim());
    } catch (e) {
      setError(toAppError(e));
      setSaving(false);
    }
  };
  const next = () => { if (!ready) return; if (step < 3) setStep(step + 1); else void save(); };

  return <form className="org-plan" aria-label={rule ? "Edit rule" : "New rule"} onSubmit={(e) => { e.preventDefault(); next(); }}>
    <button type="button" className="org-back" onClick={() => { if (step) setStep(step - 1); else onClose(); }}><ChevronLeft size={18} aria-hidden="true" /><span>Back</span></button>
    <PlanTitle key={step}>{STEPS[step][0]}</PlanTitle>
    <p className="org-sub">Step {step + 1} of 4. {STEPS[step][1]}</p>
    <div className="org-rows plan-rows org-form">
      {step === 0 && <label className="org-field"><b>Rule name</b><input type="text" aria-label="Rule name" autoFocus value={name} placeholder="Invoices to Finance" onChange={(e) => setName(e.target.value)} /></label>}
      {step === 1 && <>
        <label className="org-field"><b>Match</b><Pop aria-label="Match" value={match} onChange={(e) => setMatch(e.target.value as RuleMatch)}><option value="all">All of these</option><option value="any">Any of these</option></Pop></label>
        {conditions.map((item, index) => <div key={index} className="org-cond">
          <div className="org-field"><b>Look at</b>
            <Pop aria-label="Look at" value={item.type} onChange={(e) => patch(index, { type: e.target.value as CondType, value: "" })}>{Object.entries(COND).map(([key, { label }]) => <option key={key} value={key}>{label}</option>)}</Pop>
            {conditions.length > 1 && <button type="button" className="org-chev" aria-label="Remove this condition" onClick={() => setConditions((all) => all.filter((_, at) => at !== index))}><X size={18} aria-hidden="true" /></button>}</div>
          {item.type === "kind" ? <div className="scn-chips" role="group" aria-label="Types">{KINDS.map((kind) => {
            const values = item.value.split(", ").filter(Boolean);
            const on = values.includes(kind);
            return <button key={kind} type="button" className={cx("scn-chip", on && "on")} aria-pressed={on} onClick={() => patch(index, { value: (on ? values.filter((value) => value !== kind) : [...values, kind]).join(", ") })}>{CATEGORY_LABELS[kind]}</button>;
          })}</div>
            : <label className="org-field"><b>Value</b><input type="text" aria-label="Value" value={item.value} placeholder={COND[item.type].hint} onChange={(e) => patch(index, { value: e.target.value })} />
              {(item.type === "olderThan" || item.type === "largerThan") && <span className="org-unit">{COND[item.type].hint}</span>}</label>}
        </div>)}
        <button type="button" className="org-link" onClick={() => setConditions((all) => [...all, { type: "nameContains", value: "" }])}>Add Condition</button>
      </>}
      {step === 2 && <>
        <label className="org-field"><b>Action</b><Pop aria-label="Action" value={act} onChange={(e) => setAct(e.target.value as RuleAction["type"])}><option value="move">Move to</option><option value="copy">Copy to</option><option value="rename">Rename using</option></Pop></label>
        {act === "rename" ? <><label className="org-field"><b>Pattern</b><input type="text" aria-label="Pattern" value={pattern} placeholder="{date} {name}" onChange={(e) => setPattern(e.target.value)} /></label>
          <p className="org-fact">Use {"{name}"}, {"{date}"} (year-month-day), {"{n}"} (1, 2, 3) and {"{ext}"}. The extension stays when you leave {"{ext}"} out.</p></> : <>
          <label className="org-field"><b>Folder</b><Pop aria-label="Destination folder" value={folderId} onChange={(e) => {
            if (e.target.value !== ADD_FOLDER) { setFolderId(e.target.value); return; }
            api.foldersGrant({ title: "Choose a destination folder" }).then(({ folder }) => {
              if (!folder) return;
              setGranted((items) => [...items.filter((item) => item.id !== folder.id), folder]);
              setFolderId(folder.id);
            }).catch((err: unknown) => setError(toAppError(err)));
          }}>
            {!usable.some((f) => f.id === folderId) && <option value={folderId}>{folderId ? "Folder no longer available" : "Choose a folder…"}</option>}
            {usable.map((f) => <option key={f.id} value={f.id}>{f.displayName}</option>)}<option value={ADD_FOLDER}>Another folder…</option></Pop></label>
          <label className="org-field"><b>Folder inside it</b><input type="text" aria-label="Folder to move files into" value={dest} placeholder="Finance / Receipts" onChange={(e) => setDest(e.target.value)} /></label>
          {destName && <div className="org-field"><b>Use the folder if it’s already there<span>{useExisting ? "It is created when it isn’t" : `Otherwise each run makes a new one, like “${destName} (2)”`}</span></b>
            <button type="button" className={cx("toggle", useExisting && "on")} role="switch" aria-checked={useExisting} aria-label="Use the folder if it’s already there" onClick={() => setUseExisting(!useExisting)} /></div>}
          {destName && !useExisting && <p className="org-fact">Runs that start by themselves still use the existing folder.</p>}</>}
      </>}
      {step === 3 && <div role="radiogroup" aria-label="When to run">{([["manual", "Manually"], ["onChange", "When files change"], ["daily", "Daily at"]] as const).map(([value, label]) =>
        <div key={value} className="org-field"><label className="org-radio"><input type="radio" name="rule-trigger" checked={trigger === value} onChange={() => setTrigger(value)} /><b>{label}</b></label>
          {value === "daily" && <input type="time" aria-label="Time of day" value={time} disabled={trigger !== "daily"} onChange={(e) => setTime(e.target.value)} />}</div>)}</div>}
    </div>
    <div className="org-btns"><button type="submit" className="btn pri" disabled={!ready || saving}>{step < 3 ? "Next" : saving ? "Saving…" : "Save Rule"}</button><button type="button" className="btn" onClick={onClose}>Cancel</button></div>
    {step === 3 && trigger !== "manual" && <p className="org-fact">A run that starts by itself only suggests changes. You still review them here.</p>}
    {error && <p className="org-fact err" role="alert">{errorDetail(error, "field") === "trigger" ? "Enter a time like 09:00." : error.message}</p>}
  </form>;
}

/** What a run did in one folder. */
interface FolderResult { folder: string; text: string; state: "done" | "left" | "failed" | "waiting"; operationId?: string; moved?: boolean; left?: OperationItem[] }
interface RuleRun {
  rule: Rule;
  /** The rule previewed; a hidden copy when files go into a new folder. */
  ruleId: string;
  temp: boolean;
  folders: GrantedFolder[];
  index: number;
  results: FolderResult[];
  note?: string;
  finished?: boolean;
  /** Stopped by the user while files were moving. */
  stopped?: boolean;
}

export function LiveRules() {
  const { state, toast, go, requestShortcut } = useApp();
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [folders, setFolders] = useState<GrantedFolder[]>([]);
  const policy: ConflictPolicy = useConflictPolicy(state.page === "settings") ?? "keepBoth";
  const [editing, setEditing] = useState<Rule | "new" | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<RuleSuggestion[]>([]);
  const [reviewing, setReviewing] = useState<string | null>(null);
  const [lastRuns, setLastRuns] = useState<Record<string, string>>({});
  const [run, setRun] = useState<RuleRun | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const runRef = useRef<RuleRun | null>(null);
  runRef.current = run;
  const scanCache = useRef(new Map<string, string>());
  const advance = (result: FolderResult) => setRun((current) => current && !current.finished ? { ...current, index: current.index + 1, results: [...current.results, result] } : current);
  const flow = usePlanFlow((result) => {
    const current = runRef.current;
    if (!current || current.finished) {
      if (result.succeeded) setSuggestions((items) => items.filter((item) => item.planId !== reviewing));
      return;
    }
    const folder = current.folders[current.index].displayName;
    const behind = result.failed + result.skipped;
    const item: FolderResult = { folder, operationId: result.operationId, moved: result.succeeded > 0, text: result.detail || `${result.succeeded.toLocaleString()} done`,
      state: behind ? (result.succeeded ? "left" : "failed") : result.status === "completed" ? "done" : "left" };
    // Stop ends the whole run, not only this folder.
    if (result.status === "cancelled") void finishRun({ ...current, stopped: true, results: [...current.results, item] }); else advance(item);
    if (behind) readOutcome(result).then(({ left }) => setRun((now) => now && { ...now, results: now.results.map((item) => item.operationId === result.operationId ? { ...item, left } : item) })).catch(() => {});
  });
  const { setError } = flow;

  const reload = useCallback(async () => {
    const [list, granted] = await Promise.all([api.rulesList(), api.foldersList()]);
    setRules([...list].sort((a, b) => a.order - b.order));
    setFolders(granted);
    // History names a rule's runs exactly after the rule; a run into a new folder adds "→ folder".
    api.historyList({ kind: "rule", limit: 100 }).then((page) => {
      const runs: Record<string, string> = {};
      for (const rule of list) {
        const entry = page.items.find((item) => item.title === rule.name || item.title.startsWith(`${rule.name} → `));
        if (entry) runs[rule.name] = entry.finishedAt ?? entry.startedAt;
      }
      setLastRuns(runs);
    }).catch(() => setLastRuns({}));
  }, []);
  useEffect(() => {
    let active = true;
    reload().catch((e: unknown) => { if (active) setError(toAppError(e)); });
    return () => { active = false; };
  }, [reload, setError]);

  const suggestionsSupported = hasCommand(state.backend?.ping, "rules_suggestions");
  useEffect(() => {
    if (!suggestionsSupported) return;
    let active = true;
    api.rulesSuggestions().then((items) => { if (active) setSuggestions(items); })
      .catch((e: unknown) => { if (active) setError(toAppError(e)); });
    const off = onBackendEvent((event) => {
      if (event.name !== "rule://suggested") return;
      const now = new Date();
      const item: RuleSuggestion = { ...event.payload, createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 86_400_000).toISOString() };
      setSuggestions((items) => [...items.filter((existing) => existing.ruleId !== item.ruleId), item]);
    });
    return () => { active = false; off(); };
  }, [setError, suggestionsSupported]);

  const reviewSuggestion = (item: RuleSuggestion) => {
    setReviewing(item.planId);
    void flow.preview(async () => {
      const page = await api.planActions({ planId: item.planId, limit: 500 });
      return {
        planId: item.planId, kind: "rule", title: item.ruleName, actions: page.items, nextActionsCursor: page.nextCursor, actionCount: item.actionCount,
        conflictCount: page.items.filter((action) => action.conflict).length,
        totalBytes: page.items.reduce((total, action) => total + action.sizeBytes, 0),
        needsReplaceConfirmation: page.items.some((action) => action.conflict?.policy === "replace"),
        createdAt: item.createdAt, expiresAt: item.expiresAt,
      };
    });
  };

  const reorder = async (next: Rule[]) => {
    setRules(next);
    try {
      setRules([...await api.rulesReorder({ ids: next.map((rule) => rule.id!) })].sort((a, b) => a.order - b.order));
    } catch (e) {
      setError(toAppError(e));
      await reload().catch(() => {});
    }
  };
  /** Puts `rule` in the place of `target`. Hidden copies stay where they are in the full list. */
  const moveTo = (rule: Rule, target: Rule | undefined) => {
    if (!rules || !target || rule === target) return;
    const next = [...rules];
    const to = next.indexOf(target);
    next.splice(next.indexOf(rule), 1);
    next.splice(to, 0, rule);
    void reorder(next);
  };
  const dragged = useRef<Rule | null>(null);

  const toggle = async (rule: Rule) => {
    try { await api.rulesSave({ ...rule, enabled: !rule.enabled }); await reload(); } catch (e) { setError(toAppError(e)); }
  };
  const remove = async (rule: Rule) => {
    setDeleting(null);
    const before = rules ?? [];
    const existing = usesExistingFolder(rule.id);
    try {
      await api.rulesDelete({ id: rule.id! });
    } catch (e) {
      const failure = toAppError(e);
      // Already gone is fine; anything else means the rule is still there.
      if (failure.code !== "E_NOT_FOUND") { setError(failure); return; }
    }
    await reload().catch((e: unknown) => setError(toAppError(e)));
    toast(`Deleted ${rule.name}`, "Undo", () => {
      void (async () => {
        const { id: _, ...copy } = rule;
        const back = await api.rulesSave(copy);
        if (back.id) saveUsesExistingFolder(back.id, existing);
        const now = await api.rulesList();
        const order = before.map((item) => item === rule ? back : item);
        const ids = [...order.map((item) => item.id!).filter((id) => now.some((item) => item.id === id)), ...now.map((item) => item.id!).filter((id) => !order.some((item) => item.id === id))];
        await api.rulesReorder({ ids });
        await reload();
      })().catch((e: unknown) => setError(toAppError(e)));
    });
  };

  const scanOnce = async (folderId: string) => {
    const cached = scanCache.current.get(folderId);
    if (cached) return cached;
    const summary = await scanFolder(folderId);
    scanCache.current.set(folderId, summary.scanId);
    return summary.scanId;
  };
  /** Runs a rule over every available folder, one folder's preview at a time. */
  const startRun = async (rule: Rule) => {
    setError(null);
    flow.setPlan(null);
    setReviewing(null);
    scanCache.current.clear();
    setRunStatus("Getting ready…");
    try {
      const granted = (await api.foldersList()).filter((folder) => folder.available);
      if (!granted.length) throw { code: "E_INVALID_INPUT", message: "Allow a folder in Settings first.", retryable: false };
      let ruleId = rule.id!;
      let temp = false;
      let note: string | undefined;
      const action = rule.action;
      if (action.type !== "rename" && action.destination.length && !usesExistingFolder(rule.id)) {
        setRunStatus("Checking the destination folder…");
        const parent = action.destination.slice(0, -1);
        const base = action.destination[action.destination.length - 1];
        // Include hidden files so a folder holding only hidden files still counts as existing.
        const destination = await scanFolder(action.destFolderId, true);
        const existing = subfolderNames(await scanLocations(destination.scanId), parent);
        const name = uniqueFolderName(base, existing);
        if (name !== base) {
          // The backend always reuses an existing folder, so preview a hidden copy of the rule that targets the new name.
          const { id: _, order: __, ...copy } = rule;
          const saved = await api.rulesSave({ ...copy, order: 0, name: `${rule.name} → ${name}`, enabled: false, trigger: { type: "manual" }, action: { ...action, destination: [...parent, name] } });
          ruleId = saved.id!;
          temp = true;
          setHidden((previous) => new Set(previous).add(ruleId));
          note = `“${base}” already exists, so these files go into a new folder, “${name}”.`;
        }
      }
      setRun({ rule, ruleId, temp, folders: granted, index: 0, results: [], note });
    } catch (e) {
      setRunStatus(null);
      setError(toAppError(e));
    }
  };
  const finishRun = async (current: RuleRun) => {
    flow.close();
    setRunStatus(null);
    setRun({ ...current, finished: true, temp: false });
    if (current.temp) {
      await api.rulesDelete({ id: current.ruleId }).catch(() => {});
      setHidden((previous) => { const next = new Set(previous); next.delete(current.ruleId); return next; });
    }
    await reload().catch(() => {});
  };
  useEffect(() => {
    const current = run;
    if (!current || current.finished) return;
    if (current.index >= current.folders.length) { void finishRun(current); return; }
    const folder = current.folders[current.index];
    let active = true;
    setRunStatus(`Scanning ${folder.displayName}…`);
    void flow.preview(async () => {
      const scanId = await scanOnce(folder.id);
      if (active) setRunStatus("Preparing the preview…");
      return api.rulesPreview({ ruleId: current.ruleId, scanId, conflictPolicy: policy });
    });
    return () => { active = false; };
  }, [run?.ruleId, run?.index]);
  // Nothing to do in this folder: move on.
  useEffect(() => {
    if (run && !run.finished && flow.plan && flow.plan.actionCount === 0) advance({ folder: run.folders[run.index].displayName, state: "done", text: "Nothing to do" });
  }, [flow.plan?.planId]);
  // A hidden copy left behind (e.g. the screen closed mid-run) is removed.
  useEffect(() => () => {
    const current = runRef.current;
    if (current?.temp) void api.rulesDelete({ id: current.ruleId }).catch(() => {});
  }, []);

  if (rules === null) return <><OrganizeHead sub="Sort new files without lifting a finger" />{flow.error ? <PlanStatus flow={flow} /> : <Busy>Loading rules…</Busy>}</>;
  if (editing) return <RuleEditor rule={editing === "new" ? null : editing} folders={folders} onClose={() => setEditing(null)}
    onSaved={(name) => { setEditing(null); reload().catch((e: unknown) => setError(toAppError(e))); toast(`Saved ${name}`); }} />;

  if (run && !run.finished) {
    const folder = run.folders[run.index];
    const skip = () => { flow.close(); advance({ folder: folder.displayName, state: "waiting", text: "Skipped" }); };
    if (folder && flow.open) return <PlanScreen flow={flow} place={folder.displayName} onClose={() => { void finishRun(run); }}
      about={`${run.rule.name}, in ${folder.displayName}${run.folders.length > 1 ? `, folder ${run.index + 1} of ${run.folders.length}` : ""}`}
      extra={run.folders.length > 1 && <button type="button" className="btn" disabled={flow.busy} onClick={skip}>Skip This Folder</button>} />;
    return <section className="org-plan" aria-label="Running the rule">
      <PlanTitle>{`Running ${run.rule.name}`}</PlanTitle>
      <p className="org-sub">{folder ? `Folder ${run.index + 1} of ${run.folders.length}, ${folder.displayName}. You see a preview before anything changes` : "Finishing"}</p>
      {!flow.error && runStatus && <Busy className="op-wait">{runStatus}</Busy>}
      <PlanStatus flow={flow} />
      <div className="org-btns">{flow.error && <button type="button" className="btn" onClick={skip}>Skip This Folder</button>}<button type="button" className="btn" disabled={!!flow.operationId} onClick={() => { void finishRun(run); }}>Stop</button></div>
    </section>;
  }
  if (run) {
    const left = run.results.flatMap((result) => result.left ?? []);
    const missed = run.folders.slice(run.results.length);
    return <section className="org-plan" aria-label="Result">
      <PlanTitle>{run.stopped || missed.length ? "Stopped" : left.length ? "Ran, some files left" : "Rule finished"}</PlanTitle>
      <p className="org-sub">{run.rule.name}, {run.results.length} of {run.folders.length} {run.folders.length === 1 ? "folder" : "folders"} checked</p>
      <ul className="org-rows plan-rows">
        {run.results.map((result) => <li key={result.folder} className="plan-file"><PlanRing state={result.state} /><span className="org-row-text"><b>{result.folder}</b><span>{result.text}</span></span>
          {result.operationId && result.moved && <button type="button" className="btn sm" aria-label={`Undo in ${result.folder}`} onClick={() => requestShortcut("undoLatest", result.operationId)}>Undo</button>}</li>)}
        {left.map((item, index) => <li key={index} className="plan-file"><PlanRing state="left" /><span className="org-row-text"><b title={item.from}>{item.name}</b></span><span className="plan-reason">{leftReason(item.error)}</span></li>)}
        {missed.map((folder) => <li key={folder.id} className="plan-file"><PlanRing state="waiting" /><span className="org-row-text"><b>{folder.displayName}</b><span>Not checked</span></span></li>)}
      </ul>
      <div className="org-btns"><button type="button" className="btn pri" onClick={() => setRun(null)}>Done</button></div>
      {run.note && <p className="org-fact">{run.note}</p>}
    </section>;
  }
  if (flow.open) return <PlanScreen flow={flow} about={flow.plan?.title} />;

  const busy = flow.busy || !!runStatus;
  const shown = rules.filter((rule) => !hidden.has(rule.id!));
  const waiting = suggestions.filter((item) => Date.parse(item.expiresAt) > Date.now());
  return <>
    <OrganizeHead sub={shown.length ? `${shown.filter((rule) => rule.enabled).length} of ${shown.length} on. Earlier rules win` : "Sort new files without lifting a finger"} />
    <PlanStatus flow={flow} />
    {runStatus && <Busy className="op-wait">{runStatus}</Busy>}
    <ul className="org-rows org-rules">
      {waiting.map((item) => <li key={item.planId} className="plan-file"><PlanRing state="left" /><span className="org-row-text"><b>{item.ruleName}</b><span>{item.actionCount.toLocaleString()} {item.actionCount === 1 ? "file" : "files"} to look at</span></span>
        <button type="button" className="btn sm" aria-label={`Review ${item.ruleName}`} disabled={busy} onClick={() => reviewSuggestion(item)}>Review…</button></li>)}
      {!shown.length && <li className="org-none">No rules yet</li>}
      {shown.map((rule, index) => {
        const open = openId === rule.id;
        const Chevron = open ? ChevronUp : ChevronDown;
        return <li key={rule.id} className={cx("scn-row", !rule.enabled && "is-off")} draggable={!busy} onDragStart={() => { dragged.current = rule; }} onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); if (dragged.current) moveTo(dragged.current, rule); dragged.current = null; }}>
          <div className="scn-line">
            <span className="org-row-text"><b title={rule.name}>{rule.name}</b><span>{actText(rule.action, folders)}</span></span>
            <button type="button" className="btn sm" aria-label={`Run ${rule.name}`} disabled={busy || !rule.enabled} title={rule.enabled ? "Look through your folders and preview this rule" : "Turn the rule on to run it"} onClick={() => { void startRun(rule); }}>Run</button>
            <button type="button" className={cx("toggle", rule.enabled && "on")} role="switch" aria-checked={rule.enabled} aria-label={rule.name} disabled={busy} onClick={() => { void toggle(rule); }} />
            <button type="button" className="org-chev" aria-label={`Details for ${rule.name}`} aria-expanded={open} onClick={() => { setOpenId(open ? null : rule.id!); setDeleting(null); }}><Chevron size={18} aria-hidden="true" /></button>
          </div>
          {open && <div className="scn-more">
            <dl className="dup-details">
              <div><dt>Which files</dt><dd>{rule.conditions.map(condText).join(rule.match === "any" ? " or " : " and ")}</dd></div>
              <div><dt>Runs</dt><dd>{triggerText(rule.trigger)}</dd></div>
              <div><dt>Last run</dt><dd>{lastRuns[rule.name] ? new Date(lastRuns[rule.name]).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Not yet"}</dd></div>
            </dl>
            {deleting === rule.id ? <div className="org-btns" role="alertdialog" aria-label={`Delete ${rule.name}`}><span className="org-fact">Delete this rule? Files it moved stay where they are.</span>
              <button type="button" className="btn sm dan" onClick={() => { void remove(rule); }}>Delete Rule</button><button type="button" className="btn sm" autoFocus onClick={() => setDeleting(null)}>Cancel</button></div>
              : <div className="org-btns">
                <button type="button" className="btn sm" disabled={busy} onClick={() => setEditing(rule)}>Edit</button>
                <button type="button" className="btn sm" disabled={busy || index === 0} onClick={() => moveTo(rule, shown[index - 1])}>Move Up</button>
                <button type="button" className="btn sm" disabled={busy || index === shown.length - 1} onClick={() => moveTo(rule, shown[index + 1])}>Move Down</button>
                <button type="button" className="btn sm" disabled={busy} onClick={() => setDeleting(rule.id!)}>Delete…</button></div>}
          </div>}
        </li>;
      })}
    </ul>
    <div className="org-foot"><div className="org-btns"><button type="button" className="btn pri" disabled={busy} onClick={() => setEditing("new")}>{shown.length ? "New Rule" : "Create Your First Rule"}</button></div>
      <p className="org-fact">If a name exists, {policy === "skip" ? "the file is skipped" : policy === "replace" ? "you are asked before it is replaced" : "both files are kept"}. <button type="button" className="org-link" onClick={() => { requestSettingsSection("general"); go("settings"); }}>Change…</button></p></div>
  </>;
}
