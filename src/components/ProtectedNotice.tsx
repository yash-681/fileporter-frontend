import type { AppError } from "@bindings/AppError";
import { useApp } from "../state/AppContext";
import { requestSettingsSection } from "./settings/nav";

export const isAllProtected = (error: { code: string } | null | undefined) => error?.code === "E_PATH_NOT_ALLOWED";

/** Opens Settings on the Protected folders section. */
export function useOpenProtected() {
  const { go } = useApp();
  return () => { requestSettingsSection("folders"); go("settings"); };
}

export function OpenProtectedButton({ label = "Open protected list" }: { label?: string }) {
  const open = useOpenProtected();
  return <button type="button" className="btn sm" onClick={open}>{label}</button>;
}

/** Friendly replacement for the raw E_PATH_NOT_ALLOWED error. */
export function ProtectedNotice({ className = "banner info", error }: { className?: string; error?: AppError | null }) {
  void error;
  return <div className={className} role="status">Everything you picked is protected, so nothing was changed. <OpenProtectedButton /></div>;
}

/** One-line note for a plan summary when some items were skipped because they are protected. */
export function ProtectedSkipNote({ count, className = "plan-note" }: { count?: number; className?: string }) {
  const open = useOpenProtected();
  if (!count || count <= 0) return null;
  return <p className={className}>{count.toLocaleString()} {count === 1 ? "item" : "items"} skipped because you protected them. <button type="button" className="clean-link" onClick={open}>Open protected list</button></p>;
}
