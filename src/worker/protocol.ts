// Messages between the page (HUD, input, sound) and the worker that runs the game and draws it on
// an OffscreenCanvas. Everything here is plain data: it crosses by structured clone.
import type { Resource } from '../config';
import type { AlertKind, Mood, Overlay, Tool } from '../game/defs';
import type { Inspection } from '../game/inspect';
import type { Cost, VehicleDesign } from '../game/tech';
import type { Program } from '../game/program';
import type { Sound } from '../game/audio';

/** Pointer and keyboard input from the page. Pointer positions are CSS px relative to the canvas. */
export type InputMsg =
  | { kind: 'pointerdown' | 'pointerup'; x: number; y: number; button: number }
  /** `over`: the pointer is over the canvas itself, not a HUD panel on top of it. */
  | { kind: 'pointermove'; x: number; y: number; over: boolean }
  | { kind: 'wheel'; deltaY: number }
  | { kind: 'keydown' | 'keyup'; key: string; repeat: boolean };

/** Game methods the HUD may call (with plain-data arguments). */
export type GameCall = 'skipIntro' | 'buildBot' | 'deployFurnace' | 'deployDepot' | 'buildVehicle' | 'openDesigner' | 'dumpBucket' | 'turnVehicle' | 'levelDrill' | 'requestPickup' | 'callDrone'
  | 'tutorialNote' | 'tutorialNext' | 'skipTutorial' | 'koiClick' | 'koiNext' | 'koiDismiss' | 'resolveStrutConfirm' | 'refitVehicle' | 'recoverVehicle' | 'toggleWinch' | 'research' | 'cancelResearch' | 'giveResources' | 'toggleHitboxes' | 'toggleDirectDeposit' | 'toggleFillBoiler' | 'unlockAllTech'
  | 'openProgram' | 'setProgram' | 'runProgram';

