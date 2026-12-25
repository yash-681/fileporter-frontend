/* Runs first in the brain's worker: the few browser objects brain-scenes.js expects, which a worker doesn't have. */
import * as THREE from 'three';
self.window = self;
self.THREE = THREE;
self.env = { focused: true, calm: false };
self.document = { createElement: () => new OffscreenCanvas(1, 1), hasFocus: () => self.env.focused };
self.matchMedia = () => ({ get matches() { return self.env.calm; } });
self.ResizeObserver = class { observe() {} disconnect() {} }; // the page sends its size instead
