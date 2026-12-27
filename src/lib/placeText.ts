import { useCallback } from "react";
import { tilde } from "../components/organize/planText";
import { useApp } from "../state/AppContext";
import { lastParts } from "./osWords";

/** A folder's path the way Settings → Appearance → "Show file locations as" says. */
export function usePlaceText(): (folder: string) => string {
  const { state: { pathMode } } = useApp();
  return useCallback((folder: string) => {
    if (pathMode === "full" || !folder) return folder;
    // The home folder itself is "Home", not the user's name.
    const home = tilde(folder);
    if (home === "~") return pathMode === "friendly" ? "Home" : "~";
    if (pathMode === "friendly") return home.replace(/^~[\\/]/, "").split(/[\\/]/).filter(Boolean).slice(-2).join(" › ");
    return lastParts(home.startsWith("~") && home.split(/[\\/]/).length <= 2 ? home : folder, "short").replace(/^…[\\/]~/, "~");
  }, [pathMode]);
}
