// A new installation's hello, then "Setting things up for you", in place of the app until it is ready. After an update on
// a Mac only the second one shows, shortly.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { toAppError } from "../../backend/call";
import { useApp } from "../../state/AppContext";
import { Ring } from "../clean/Ring";
import { beginSetup, continueWithout, keepName, leaveWelcome, openFullDiskAccess, restartApp, typedName, useSetup, type SetupStep } from "./setup";
import "../../styles/design-setup.css";

/** The very first question. The answer greets the user and names this computer. */
function AskName({ onNext }: { onNext: (name: string) => void }) {
  const [name, setName] = useState(typedName);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  const next = (event: FormEvent) => { event.preventDefault(); if (name.trim()) onNext(name.trim()); };
  return <main className="setup setup-hello">
    <h1><label htmlFor="setup-name">What should we call you?</label></h1>
    <form className="setup-name" onSubmit={next}>
      <input ref={field} id="setup-name" type="text" value={name} maxLength={63} placeholder="Your name" autoComplete="off" spellCheck={false}
        aria-describedby="setup-name-note" onChange={(event) => setName(event.target.value)} />
      <div className="setup-actions">
        <button type="submit" className="btn pri" disabled={!name.trim()}>Continue</button>
        <button type="button" className="btn" onClick={() => onNext("")}>Skip</button>
      </div>
    </form>
    <p className="setup-next" id="setup-name-note">Your other computers see this one by that name when you share files. You can change it in Settings.</p>
  </main>;
}

/** Nothing is read or asked for until the user goes on. */
function Welcome() {
  const [name, setName] = useState<string | null>(null);
  return name === null ? <AskName onNext={(typed) => { keepName(typed); setName(typed); }} /> : <Hello name={name} />;
}

function Hello({ name }: { name: string }) {
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => { go.current?.focus({ preventScroll: true }); }, []);
  return <main className="setup setup-hello">
    <h1><span className="hello-hi" data-size={name.length > 12 ? "small" : name.length > 6 ? "medium" : undefined}>{name ? `Hi ${name},` : "Hi."}</span> <span className="hello-name">{name ? "welcome" : "Welcome"} to FilePorter</span></h1>
    <p className="setup-sub">Free up space, keep your folders in order, and send files between your computers.</p>
    <div className="setup-actions"><button type="button" ref={go} className="btn pri clean-xl" onClick={leaveWelcome}>Get Started</button></div>
    <p className="setup-next">Next, a short setup asks for access to your files. Nothing is scanned until you start it.</p>
  </main>;
}

export function SetupScreen() {
  const { state } = useApp();
  const setup = useSetup();
  const ping = state.backend?.ping;
  const [error, setError] = useState<string | null>(null);
  const action = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ping && !setup.welcome) void beginSetup(ping); }, [ping, setup.welcome]);
  useEffect(() => { if (setup.asking === "fullDisk" || setup.asking === "restart") action.current?.focus({ preventScroll: true }); }, [setup.asking]);

  if (state.backendError) return <main className="setup">
    <h1>FilePorter couldn’t start</h1>
    <p className="setup-sub" role="alert">{state.backendError}</p>
    <div className="setup-actions"><button type="button" className="btn pri" onClick={() => window.location.reload()}>Restart FilePorter</button></div>
  </main>;

  if (setup.welcome) return <Welcome />;

  const names: Record<SetupStep, string> = {
    data: "Opening your saved data", access: "Getting access to your files", sharing: "Getting file sharing ready",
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
