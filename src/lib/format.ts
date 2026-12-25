import type { FileItem, PathMode, Platform } from "../types";

/** Decimal units. GB always has one decimal, MB only below 10. */
export function fmt(b: number): string {
  if (b < 1e3) return b + " B";
  if (b < 999_500) return (b / 1e3).toFixed(0) + " KB";
  if (b < 999_500_000) return (b / 1e6).toFixed(b < 9_950_000 ? 1 : 0) + " MB";
  if (b < 999_950_000_000) return (b / 1e9).toFixed(1) + " GB";
  return (b / 1e12).toFixed(1) + " TB";
}

export function formatPath(plat: Platform, mode: PathMode, dir: string[], name: string): string {
  const user = "yashwant";
  const parts = [...dir, name].filter(Boolean);
  if (mode === "friendly") return parts.join(" › ");
  const sep = plat === "win" ? "\\" : "/";
  const root = plat === "win" ? "C:\\Users\\" + user : "/Users/" + user;
  const full = root + sep + parts.join(sep);
  if (mode === "full") return full;
  return "…" + sep + parts.slice(name ? -2 : -1).join(sep);
}

/** Groups files by checksum; only groups with more than one copy are duplicates. */
export function dupGroups(files: FileItem[]): FileItem[][] {
  const m: Record<string, FileItem[]> = {};
  files.forEach((x) => (m[x.hash] = m[x.hash] || []).push(x));
  return Object.values(m).filter((g) => g.length > 1);
}

/** Copies other than the first in each group are suggested for removal unless the user changed them. */
export const isDupSelected = (sel: Record<number, boolean>, id: number, index: number) => sel[id] ?? index > 0;

export const sum = (items: { size: number }[]) => items.reduce((a, b) => a + b.size, 0);

export const binName = (plat: Platform) => (plat === "mac" ? "Trash" : "Recycle Bin");
export const fileManager = (plat: Platform) => (plat === "mac" ? "Finder" : "Explorer");
export const modKey = (plat: Platform) => (plat === "mac" ? "⌘" : "Ctrl");
