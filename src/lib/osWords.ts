// Words and path spelling that differ between Mac and Windows, for text that is written outside a component.

export const onWindows = () => /Windows/i.test(navigator.userAgent);

/** The button that ends the system's folder picker. */
export const pickerButton = () => onWindows() ? "Select Folder" : "Open";

/** How the system asks before system-wide junk goes. A Mac wants the password; Windows shows its permission window. */
export const SYSTEM_ASKS = onWindows()
  ? { short: "Windows asks for permission", first: "Windows asks for your permission first", closed: "You closed the permission request",
    title: "System-wide junk needs your permission.", once: "Windows asks you once.", also: "Windows asks for your permission" }
  : { short: "Asks for your password", first: "Your computer asks for your password first", closed: "You closed the password request",
    title: "System-wide junk needs your computer password.", once: "You’ll be asked once.", also: "asks for your password" };

/** The last two parts of a path: "Downloads › file" or, shortened, "…/Downloads/file" ("…\Downloads\file" on Windows). */
export function lastParts(path: string, mode: "friendly" | "short"): string {
  const parts = path.split(/[\\/]/).filter(Boolean).slice(-2);
  if (mode === "friendly") return parts.join(" › ");
  const slash = path.includes("\\") && !path.startsWith("/") ? "\\" : "/";
  return `…${slash}${parts.join(slash)}`;
}
