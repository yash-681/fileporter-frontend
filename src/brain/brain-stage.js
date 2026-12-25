/* Loads the FilePorter brain and star field into one element.
   It runs in a worker where the system allows that, and on the page itself where it doesn't.
   Needs: npm i three@0.149.0 (pinned; the scene was built and tested on this version). */
const CSS = 'position:absolute;inset:0;display:block;width:100%;height:100%';
const list = (p) => [p.top, p.right, p.bottom, p.left];

/* Both engines answer the same few calls: set, redrawApps, pad, run, pointer, away, pulse, end. */
async function inWorker(host, pad, state) {
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined' || !HTMLCanvasElement.prototype.transferControlToOffscreen) throw new Error('no worker canvas');
  const canvas = document.createElement('canvas'); canvas.style.cssText = CSS; host.appendChild(canvas);
  const worker = new Worker(new URL('./brain-worker.js', import.meta.url), { type: 'module' });
  const send = (type, data) => worker.postMessage({ type, ...data });
  const size = () => ({ w: host.offsetWidth || 1, h: host.offsetHeight || 1, dpr: window.devicePixelRatio || 1 });
  const calm = matchMedia('(prefers-reduced-motion: reduce)'), env = () => ({ focused: document.hasFocus(), calm: calm.matches });
  try {
    await new Promise((ok, no) => {
      worker.onmessage = (e) => (e.data.type === 'ready' ? ok() : no(new Error(e.data.message)));
      worker.onerror = (e) => no(new Error(e.message || 'the worker did not start'));
      const off = canvas.transferControlToOffscreen();
      worker.postMessage({ type: 'init', canvas: off, size: size(), pad, state, env: env() }, [off]);
    });
  } catch (e) { worker.terminate(); canvas.remove(); throw e; }
  worker.onmessage = null; worker.onerror = (e) => console.warn('3D brain:', e.message);
  const resized = () => send('size', { size: size() }), mood = () => send('env', { env: env() });
  const ro = new ResizeObserver(resized); ro.observe(host);
  window.addEventListener('focus', mood); window.addEventListener('blur', mood); calm.addEventListener('change', mood);
  return {
    worker,
    set: (next, instant) => send('set', { state: next, instant }), redrawApps: () => send('redrawApps'), pad: (p) => send('pad', { pad: p }), run: (on) => send('run', { on }),
    pointer: (x, y) => send('pointer', { x, y }), away: () => send('away'), pulse: (x, y) => send('pulse', { x, y }),
    end() { ro.disconnect(); window.removeEventListener('focus', mood); window.removeEventListener('blur', mood); calm.removeEventListener('change', mood); worker.terminate(); canvas.remove(); }
  };
}

async function onPage(host, pad, state) {
  window.THREE = window.THREE || await import('three');
  await import('./brain-data.js');   // sets window.FPBrain
  await import('./brain-scenes.js'); // sets window.FPScenes
  host.dataset.pad = pad.join(',');
  const fx = new window.FPScenes(host); fx.set(state, true);
  return { set: (next, instant) => fx.set(next, instant), redrawApps: () => { fx.gl8 = []; }, pad: (p) => { fx.pad = p; fx.size(); fx.draw(); }, run: (on) => fx.run(on), pointer: (x, y) => fx.pointer(x, y), away: () => fx.away(), pulse: (x, y) => fx.pulse(x, y), end: () => fx.end() };
}

/* host: an empty element that fills the whole window behind the interface.
   pad: the part of the window the text covers, in px, so the brain is centred in the rest. */
export async function createBrainStage(host, { pad = { top: 64, right: 0, bottom: 24, left: 540 }, state } = {}) {
  let fx;
  try { fx = await inWorker(host, list(pad), state); }
  catch (e) { console.info('3D brain runs on the page:', e.message); fx = await onPage(host, list(pad), state); }
  let apps = state.apps.list.map((a) => a.name).join('|'), at = null, queued = 0;
  const spot = (x, y) => { const r = host.getBoundingClientRect(); return [(x - r.left) / r.width * 2 - 1, (y - r.top) / r.height * 2 - 1]; };
  fx.run(true);
  return {
    /* tell it what is true now; it animates to match. Safe to call on every progress event */
    update(next, { instant = false } = {}) {
      const names = next.apps.list.map((a) => a.name).join('|');
      if (names !== apps) { apps = names; fx.redrawApps(); } // redraw the app letters when the five apps change
      fx.set(next, instant);
    },
    /* the text beside the brain changed width, for example after zooming */
    pad(p) { fx.pad(list(p)); },
    start() { fx.run(true); },
    stop() { fx.run(false); },
    /* clientX/clientY of the pointer while it is over the open sky; sent once per frame at most */
    pointerMove(x, y) { at = [x, y]; if (!queued) queued = requestAnimationFrame(() => { queued = 0; if (at) fx.pointer(...spot(...at)); }); },
    /* the pointer left the window or moved over text, a button or the Settings window */
    pointerLeave() { if (at === null) return; at = null; fx.away(); },
    /* a ripple through the stars; with no point it starts at the brain */
    ripple(x, y) { if (x === undefined) fx.pulse(); else fx.pulse(...spot(x, y)); },
    destroy() { cancelAnimationFrame(queued); fx.end(); },
    worker: fx.worker
  };
}
