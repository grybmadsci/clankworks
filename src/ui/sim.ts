import { playSound, unlockAudio } from '../game/audio';
import type { FromWorker, GameCall, GamePatch, HudState, InputMsg, LoadStage, ToWorker } from '../worker/protocol';

/**
 * The page's side of the game worker (see worker/sim.worker): the latest HUD state it sent, and
 * how to talk back to it. HUD actions go through `call` and `set`; `set` also updates the local
 * state straight away, so the HUD doesn't show the old value until the next frame's state arrives.
 */
export const sim = {
  worker: null as Worker | null,
  state: null as HudState | null,
  /** The pointer, in CSS px (for cards that follow it). */
  pointer: { x: 0, y: 0 },
  send(m: ToWorker) { this.worker?.postMessage(m); },
  call(method: GameCall, ...args: unknown[]) { this.send({ type: 'call', method, args }); },
  set(patch: GamePatch) {
    if (this.state) Object.assign(this.state, patch);
    this.send({ type: 'set', patch });
  },
  goto(x: number, y: number) { this.send({ type: 'goto', x, y }); },
};

declare global {
  interface Window { __sim?: (src: string, arg?: unknown) => Promise<unknown> }
}

/**
 * Start the game worker drawing on `canvas`. `onStage` hears loading progress, `onError` any
 * failure. Returns a function that stops forwarding input (the worker itself lives on).
 */
export function startSim(canvas: HTMLCanvasElement, onStage: (stage: LoadStage, progress?: number) => void, onError: (message: string) => void) {
  const worker = new Worker(new URL('../worker/sim.worker.ts', import.meta.url), { type: 'module' });
  sim.worker = worker;
  const evals = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let nextEval = 1;
  // Test hook: run a function in the worker, where the game lives (see protocol's 'eval').
  window.__sim = (src, arg) => new Promise((resolve, reject) => {
    const id = nextEval++;
    evals.set(id, { resolve, reject });
    sim.send({ type: 'eval', id, src, arg });
  });
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const m = e.data;
    switch (m.type) {
      case 'state': sim.state = m.state; return;
      case 'stage': onStage(m.stage, m.progress); return;
      case 'sound': playSound(m.sound, m.args); return;
      case 'error': onError(m.message); return;
      case 'eval': {
        const p = evals.get(m.id);
        evals.delete(m.id);
        if (m.error) p?.reject(new Error(m.error)); else p?.resolve(m.result);
      }
    }
  };
  worker.onerror = (e) => onError(e.message || 'The game worker failed to start.');

  const rect = canvas.getBoundingClientRect();
  const offscreen = canvas.transferControlToOffscreen();
  worker.postMessage({ type: 'init', canvas: offscreen, width: rect.width, height: rect.height, dpr: devicePixelRatio, search: location.search } satisfies ToWorker, [offscreen]);
  const resize = new ResizeObserver(() => {
    const r = canvas.getBoundingClientRect();
    sim.send({ type: 'resize', width: r.width, height: r.height, dpr: devicePixelRatio });
  });
  resize.observe(canvas);

  // Input: the worker gets no DOM events, so forward what the camera and tools need.
  const input = (e: InputMsg) => sim.send({ type: 'input', e });
  const at = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const down = (e: PointerEvent) => {
    unlockAudio();
    if (e.button === 0) canvas.setPointerCapture(e.pointerId);
    input({ kind: 'pointerdown', ...at(e), button: e.button });
  };
  const move = (e: PointerEvent) => {
    sim.pointer = { x: e.clientX, y: e.clientY };
    input({ kind: 'pointermove', ...at(e), over: e.target === canvas });
  };
  const up = (e: PointerEvent) => input({ kind: 'pointerup', ...at(e), button: e.button });
  const wheel = (e: WheelEvent) => { e.preventDefault(); input({ kind: 'wheel', deltaY: e.deltaY }); };
  const menu = (e: Event) => e.preventDefault();
  // Keys typed into a text box (the design panel's name) don't drive or pan.
  const key = (e: KeyboardEvent) => {
    if (e.type === 'keydown' && e.target instanceof HTMLInputElement && e.target.type === 'text') return;
    input({ kind: e.type as 'keydown' | 'keyup', key: e.key, repeat: e.repeat });
  };
  canvas.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  canvas.addEventListener('wheel', wheel, { passive: false });
  canvas.addEventListener('contextmenu', menu);
  window.addEventListener('keydown', key);
  window.addEventListener('keyup', key);
  return () => {
    resize.disconnect();
    canvas.removeEventListener('pointerdown', down);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    canvas.removeEventListener('wheel', wheel);
    canvas.removeEventListener('contextmenu', menu);
    window.removeEventListener('keydown', key);
    window.removeEventListener('keyup', key);
  };
}
