// Messages between the page (HUD, input, sound) and the worker that runs the game and draws it on
// an OffscreenCanvas. Everything here is plain data: it crosses by structured clone.
import type { Resource } from '../config';
import type { AlertKind, Overlay, Tool } from '../game/defs';
import type { Inspection } from '../game/inspect';
import type { Cost } from '../game/tech';
import type { Sound } from '../game/audio';

/** Pointer and keyboard input from the page. Pointer positions are CSS px relative to the canvas. */
export type InputMsg =
  | { kind: 'pointerdown' | 'pointerup'; x: number; y: number; button: number }
  /** `over`: the pointer is over the canvas itself, not a HUD panel on top of it. */
  | { kind: 'pointermove'; x: number; y: number; over: boolean }
  | { kind: 'wheel'; deltaY: number }
  | { kind: 'keydown' | 'keyup'; key: string; repeat: boolean };

/** Game methods the HUD may call (with plain-data arguments). */
export type GameCall = 'skipIntro' | 'buildBot' | 'buildVehicle' | 'dumpBucket' | 'turnVehicle' | 'requestPickup'
  | 'tutorialNote' | 'tutorialNext' | 'skipTutorial' | 'resolveStrutConfirm' | 'research';

/** Game settings the HUD may change directly. */
export interface GamePatch { tool?: Tool; overlay?: Overlay; materialMask?: number; paused?: boolean; alerts?: Record<AlertKind, boolean> }

export type ToWorker =
  | { type: 'init'; canvas: OffscreenCanvas; width: number; height: number; dpr: number; search: string }
  | { type: 'resize'; width: number; height: number; dpr: number }
  | { type: 'input'; e: InputMsg }
  | { type: 'call'; method: GameCall; args: unknown[] }
  | { type: 'set'; patch: GamePatch }
  | { type: 'goto'; x: number; y: number }
  /** Test hook: run a function's source in the worker with `window` standing for its globals. */
  | { type: 'eval'; id: number; src: string; arg: unknown };

/** Loading progress, for the loading screen (see ui/Loading). */
export type LoadStage = 'boot' | 'gpu' | 'compile' | 'done';

export type FromWorker =
  | { type: 'stage'; stage: LoadStage; progress?: number }
  | { type: 'state'; state: HudState }
  | { type: 'sound'; sound: Sound; args: number[] }
  | { type: 'error'; message: string }
  | { type: 'eval'; id: number; result?: unknown; error?: string };

/** A screen position from the worker's camera, in normalised device coordinates (-1..1, y up). */
export interface Ndc { nx: number; ny: number }

/**
 * Everything the HUD shows, sent from the worker every frame. World positions the HUD pins
 * things to (speech bubbles, warnings, the strut question) come already projected to the screen.
 */
export interface HudState {
  time: number;
  resources: Record<Resource, number>;
  drones: { alive: number; capacity: number };
  platesMade: number;
  quota: number;
  intro: { phase: 'drill' | 'deploy' | 'done'; offset: number };
  tool: Tool;
  overlay: Overlay;
  materialMask: number;
  paused: boolean;
  alerts: Record<AlertKind, boolean>;
  log: { id: number; kind: string; text: string }[];
  collapses: ({ id: number; x: number; y: number; left: number } & Ndc)[];
  driving: null | { id: number; name: string; bucket: Record<number, number>; load: number; pickup: boolean; pickupDrones: number; drill: boolean };
  bucketSize: number;
  strutConfirm: Ndc | null;
  tutorial: { step: number; checked: boolean[]; doneAt: number | null; progress: (string | null)[] };
  researched: string[];
  strutCost: Cost;
  girderMax: number;
  /** The girder being dragged out, if any: its length and price, or why it can't go there. */
  girder: null | { length: number; cost: number; error?: string };
  /** What the Info tool is pointing at. */
  inspect: Inspection | null;
  bubbles: ({ id: number; text: string; ttl: number } & Ndc)[];
  struts: ({ id: number; broken: boolean } & Ndc)[];
  unstable: ({ key: string; ratio: number } & Ndc)[];
}