/** Game settings the HUD may change directly. */
export interface GamePatch { designing?: number | null; tool?: Tool; overlay?: Overlay; materialMask?: number; paused?: boolean; alerts?: Record<AlertKind, boolean> }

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
  /** Debug tools: the drill hitboxes are drawn. */
  hitboxes: boolean;
  /** Debug tools: digging goes straight into the stockpiles. */
  directDeposit: boolean;
  /** Debug tools: the boiler is kept full. */
  fillBoiler: boolean;
  /**
   * The main boiler: its water and what it holds (full cells of the fluid field; `litres` each),
   * what the base asks of it and what it makes (kW), its full output, and the share of the demand met.
   */
  boiler: { water: number; capacity: number; litres: number; demand: number; output: number; maxOutput: number; ratio: number; inflow: number };
  intro: { phase: 'drill' | 'deploy' | 'done'; offset: number };
  tool: Tool;
  overlay: Overlay;
  materialMask: number;
  paused: boolean;
  alerts: Record<AlertKind, boolean>;
  log: { id: number; kind: string; text: string }[];
  collapses: ({ id: number; x: number; y: number; left: number } & Ndc)[];
  /** `cap`: what its bin holds. `bay`: its drone bay, if it has one, and the drone that calls it home. */
  driving: null | {
    id: number; name: string; depotId: number; bucket: Record<number, number>; load: number; cap: number; pickup: boolean; pickupDrones: number; drill: boolean;
    /** What it's fitted with, and what research has unlocked for it: a drill, a tank, tipping its bin out. */
    hasDrill: boolean; canTip: boolean;
    /** It's running a program, paused while it's driven. */
    auto: boolean;
    /** Its tank, if it has one: water aboard and what it holds (full cells; `litres` each), and its hose. */
    tank: null | { water: number; cap: number; litres: number; hose: 'up' | 'lowering' | 'down' | 'reeling' };
    /** Its winch: off, readied (a click fires it), or hooked on with this much cable out (world units). */
    winch: { state: 'off' | 'aim' | 'hooked'; len: number; anchor: string | null };
    bay: null | { drone: string | null; aboard: boolean };
  };
  /** What a small bin holds, with the bucket research done so far. */
  bucketSize: number;
  /**
   * The vehicle design panel, while it's open: for which depot, the design it opens with, the
   * vehicle that depot has out (none can be built until it's back or scrapped), and the name the
   * next vehicle gets unless it's named.
   */
  designer: null | {
    depotId: number; design: VehicleDesign; out: string | null; nextName: string;
    /** The vehicle parked on the depot, which the panel refits rather than builds: its name and design. */
    refit: null | { name: string; design: VehicleDesign; unloading: boolean };
    /** What the depot is building or refitting, and how far along it is (0-1). */
    job: null | { kind: 'build' | 'refit' | 'recover'; name: string; progress: number };
    /** Its vehicle is out (not parked here) and can be recovered to it. */
    recoverable: boolean;
  };
  strutConfirm: Ndc | null;
  tutorial: { step: number; checked: boolean[]; doneAt: number | null; progress: (string | null)[] };
  researched: string[];
  /** The thresholds research waits for (Tech.condition) that have been reached. */
  conditions: string[];
  /** The project under way: its progress (0-1) and how long it takes at full power (s). */
  researching: null | { id: string; progress: number; time: number };
  strutCost: Cost;
  girderMax: number;
  /** The girder being dragged out, if any: its length and price, or why it can't go there. */
  /** A girder (or ramp, `title`) being dragged out: its length and price, and for a ramp, where it'll rest. */
  girder: null | { length: number; cost: number; error?: string; title?: string; note?: string };
  /** The pipe or wire being dragged out: its length (world units), price, why it can't go there, and the building whose port it meets. */
  line: null | { kind: 'pipe' | 'wire'; length: number; cost: number; error?: string; to?: 'base' | 'pump' };
  /** What the Info tool is pointing at. */
  inspect: Inspection | null;
  bubbles: ({ id: number; text: string; ttl: number } & Ndc)[];
  /** Beacons (see Game.beacons), each tagged with its number where it stands. */
  beacons: ({ id: number; n: number } & Ndc)[];
  /** The boiler's alarm (Game.boilerAlarm) and its water (percent), tagged over its sight window. */
  boilerAlarm: null | ({ alarm: 'low' | 'dry'; percent: number } & Ndc);
  /** Where K.O.I.'s scans point during the Find water and More copper objectives (Game.scanHint). */
  scanHint: null | ({ x: number; y: number; what: 'water' | 'copper' } & Ndc);
  /**
   * The breadboard, while it's open on a depot's vehicle program: the program, the vehicle out
   * running it (if any) and what it's doing, what it's fitted with, and why it can't run, if it can't.
   */
  program: null | {
    depotId: number; program: Program; error: string | null; fit: { drill: boolean; tank: boolean };
    vehicle: null | { name: string; running: boolean; chip: number | null; resume: number | null; driven: boolean; halted: string | null };
  };
  /** Whether the base's wings are out: the furnace on its left, the vehicle depot on its right. */
  wings: { furnace: boolean; depot: boolean };
  /**
   * What the base is saying, pinned over its face: the line, how much of it has been said so far
   * (it types out as the face talks), and the mood.
   */
  voice: null | ({ id: number; text: string; shown: number; mood: Mood } & Ndc);
  /**
   * K.O.I., on the base's face, once the shift has started: where its face is (world and screen),
   * the conversation it's holding (the line, and which of how many), and an offer it's waiting on.
   */
  koi: null | ({ x: number; y: number; talk: null | { text: string; n: number; of: number }; offer: null | { id: string; text: string } } & Ndc);
  /** The vehicle showroom's tags: each vehicle's build over it, and each tier's chassis at its end. */
  tags: ({ id: string; title: string; text: string; bad: boolean } & Ndc)[];
  struts: ({ id: number; broken: boolean } & Ndc)[];
  unstable: ({ key: string; ratio: number } & Ndc)[];
}
