export type SceneName = 'clean' | 'apps' | 'org' | 'send' | 'hist';
export type ActivityStatus = 'done' | 'partial' | 'failed' | 'undone' | 'stopped';

/** Always pass every block. Only the block that matches `scene` is shown. */
export interface BrainState {
  scene: SceneName;
  clean: {
    /** a clean-up is running right now */
    live: boolean;
    /** 0 = full of junk, 1 = clean. During a job this is the share finished */
    p: number;
    /** 0 to 1, share of found items that are ticked. The rest show red */
    sel: number;
  };
  apps: {
    /** exactly five; `mono` is the letter drawn, `tint` a hex colour */
    list: { name: string; size: string; tint: string; mono: string; busy: boolean }[];
    /** ticked apps lift out of the brain, same order as `list` */
    sel: boolean[];
    /** 0 to 1 while that app is being removed, 1 once it is gone */
    off: number[];
  };
  /** n = files sorted, scaled to 0 to 40. bad = the last three stay loose */
  org: { live: boolean; n: number; bad?: boolean };
  /** p = 0 to 1, share sent. ok = the last transfer finished */
  send: { live: boolean; p: number; ok?: boolean; dest: 'mac' | 'pc' };
  hist: {
    /** newest first; between three and nine are drawn, one slice each */
    acts: ActivityStatus[];
    /** index of the opened entry, -1 for none */
    at: number;
    /** how many entries are undone; the slice flips when this goes up */
    undone: number;
    text: string; sub: string;
  };
}

export interface BrainStage {
  update(state: BrainState, opts?: { instant?: boolean }): void;
  /** the text beside the brain changed width, for example after zooming */
  pad(p: { top: number; right: number; bottom: number; left: number }): void;
  start(): void;
  stop(): void;
  pointerMove(clientX: number, clientY: number): void;
  pointerLeave(): void;
  ripple(clientX?: number, clientY?: number): void;
  destroy(): void;
  /** present when the brain runs in its own thread */
  worker?: Worker;
}

export function createBrainStage(
  host: HTMLElement,
  options?: { pad?: { top: number; right: number; bottom: number; left: number }; state?: BrainState }
): Promise<BrainStage>;
