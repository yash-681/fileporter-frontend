import { useId, useState } from "react";
import { activateLicence } from "../backend/licence";
import { toAppError } from "../backend/call";

/** The box for a licence key and its button, in the unlock window and in Settings. */
export function LicenceKey({ label, onDone }: { label: string; onDone?: () => void }) {
  const id = useId();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const unlock = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try { await activateLicence(key); setKey(""); onDone?.(); }
    catch (e) { setProblem(toAppError(e).message); }
    finally { setBusy(false); }
  };
  return (
    <form className="licence-key" onSubmit={(event) => { event.preventDefault(); void unlock(); }}>
      <label htmlFor={id}>{label}</label>
      <div>
        <input id={id} type="text" value={key} placeholder="Licence key" spellCheck={false} autoComplete="off" autoCapitalize="off" disabled={busy}
          aria-invalid={!!problem} aria-describedby={problem ? `${id}-problem` : undefined} onChange={(event) => { setKey(event.target.value); setProblem(null); }} />
        <button type="submit" className="btn" disabled={busy || !key.trim()}>{busy ? "Checking…" : "Unlock"}</button>
      </div>
      {problem && <p id={`${id}-problem`} className="licence-problem" role="alert">{problem}</p>}
    </form>
  );
}
