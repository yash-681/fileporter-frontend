// Clean's block of the 3D brain: how much junk is ticked at rest, and the share finished while a clean-up runs.
import { feedBrain } from "../../brain/feed";

let rest = { p: 0, sel: 0 };
let running: number | null = null;
const push = () => feedBrain("clean", running === null ? { live: false, ...rest } : { live: true, p: running, sel: rest.sel });

/** `found` items are left to clean, `ticked` of them are selected. */
export function brainAtRest(found: number, ticked: number) {
  rest = { p: found ? 0 : 1, sel: found ? ticked / found : 0 };
  push();
}

/** Share finished of the running clean-up (0 to 1), or null once it is over. */
export function brainRunning(share: number | null) {
  running = share;
  push();
}
