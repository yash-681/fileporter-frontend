// Which allowed folders the user left out of the scan ("What to scan"). Remembered, so Scan Again follows the same choice.
const KEY = "fileporter:scan-skip";

export function skippedFolders(): ReadonlySet<string> {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []);
  } catch { return new Set(); }
}

export function saveSkippedFolders(ids: Iterable<string>) {
  try { localStorage.setItem(KEY, JSON.stringify([...ids])); } catch { /* private mode or full: every folder is scanned next time */ }
}
