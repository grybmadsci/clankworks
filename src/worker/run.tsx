// The game worker: runs the simulation and draws it on the page's canvas (an OffscreenCanvas),
// so building shaders, meshing terrain and stepping physics never hold up the page. The page
// keeps the HUD, input and sound, talking to this over messages (see protocol.ts).
import { CELL } from '../config';
import { createRoot, extend, useFrame, type ReconcilerRoot } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { Game, type Level } from '../game/Game';
import { setSoundRemote } from '../game/audio';
import { param, setParams } from '../params';
import { chooseQuality, quality } from '../render/quality';
import { Scene, view } from '../render/Scene';
import { emitInput, input } from '../render/input';
import { hudState } from './state';
import type { FromWorker, GameCall, ToWorker } from './protocol';

// The JSX elements (<mesh>, <meshBasicMaterial>, ...): <Canvas> registers three's classes itself,
// but a bare root on an OffscreenCanvas has to.
extend(THREE as unknown as Parameters<typeof extend>[0]);

const post = (m: FromWorker) => self.postMessage(m);
const CALLS = new Set<GameCall>(['skipIntro', 'buildBot', 'deployFurnace', 'deployDepot', 'buildVehicle', 'openDesigner', 'dumpBucket', 'turnVehicle', 'levelDrill', 'requestPickup', 'callDrone',
  'tutorialNote', 'tutorialNext', 'skipTutorial', 'koiClick', 'koiNext', 'koiDismiss', 'resolveStrutConfirm', 'refitVehicle', 'recoverVehicle', 'toggleWinch', 'research', 'cancelResearch', 'giveResources', 'toggleHitboxes', 'toggleDirectDeposit', 'toggleFillBoiler', 'unlockAllTech', 'openProgram', 'setProgram', 'runProgram']);

let game: Game | null = null;
let root: ReconcilerRoot<OffscreenCanvas> | null = null;
// Keep the adapter and device referenced for the worker's lifetime; some Chromium builds drop the
// GPU instance when only the device is held.
const gpuHandles: unknown[] = [];

self.addEventListener('error', (e) => post({ type: 'error', message: String(e.message ?? e) }));
self.addEventListener('unhandledrejection', (e) => post({ type: 'error', message: String(e.reason?.message ?? e.reason) }));

/** Sends the HUD its state once a frame, after the frame is drawn. */
function Reporter({ game }: { game: Game }) {
  useFrame(() => post({ type: 'state', state: hudState(game, performance.now()) }), 2);
  return null;
}

async function init(m: Extract<ToWorker, { type: 'init' }>) {
  setParams(m.search);
  setSoundRemote((sound, args) => post({ type: 'sound', sound, args }));
  post({ type: 'stage', stage: 'boot' });
  if (!navigator.gpu) throw new Error('This game needs WebGPU (compute shaders). Try a recent Chrome or Edge.');
  const level: Level = (['debug', 'vehicles', 'turns', 'faces', 'lines'] as const).find((l) => l === param('level')) ?? 'normal';
  const g = game = await Game.create(undefined, level);
  // For the tests and debugging tools (see scripts/browser.mjs's inSim).
  Object.assign(self, { __game: g, __quality: quality, __CELL: CELL });
  post({ type: 'stage', stage: 'gpu' });

  input.size = { width: m.width, height: m.height };
  root = createRoot(m.canvas);
  await root.configure({
    size: { width: m.width, height: m.height, top: 0, left: 0 },
    dpr: Math.min(2, m.dpr),
    camera: { fov: 38, near: 0.1, far: 120, position: [16, 40, 16] },
    gl: async (props) => {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      const device = await adapter!.requestDevice({
        requiredLimits: { maxStorageBufferBindingSize: adapter!.limits.maxStorageBufferBindingSize, maxBufferSize: adapter!.limits.maxBufferSize },
      });
      gpuHandles.push(adapter, device);
      chooseQuality(adapter);
      const renderer = new THREE.WebGPURenderer({ ...(props as object), antialias: true, device } as ConstructorParameters<typeof THREE.WebGPURenderer>[0]);
      await renderer.init();
      if (!(renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend) throw new Error('WebGPU is unavailable, so the compute shaders cannot run.');
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      g.attachGpu(renderer);
      return renderer;
    },
  });
  if (quality.low) await root.configure({ dpr: 0.75 });
  post({ type: 'stage', stage: 'compile', progress: 0 });
  root.render(
    <>
      <Scene game={g} onProgress={(f) => post({ type: 'stage', stage: 'compile', progress: f })} onLoaded={() => {
        // The showroom opens looking down its gallery, from its depot; the turn demo on its middle.
        const gal = g.layout.gallery;
        if (gal && g.level === 'turns') view.goto(gal.x0 + 3.5 * gal.bayW, (gal.floors[0] + gal.floors[1]) / 2 + 1.2);
        else if (gal) view.goto(gal.depot + 3.5, gal.floors[0] + 2.5);
        post({ type: 'stage', stage: 'done' });
      }} />
      <Reporter game={g} />
    </>,
  );
}

/** Test hook (see protocol): run `src` with `window` standing for the worker's globals. */
async function evaluate(m: Extract<ToWorker, { type: 'eval' }>) {
  try {
    const fn = new Function('window', 'arg', `return (${m.src})(arg);`) as (w: typeof globalThis, arg: unknown) => unknown;
    post({ type: 'eval', id: m.id, result: await fn(self, m.arg) });
  } catch (e) {
    post({ type: 'eval', id: m.id, error: String((e as Error)?.stack ?? e) });
  }
}

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  switch (m.type) {
    case 'init': init(m).catch((err) => post({ type: 'error', message: String(err?.message ?? err) })); return;
    case 'eval': void evaluate(m); return;
    case 'resize':
      input.size = { width: m.width, height: m.height };
      void root?.configure({ size: { width: m.width, height: m.height, top: 0, left: 0 }, dpr: quality.low ? 0.75 : Math.min(2, m.dpr) });
      return;
    case 'input': emitInput(m.e); return;
    case 'goto': view.goto(m.x, m.y); return;
  }
  if (!game) return;
  if (m.type === 'set') Object.assign(game, m.patch);
  else if (m.type === 'call' && CALLS.has(m.method)) (game[m.method] as (...a: unknown[]) => unknown)(...m.args);
};
