// What the brain shows is told by the pages: each one feeds its own block with real numbers, and BrainHost draws the
// block of the tab on show. Anything not fed keeps its resting value, so the brain never claims something untrue.
import { useEffect } from "react";
import type { BrainState } from "./brain-stage";

export type BrainBlocks = Omit<BrainState, "scene">;

const TILE = { name: "", size: "", tint: "#7b7e88", mono: "", busy: false };
const resting = (): BrainBlocks => ({
  clean: { live: false, p: 0, sel: 0 },
  apps: { list: Array.from({ length: 5 }, () => ({ ...TILE })), sel: [false, false, false, false, false], off: [0, 0, 0, 0, 0] },
  org: { live: false, n: 0 },
  send: { live: false, p: 0, dest: "mac" },
  hist: { acts: ["done", "done", "done"], at: -1, undone: 0, text: "", sub: "" },
});

let blocks = resting();
const listeners = new Set<() => void>();
export const brainBlocks = () => blocks;
export function onBrainFeed(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }

/** Replaces one block. Cheap to call on every progress event: an unchanged block is ignored and nothing re-renders. */
export function feedBrain<K extends keyof BrainBlocks>(block: K, value: BrainBlocks[K]): void {
  if (JSON.stringify(blocks[block]) === JSON.stringify(value)) return;
  blocks = { ...blocks, [block]: value };
  listeners.forEach((fn) => fn());
}

/** Feeds a block from a component. Pass null while there is nothing true to say yet: the last value stays. */
export function useBrainFeed<K extends keyof BrainBlocks>(block: K, value: BrainBlocks[K] | null): void {
  const key = value && JSON.stringify(value);
  useEffect(() => { if (key) feedBrain(block, JSON.parse(key) as BrainBlocks[K]); }, [block, key]);
}

/** Pads or cuts a list of apps to the five the brain can show. */
export const fiveApps = (list: BrainBlocks["apps"]["list"]): BrainBlocks["apps"]["list"] =>
  Array.from({ length: 5 }, (_, i) => list[i] ?? { ...TILE });
