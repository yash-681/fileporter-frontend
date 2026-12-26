// "Setting things up for you": the first screen of a new installation, in place of the app until it is ready.
import { useEffect, useRef, useState } from "react";
import { toAppError } from "../../backend/call";
import { useApp } from "../../state/AppContext";
import { Ring } from "../clean/Ring";
import { SETUP_STEPS, beginSetup, continueWithout, openFullDiskAccess, useSetup, type SetupStep } from "./setup";
import "../../styles/design-setup.css";

export function SetupScreen() {
  const { state, toast } = useApp();
  const setup = useSetup();
  const ping = state.backend?.ping;
  const trash = state.backend?.capabilities.trashLabel ?? "Trash";
  const [error, setError] = useState<string | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ping) void beginSetup(ping, trash, toast); }, [ping]);
  useEffect(() => { if (setup.asking === "fullDisk") action.current?.focus({ preventScroll: true }); }, [setup.asking]);

  if (state.backendError) return <main className="setup">
    <h1>FilePorter couldn’t start</h1>
    <p className="setup-sub" role="alert">{state.backendError}</p>
    <div className="setup-actions"><button type="button" className="btn pri" onClick={() => window.location.reload()}>Restart FilePorter</button></div>
  </main>;

  const names: Record<SetupStep, string> = {
    data: "Opening your saved data", sharing: "Getting file sharing ready", access: "Getting access to your files", scan: "Starting the first scan",
  };
  const says = {
    keychain: "macOS may be asking to use your keychain, where FilePorter keeps the key for sharing files. Choose Always Allow.",
    fullDisk: setup.opened
      ? "In System Settings, turn on FilePorter. If macOS asks to quit and reopen it, that’s fine: setup carries on from here."
      : "To look through all your files, FilePorter needs Full Disk Access. You turn it on in System Settings.",
    folders: "macOS asks about each of your folders. Choose Allow for the ones you want scanned.",
    apps: "macOS may ask about data from other apps. FilePorter measures what they leave behind.",
  };
  const open = () => { setError(null); openFullDiskAccess().catch((e: unknown) => setError(toAppError(e).message)); };

  return <main className="setup">
    <h1>Setting things up for you</h1>
    <p className="setup-sub" role="status">{setup.asking ? says[setup.asking] : "This happens once. FilePorter only looks at your files. Nothing is removed until you say so."}</p>
    <ul className="clean-lines" aria-label="Setup steps">{SETUP_STEPS.map((step) => {
      const ended = setup.ended[step], now = !ended && setup.at === step;
      return <li key={step} className={ended || now ? undefined : "setup-later"} aria-current={now ? "step" : undefined}>
        <Ring state={ended === "done" ? "done" : ended ? "neutral" : now ? "working" : "waiting"} />
        <span className="review-cleanname"><b>{names[step]}</b></span>
        <span className="setup-state">{ended === "done" ? <span className="sr">Done</span> : ended ? (step === "access" ? "Partly" : "Skipped") : now && setup.asking ? <b>Waiting for you</b> : null}</span>
      </li>;
    })}</ul>
    {setup.asking === "fullDisk" && <div className="setup-actions">
      <button type="button" ref={action} className="btn pri" onClick={open}>Open System Settings</button>
      <button type="button" className="btn" onClick={continueWithout}>Continue Without It</button>
    </div>}
    {error && <p className="setup-sub" role="alert">{error}</p>}
  </main>;
}
