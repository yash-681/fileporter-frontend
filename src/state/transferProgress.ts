// Progress of running transfers, kept outside React: it changes up to ten times a second, and only the small parts that
// show it should redraw, not every screen that uses sharing.
import { useCallback, useSyncExternalStore } from "react";
import type { TransferProgress } from "@bindings/TransferProgress";

const latest = new Map<string, TransferProgress>();
const listeners = new Set<() => void>();

export function setTransferProgress(progress: TransferProgress): void {
  latest.set(progress.transferId, progress);
  listeners.forEach((fn) => fn());
}
export function clearTransferProgress(transferId: string): void {
  if (latest.delete(transferId)) listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
/** The newest progress of one transfer, or undefined until the backend reports any. */
export function useTransferProgress(transferId: string | null): TransferProgress | undefined {
  const get = useCallback(() => transferId ? latest.get(transferId) : undefined, [transferId]);
  return useSyncExternalStore(subscribe, get);
}
