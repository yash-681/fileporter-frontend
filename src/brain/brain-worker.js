/* The brain in its own thread, so nothing it does can hold up the interface, and the interface can't hold it up. */
import './worker-shim.js';
import './brain-data.js';
import './brain-scenes.js';

let fx, host;
const setSize = ({ w, h, dpr }) => { host.offsetWidth = w; host.offsetHeight = h; self.devicePixelRatio = dpr; };
const on = {
  init({ canvas, size, pad, state, env }) {
    canvas.style = {}; canvas.remove = () => {};
    host = { canvas, dataset: { pad: pad.join(',') }, appendChild() {} };
    Object.assign(self.env, env); setSize(size);
    fx = new self.FPScenes(host); fx.set(state, true);
    postMessage({ type: 'ready' });
  },
  set({ state, instant }) { fx.set(state, instant); },
  redrawApps() { fx.gl8 = []; },
  size({ size }) { const sharper = size.dpr !== self.devicePixelRatio; setSize(size); if (sharper) fx.q = Math.min(2, fx.dpr()); fx.size(); fx.draw(); },
  pad({ pad }) { fx.pad = pad; fx.size(); fx.draw(); },
  run({ on }) { fx.run(on); },
  env({ env }) { Object.assign(self.env, env); },
  pointer({ x, y }) { fx.pointer(x, y); },
  away() { fx.away(); },
  pulse({ x, y }) { fx.pulse(x, y); },
  /* for performance checks: time between frames over the last few seconds */
  frames() { const a = fx.log || []; fx.log = []; postMessage({ type: 'frames', gaps: a, q: fx.q }); },
};
self.onmessage = (e) => {
  try { on[e.data.type](e.data); }
  catch (error) { if (e.data.type === 'init') postMessage({ type: 'failed', message: String(error) }); else throw error; }
};
