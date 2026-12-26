// "Setting things up for you": the first screen of a new installation, and shortly after an update on a Mac, in place
// of the app until it is ready.
import { useEffect, useRef, useState } from "react";
import { toAppError } from "../../backend/call";
import { useApp } from "../../state/AppContext";
import { Ring } from "../clean/Ring";
import { beginSetup, continueWithout, openFullDiskAccess, restartApp, useSetup, type SetupStep } from "./setup";
import "../../styles/design-setup.css";

export function SetupScreen() {
  const { state, toast } = useApp();
  const setup = useSetup();
  const ping = state.backend?.ping;
  const [error, setError] = useState<string | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ping) void beginSetup(ping, toast); }, [ping]);
  useEffect(() => { if (setup.asking === "fullDisk" || setup.asking === "restart") action.current?.focus({ preventScroll: true }); }, [setup.asking]);

  if (state.backendError) return <main className="setup">
    <h1>FilePorter couldn’t start</h1>
    <p className="setup-sub" role="alert">{state.backendError}</p>
    <div className="setup-actions"><button type="button" className="btn pri" onClick={() => window.location.reload()}>Restart FilePorter</button></div>
  </main>;

  const names: Record<SetupStep, string> = {
    data: "Opening your saved data", access: "Getting access to your files", sharing: "Getting file sharing ready", scan: "Starting the first scan",
  };
  const says = {
    keychain: "macOS may be asking to use your keychain, where FilePorter keeps the key for sharing files. Choose Always Allow.",
    fullDisk: setup.opened
      ? "In System Settings, turn on FilePorter. When macOS asks, choose Quit & Reopen: setup carries on from here."
      : setup.why === "update" ? "After an update, macOS forgets that FilePorter may look through your files. Turn it on again in System Settings."
      : "To look through all your files, FilePorter needs Full Disk Access. You turn it on in System Settings.",
    restart: "Full Disk Access is on. FilePorter has to restart once to use it: choose Quit & Reopen, or restart it here. Setup carries on by itself.",
    folders: "macOS asks about each of your folders. Choose Allow for the ones you want scanned.",
  };
  const run = (work: () => Promise<unknown>) => { setError(null); work().catch((e: unknown) => setError(toAppError(e).message)); };
  const update = setup.why === "update";

  return <main className="setup">
    <h1>{update ? `Updated to ${ping?.appVersion ?? "the new version"}` : "Setting things up for you"}</h1>
    <p className="setup-sub" role="status">{setup.asking ? says[setup.asking] : update ? "Checking that everything still works. This takes a moment." : "This happens once. FilePorter only looks at your files. Nothing is removed until you say so."}</p>
    <ul className="clean-lines" aria-label="Setup steps">{setup.steps.map((step) => {
      const ended = setup.ended[step], now = !ended && setup.at === step;
      return <li key={step} className={ended || now ? undefined : "setup-later"} aria-current={now ? "step" : undefined}>
        <Ring state={ended === "done" ? "done" : ended ? "neutral" : now ? "working" : "waiting"} />
        <span className="review-cleanname"><b>{names[step]}</b></span>
        <span className="setup-state">{ended === "done" ? <span className="sr">Done</span> : ended ? (step === "access" ? "Partly" : "Skipped") : now && setup.asking ? <b>Waiting for you</b> : null}</span>
      </li>;
    })}</ul>
    {setup.asking === "fullDisk" && <div className="setup-actions">
      <button type="button" ref={action} className="btn pri" onClick={() => run(openFullDiskAccess)}>Open System Settings</button>
      <button type="button" className="btn" onClick={continueWithout}>Continue Without It</button>
    </div>}
    {setup.asking === "restart" && <div className="setup-actions">
      <button type="button" ref={action} className="btn pri" onClick={() => run(restartApp)}>Restart FilePorter</button>
    </div>}
    {error && <p className="setup-sub" role="alert">{error}</p>}
  </main>;
}
