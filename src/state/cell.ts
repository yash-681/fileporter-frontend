import { useSyncExternalStore } from "react";

/** One value outside React: only the components that read it re-render when it changes. */
export interface Cell<T> { get: () => T; set: (next: T | ((previous: T) => T)) => void; subscribe: (listener: () => void) => () => void }

export function createCell<T>(value: T): Cell<T> {
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      const changed = typeof next === "function" ? (next as (previous: T) => T)(value) : next;
      if (Object.is(changed, value)) return;
      value = changed;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

export const useCell = <T,>(cell: Cell<T>): T => useSyncExternalStore(cell.subscribe, cell.get);
