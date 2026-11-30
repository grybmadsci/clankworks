import RAPIER from '@dimforge/rapier2d-compat';
import type { WebGPURenderer } from 'three/webgpu';
import {
  CELL, CELLS, CHUNK, CH, COLLAPSE_DELAY, CRACK_SHIFT, CW, DIG_BIT, EXPLORED_BIT, H, ISO, MATERIALS, MAX_ACTIVE, MAX_EMITTERS,
  Mat, REACH_BIT, type Resource, Z_LANE, type ServiceKind, SKY_ROWS, STRESS_MASK, STRESS_MAX, STRESS_SHIFT, STRESS_WARN, W, cellCenter, cellIndex, chunkId, metres, toCell,
} from '../config';
import { GpuSim, ParticleKind } from '../gpu/GpuSim';
import { chunkPolylines } from '../sim/contours';
import { ceilings, findCollapses } from '../sim/integrity';
import { GH, GW, findRoute, floodNodes, nearFlooded } from '../sim/pathfind';
import { Terrain, type Yield } from '../sim/terrain';
import { EmitterDef, WorldGen, WorldLayout } from '../sim/worldgen';
import { ChunkStreamer, chunkRows, origin } from './chunks';
import { alarm, chirp, creak, rumble } from './audio';
import { DIG_RADIUS, HUB, MAIN_PADS, WINGS, digCenter, dockSlot } from './base';
import { BEACON, BOILER, RAMP, rampAnchorOutline, PART_TECH, POWER_DRAW, PUMP, lockedParts, refitCost, researchTime, techNeeds, type TechCondition, DEFAULT_DESIGN, DEPOT, GIRDER, OUTPOST, RECIPES, TECHS, TURN_STYLES, VEHICLE, type Cost, type TurnStyle, type VehicleDesign, type VehicleGeom, type VehicleStats, axleOffsets, showroomRows, axleY, wheelRadii, turnStyleFor, vehicleGeom, vehicleStats } from './tech';
import { EMOTES, EmoteId } from './emotes';
import { Fluid, FluidPorts, discCells, type FluidPort } from './ports';
import { type LineEnd, type LinePort, PORTS, ServiceLines, serviceCost } from './services';
import { CHIPS, EMPTY_PROGRAM, RAIL, SIGNAL_NAMES, chipLabel, programError, type Program, type Signal } from './program';
import { ALERTS, BRUSH, COST, TUTORIAL, type AlertKind, type Mood, type Overlay, type Tool, type TutorialState } from './defs';
export { ALERTS, BRUSH, COST, TUTORIAL, MATERIAL_KEY, type AlertKind, type Overlay, type Tool, type TutorialItem, type TutorialState, type TutorialStep } from './defs';

type Vec = { x: number; y: number };

const BOT_RADIUS = 0.14;
const BOT_SPEED = 2.2;
const DRILL_RATE = 3.2;
/** Rows under the start cavern's floor that copper must be to count as found for More copper (the start's deposit is above it). */
const COPPER_BELOW = 8;
/** Mining-laser range. */
const DRILL_REACH = 1.2;
/** How close (world units) a drone's route gets to a dig target, so it can see it to cut it. */
const DIG_APPROACH = 0.8;
const CARGO_CAP = 6;
/** Drone battery (percent): drain per second flying, extra while the laser runs, charge per second on the pad. */
const BATTERY = { fly: 1.0, laser: 1.6, charge: 14, low: 25, launch: 70 };
const QUOTA = 30;
/** Tallest gap a single strut can brace, in cells. */
const MAX_STRUT_CELLS = 16;
/** Opening sequence: drill speed (m/s) down from the surface, then how long deploying takes (s). */
const DRILL_SPEED = 3;
export const DEPLOY_TIME = 5;
/** Collapses smaller than this just crumble to dust at once; anything that falls as a chunk is warned first. */
const MIN_WARNED_COLLAPSE = 4;

// Collision groups: (membership << 16) | filter.
const G_TERRAIN = 1, G_BOT = 2, G_DEBRIS = 4, G_VEHICLE = 8;
const groups = (member: number, filter: number) => (member << 16) | filter;

/** K.O.I.'s walk through recovering a stuck vehicle, when the player takes up its offer of help. */
const RECOVERY_TALK: { text: string; mood: Mood }[] = [
  { text: 'Right, two ways out. First, the winch every vehicle carries: press H to ready it, then click where to anchor the cable, in any direction. Rock, a strut or a girder will hold it.', mood: 'happy' },
  { text: 'W winds the cable in and S lets it out. It pulls harder than the engine, but it only reaches about six metres, and an anchor in soft dirt can tear out, so pick sound rock.', mood: 'neutral' },
  { text: 'Winch up to a girder from underneath and it\'ll hop up on top. H again, or a right-click, lets the cable go.', mood: 'happy' },
  { text: 'If that fails, open the vehicle\'s depot (click it, or press V) and press Recover. I\'ll bring it home, but whatever it\'s carrying gets dumped where it stands, bin or tank.', mood: 'worried' },
];
/** K.O.I.'s walk through the breadboard, the first time it's opened. */
const BOARD_TALK: { text: string; mood: Mood }[] = [
  { text: 'Ooh, a breadboard! Each chip from the tray is one thing for the vehicle to do: drive to a beacon, dig ahead, go home, unload, wait.', mood: 'elated' },
  { text: 'When a chip\'s job is done it lights a pin on its right: Arrived, Full, Empty. Click a pin, then click a chip, to run a jumper wire: that\'s what it does next. Star the chip it starts on.', mood: 'happy' },
  { text: 'The rail along the top is for interrupts: Stuck and Full fire whatever it\'s doing. Wire one to a handler, and a Resume chip sends it back to what it was doing.', mood: 'neutral' },
  { text: 'Beacons (N) mark the places. Try: Drive to a beacon by the rock face, Dig ahead until Full, Go home, Unload, then back round to the start. Press Run, and it\'s off!', mood: 'happy' },
];
/** What K.O.I. says when a tutorial step is done. */
const KOI_CHEERS = ['Lovely!', 'That\'s the way!', 'Perfect. Next!', 'You\'re a natural.', 'Splendid!'];
/** Full cells of water pumped into the boiler before Field outposts can be researched (500 litres). */
const WATER_SUPPLY = 4;
const VEHICLE_NAMES = ['Digby', 'Old Bessie', 'Rumbletum', 'Grindle', 'Mudlark', 'Clodhopper'];
/** Loose rock keeps its material when it lands if it is ore (or junk); anything else is rubble. */
const KEEPS_MATERIAL = new Set<number>([Mat.Copper, Mat.Junk, Mat.Iron, Mat.Titanium]);
/**
 * The bore the drill cuts: a band whose floor runs from just under the front wheel along the
 * drill's aim for `reach`, built from circles of `r` stacked up from that floor line. The band is
 * the drill's `bore` tall aimed level or down (vehicleStats): the heavy drill's has headroom over a
 * level floor for an outpost, the light one's just clears the vehicle and a docked drone. Aimed fully up it is `up` taller. Round the drill bit itself it also cuts clearance, so the bit never
 * sits in rock whatever the floor line does: `bit` is the cone's radius at its base (it tapers to
 * a point at the tip) and `margin` the clearance beyond it.
 */
const BORE = { reach: 0.65, up: 0.55, r: 0.2, bit: 0.16, margin: 0.08 };
/** How far the drill aims above or below level (radians), and how far the arm swings on the hull. */
const DRILL_AIM = 0.45, ARM_SWING = 1.0;
/** How far past its safe span (as a fraction) a ceiling a vehicle digs gets braced (see braceBore). */
const AUTO_STRUT = 0.9;
/** Which level a game loads: the normal shift, the debug level, the vehicle showroom, the turn, face or lines demo. */
/** The face demo's script: a line in each mood (sleepy: nothing, while it nods off). */
const FACE_DEMO_LINES: [Mood, string][] = [
  ['happy', 'Good morning! Another glorious shift underground.'],
  ['puzzled', 'You want me to dig... the ceiling? Bold.'],
  ['worried', 'That strut is making a noise I do not care for.'],
  ['alarmed', 'CAVE-IN! Everybody look busy!'],
  ['elated', 'QUOTA MET! Management is mildly pleased!'],
  ['neutral', 'Ore in, plates out. The circle of life.'],
  ['concerned', 'Is it me, or is the boiler sounding a bit hollow?'],
  ['sleepy', ''],
];

export type Level = 'normal' | 'debug' | 'vehicles' | 'turns' | 'faces' | 'lines';
/** Seconds a vehicle takes to turn around (see Vehicle.turn), by its turn style. */
export const turnTime = (v: Vehicle) => TURN_STYLES[v.turnStyle].time;
const smooth01 = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c * c * (3 - 2 * c); };
const bump01 = (p: number, a: number, b: number) => Math.sin(Math.PI * Math.min(1, Math.max(0, (p - a) / (b - a))));
/**
 * How far a turn has lifted the drawn vehicle off its wheels' line (on the jack, or in a hop) and
 * squashed it, in its hull's frame: the model is drawn so (see turnPoses in Entities.tsx), and a
 * drone riding on its bay follows. `spin` is how far round it has turned (0-1).
 */
export function turnLift(v: Vehicle) {
  if (!v.turn) return { y: 0, squash: 1, spin: 0 };
  const p = v.turn.t / turnTime(v);
  if (v.turnStyle === 'turntable') {
    // Up on the jack, round, and down again.
    return { y: 0.14 * (smooth01(p / 0.2) - smooth01((p - 0.8) / 0.2)), squash: 1, spin: smooth01((p - 0.22) / 0.56) };
  }
  if (v.turnStyle === 'hop') {
    // A crouch, a jump with a half turn at the top of it, and a squash on landing.
    const u = Math.min(1, Math.max(0, (p - 0.2) / 0.6));
    return { y: 0.42 * Math.sin(Math.PI * u), squash: 1 - 0.14 * bump01(p, 0, 0.2) - 0.16 * bump01(p, 0.8, 1) + 0.05 * bump01(p, 0.2, 0.8), spin: smooth01(u) };
  }
  return { y: 0, squash: 1, spin: 0 };
}
/** Cells of rock a drone takes from a vehicle's bucket per pickup trip. */
const PICKUP_CELLS = 8;

const BOT_NAMES = ['Rivet', 'Sprocket', 'Gasket', 'Ratchet', 'Clunk', 'Widget', 'Dinky', 'Bolt', 'Grommet', 'Tinpot', 'Flange', 'Pinion'];

/** A mining quad-copter drone. Drones dock at the base, launch to fill dig orders, and land to unload. */
export interface Bot {
  id: number;
  name: string;
  /** Landing pad, as 'baseId:n' (see padPos). */
  pad: string;
  /** Charge, 0-100. Drones head home to recharge when it runs low. */
  battery: number;
  lowBattery: boolean;
  body: RAPIER.RigidBody;
  hp: number;
  heat: number;
  cargo: Partial<Record<Resource, number>>;
  state: 'docked' | 'idle' | 'toDig' | 'digging' | 'toDepot' | 'toVehicle' | 'loading' | 'salute';
  target: number;
  /** The vehicle this drone is fetching a load from (see Vehicle.pickup), or -1. */
  pickup: number;
  path: Vec[];
  replanAt: number;
  stuck: number;
  progressPos: Vec;
  progressAt: number;
  stateTimer: number;
  emoteAt: Partial<Record<EmoteId, number>>;
  blacklist: Map<number, number>;
  drillPoint: Vec | null;
  drillFx: number;
  facing: number;
  dead: boolean;
}

export interface Debris {
  id: number;
  body: RAPIER.RigidBody;
  /** Local cell offsets (world units) relative to the body origin, plus material. */
  cells: { x: number; y: number; mat: number }[];
  restTime: number;
  prevSpeed: number;
  age: number;
  /** Set once the body is gone; renderers may still hold the object for a frame. */
  removed: boolean;
}

/**
 * A steel strut filling cells j0..j1 of column i. `broken` struts have been dug out past what they
 * can stretch to and no longer hold anything up; `atRisk` ones would be, once pending dig orders
 * are done.
 */
/** A steel strut in column `i`, rows j0..j1; `cost` is the scrap it took, all of which Scrap gives back. */
export interface Strut { id: number; i: number; j0: number; j1: number; broken: boolean; atRisk: boolean; cost: number }
/**
 * A smelter. While `crafting`, `smeltTimer` counts up to SMELT.time and the batch's ore has
 * already been taken; `hotUntil` keeps it glowing a little after a batch.
 */
export interface Smelter { id: number; x: number; y: number; hp: number; smeltTimer: number; hotUntil: number; crafting: boolean; recipe: number; since: number }

/** A horizontal girder filling cells i0..i1 of row j; `cost` is what it cost in plates. */
/**
 * How one end of a girder is held (`girderHold`) and its fitting's block (`pad`, a box centred at
 * x, y, w by h, in world units), measured by `measureGirderEnds`: on rock, the grout poured from it
 * to the rock; on a strut, the arm out to the strut's collar. The pad is drawn and collides as the
 * same box, so vehicles drive over the joint, not through it.
 */
export interface GirderEnd {
  kind: 'strut' | 'side' | 'under' | 'over' | 'other'; i?: number; out: -1 | 1; ex: number;
  pad: { x: number; y: number; w: number; h: number } | null;
}
export interface Girder {
  id: number; i0: number; i1: number; j: number; cost: number; collider: RAPIER.Collider;
  ends: GirderEnd[]; pads: RAPIER.Collider[];
}

/**
 * A ramp (see RAMP): a girder `len` long hinged at (hx, hy), on the floor of cell (i, j - 1),
 * running `dir` (1 right, -1 left). It swings toward its resting angle up or down (`rest`, found
 * by sweeping it until it meets rock) as `raised` says; `angle` is where it is now (radians,
 * up positive). `cells` are the cells its deck lies in once at rest (marked as girder cells).
 */
export interface Ramp {
  id: number; i: number; j: number; hx: number; hy: number; dir: 1 | -1; len: number; cost: number;
  raised: boolean; angle: number; rest: { up: number; down: number }; collider: RAPIER.Collider; cells: number[];
  /** Its concrete anchor's collider (RAMP_ANCHOR), when it's hinged on rock (not on a girder). */
  anchor: RAPIER.Collider | null;
  /** What's in the way of it lowering (a vehicle's name), while something is; when it last said so. */
  blocked: string | null; warnedAt: number;
}

/** A vehicle depot, belonging to the base it was built at. It keeps one vehicle at a time. */
export interface Depot {
  id: number; baseId: string; x: number; y: number; foot: number; sides: DepotSide[];
  /** Its shed's collider, then each end's (left, right): a ramp or a fence. */
  colliders: RAPIER.Collider[];
  /** The cells each end's ramp marked as built on (see occupyDepotSide). */
  sideCells: number[][];
  /** The design last drawn up here, which the design panel opens with. */
  design: VehicleDesign;
  /** When it went up (game time), for its unfolding; `wing`: unfolded from the main base's side. */
  since: number;
  wing: boolean;
  /**
   * A vehicle it's building, or refitting (rebuilding one parked on it to a new design, under the
   * same name), drawn as a hologram on its deck: `progress` 0-1, slower when power is short.
   */
  job: null | { kind: 'build' | 'refit' | 'recover'; design: VehicleDesign; name?: string; progress: number };
  /** Its vehicle's program (see program.ts): kept by the depot, so it outlasts refits and recoveries. */
  program: Program;
}
/** A depot's ramp off one end: how far out it runs and the ground height it meets. Null: fenced off. */
export type DepotSide = { run: number; y: number } | null;
/**
 * Where a depot would stand (see Game.depotSite): its platform's base at (x, y), its foundation
 * down to `foot`, and its left and right ramps.
 */
export interface DepotSite { x: number; y: number; foot: number; sides: DepotSide[]; baseId?: string; error?: string }

/**
 * A wheeled mining vehicle the player drives: a drill on an arm at the front, a bucket at the back
 * holding what it drills (cells of each material id) until it is emptied at its depot.
 */
export interface Vehicle {
  id: number;
  name: string;
  depotId: number;
  /** What it was built as (see VehicleDesign), its shape and its figures. */
  design: VehicleDesign;
  geom: VehicleGeom;
  stats: VehicleStats;
  /** Each wheel motor's force cap as last set (its share of the engine's torque while driving, the brakes' otherwise). */
  motorCap: number[];
  /** The physics mass last added for what's in the bin. */
  loadMass: number;
  /** Where each wheel's joint is on the hull (x), as last set (see axleSide). */
  axles: number[];
  /** Each wheel's radius, as last set (see wheelRadii: a heavy-duty frame's rear ones are bigger). */
  wheelRs: number[];
  body: RAPIER.RigidBody;
  wheels: RAPIER.RigidBody[];
  /** Each wheel's drive motor: its axle, on the hull, or on its carrier where it's sprung. */
  motors: RAPIER.RevoluteImpulseJoint[];
  /**
   * The long chassis's sprung axles (VEHICLE.suspension): each wheel's axle rides on a carrier
   * that slides on the hull, `mounts` the slide (its spring). Null on a rigid axle.
   */
  carriers: (RAPIER.RigidBody | null)[];
  mounts: (RAPIER.PrismaticImpulseJoint | null)[];
  /** The weight each mount's spring was last tuned for. */
  springMass: number[];
  /** Which way the drill points: 1 right, -1 left. */
  facing: 1 | -1;
  /**
   * Turning around, while the hull and wheels hold still: drawn as its `turnStyle` has it (the
   * drill and bucket swap ends, or the whole vehicle turns about). `t` runs 0..turnTime;
   * `facing` flips to `to` halfway.
   */
  turn: { t: number; to: 1 | -1 } | null;
  turnStyle: TurnStyle;
  /** The turn demo's autopilot: it drives back and forth between x0 and x1, pausing at each end. */
  demo?: { x0: number; x1: number; wait: number };
  /**
   * Where the drill aims: radians above (+) or below (-) level, whatever the hull's tilt (the arm
   * swings to hold it), so a ramp it cuts keeps one slope.
   */
  drillAngle: number;
  /** Swinging the drill back to level (`levelDrill`, C), until it gets there or the driver aims it. */
  levelling: boolean;
  /** The driver has asked for drones to come and empty the bucket. */
  pickup: boolean;
  /**
   * The line the bore's floor follows, fixed in the world: through (x, y) at the drill's aim. It
   * stays put while the aim and direction hold, so a ramp keeps rising at the same slope however
   * slowly the vehicle creeps up it. Until it has `cut` rock it follows the front wheel, so a
   * drill switched on before driving off the depot's deck (or a girder) doesn't keep the floor
   * at the deck's height.
   */
  bore: { x: number; y: number; aim: number; facing: number; cut: boolean } | null;
  drilling: boolean;
  bucket: Record<number, number>;
  /** Game time of the strut-laying arm's next look at the ceiling (see Game.braceBore). */
  braceAt: number;
  /**
   * Top wheel speed (rad/s) while the drill is cutting rock: about as fast as it cuts, so the
   * vehicle can't run up a half-cut face. Infinity when it isn't cutting.
   */
  crawl: number;
  /** Its wheels have let go while it was rearing up a face (see updateVehicles), until it settles. */
  slipping: boolean;
  /** How long it has been lying on its back or side (it rights itself after a moment). */
  upset: number;
  unloading: boolean;
  fullWarned: boolean;
  removed: boolean;
  /** Full cells of water in its tank (a tank's only). */
  water: number;
  /**
   * Its tank's hose: lowered (`down`) or reeled in, how far it's paid out (world units), and the
   * fluid port at its nozzle while it's down. `idle`: seconds it has drawn next to nothing.
   */
  hose: { down: boolean; len: number; port: FluidPort | null; idle: number };
  /** Seconds since it phased in from its hologram (see VEHICLE.phaseIn). */
  age: number;
  /**
   * Its winch: readied (`aim`, for a click to fire it) or hooked onto `anchor` (rock, a strut or a
   * girder) with `len` of cable out. `strain`: seconds it has pulled hard on soft ground.
   */
  winch: { aim: boolean; anchor: null | { x: number; y: number; kind: 'rock' | 'strut' | 'girder'; soft: boolean; j: number }; len: number; strain: number };
  /** Stuck detection while driven: recent samples (time, throttle held, where), and whether K.O.I. has offered help. */
  stuck: { samples: { t: number; held: boolean; x: number; y: number }[]; offered: boolean; since: Vec | null };
  /** How far it has faded into its hologram (0-1), while it's being recovered. */
  ghost: number;
  /** Running its depot's program (see Game.autoInput). */
  auto: AutoState;
  /** How far it has pulled over toward the back wall to let another pass: 0 in the lane, 1 over. */
  lane: number;
  /** Game time a swinging ramp last carried it (it isn't held parked while one does). */
  riding: number;
  /** Where it was brought to rest with no throttle on, so it's held there (see updateVehicles). */
  parked: Vec | null;
  /** How far its parking brake is on (0-1): eased on with the throttle off (VEHICLE.parking). */
  brake: number;
  /**
   * Giving way to vehicle `to` (see updateTraffic): backing up to a clear stretch, pulling over,
   * waiting for it to pass, or pulling back out. `side`: which side of it the other was on;
   * `from`: where it started backing up.
   */
  yielding: null | { to: number; phase: 'back' | 'pull' | 'wait' | 'out'; side: number; from: number };
}

/**
 * A vehicle running its program: the chip it's on and how long it's been on it, the chip an
 * interrupt broke off (for a Resume chip), whether its cargo was full last frame (the Full
 * interrupt fires as it fills), and flags: stuck (raised by stuck detection), driven (the player
 * took the wheel, which pauses it; it starts its chip afresh when let go).
 */
export interface AutoState { running: boolean; chip: number | null; t: number; resume: number | null; full: boolean; stuck: boolean; driven: boolean; halted: string | null }
const idleAuto = (): AutoState => ({ running: false, chip: null, t: 0, resume: null, full: false, stuck: false, driven: false, halted: null });

/** A beacon: a numbered marker post standing on the floor, for vehicle programs to drive to. */
export interface Beacon { id: number; n: number; x: number; y: number }

/**
 * A pump on the back wall (see PUMP): where it hangs, and its intake: how far down it reaches, and
 * the fluid port at its foot. What it's doing (`status`) and how much it moved last second (`flow`,
 * full cells a second) are for the Info card.
 */
/** What the pointer's ray hit among the models (see render/pick.ts), and where on it; lines have id 0. */
export interface Picked { kind: 'vehicle' | 'ramp' | 'girder' | 'strut' | 'pump' | 'beacon' | 'depot' | 'pipe' | 'wire'; id: number; x: number; y: number }

export interface Pump {
  id: number; x: number; y: number;
  intake: { len: number; port: FluidPort | null };
  status: 'unpowered' | 'no pipe' | 'not to the boiler' | 'dry' | 'too high' | 'boiler full' | 'pumping' | 'relay';
  flow: number;
}

/** Cells of rock in a vehicle's bucket. */
export const bucketTotal = (v: Vehicle) => Object.values(v.bucket).reduce((a, n) => a + n, 0);
/** A vehicle's drone bay, as a landing pad (see Game.pads). */
const bayPad = (v: Vehicle) => `vehicle${v.id}:0`;
/** What a bay drone's cargo goes into its vehicle's bin as: the rock that yields it, one to one. */
const CARGO_MATERIAL: Partial<Record<Resource, number>> = { ore: Mat.Copper, ironOre: Mat.Iron, tiOre: Mat.Titanium, scrap: Mat.Junk };

/** A base: the main one the shift starts at, or an outpost. Each has landing pads and a dig range. */
export interface BaseSite { id: string; kind: 'main' | 'outpost'; x: number; y: number }

/** Total cargo a drone is carrying. */
export const cargoTotal = (b: Bot) => Object.values(b.cargo).reduce((a, n) => a + (n ?? 0), 0);
export interface Bubble { id: number; text: string; bot?: Bot; x: number; y: number; ttl: number }
export interface LogEntry { id: number; time: number; text: string; kind: 'emote' | 'info' | 'warn' }
/** Unsupported rock that is cracking and will fall at `due` unless it gets braced first. */
export interface PendingCollapse { id: number; cells: number[]; start: number; due: number; x: number; y: number }
/** A ceiling in the drones' working area that is close to its safe span. */
export interface Unstable { key: string; x: number; y: number; ratio: number }

export interface Env { water: number; magma: number; o2: number; toxic: number; temp: number }

let nextId = 1;

export class Game {
  readonly layout: WorldLayout;
  readonly terrain: Terrain;
  readonly physics: RAPIER.World;
  gpu: GpuSim | null = null;
  /** Built fluid sources and sinks (pump intakes, vehicle hoses), credited from the GPU's counts. */
  readonly ports = new FluidPorts(() => this.gpu);

  time = 0;
  frames = 0;
  resources: Record<Resource, number> = { ore: 0, ironOre: 0, tiOre: 0, plates: 0, ironBars: 0, tiBars: 0, scrap: 14 };
  /** Research done (TECHS ids). */
  researched = new Set<string>();
  /** The project under way, if any: one at a time, and slower when the boiler can't keep up. */
  researching: { id: string; progress: number } | null = null;
  /**
   * The main boiler (see BOILER): its water, what the base asks of it and what it makes (kW), and
   * `ratio`, the share of its demand it meets, which every powered machine works at. `warned`: the
   * lowest reserve warning given since it was last topped up.
   */
  boiler = { water: BOILER.start, demand: 0, output: 0, ratio: 1, warned: 1 };
  /** Debug tools: keep the boiler full. */
  fillBoiler = false;
  /** Where the camera should look, while something plays out (a recovery); null: as usual. */
  focus: Vec | null = null;
  /** Where the mouse points in the world (set by the camera rig each frame), for aiming the winch. */
  pointer: Vec | null = null;
  pumps: Pump[] = [];
  /**
   * The water arc: whether water has been found (a cell holding some revealed), and how much has
   * reached the boiler by tank and by pump (full cells). Outposts open up once pumps have supplied
   * the boiler (`waterSupplied`).
   */
  foundWater = false;
  /** Copper found below the base (a cell of it revealed well under the cavern's floor): the step after the water arc. */
  foundCopper = false;
  waterHauled = 0;
  waterPumped = 0;
  get waterSupplied() { return this.waterPumped >= WATER_SUPPLY; }
  /** What the pumps poured into the boiler last second (full cells a second), for the HUD. */
  boilerInflow = 0;
  /** A vehicle being recovered to its depot: the sequence's clock (see VEHICLE.recover). */
  recovery: { v: Vehicle; depot: Depot; t: number; dumped: boolean } | null = null;
  /** Water being poured back into the world (a scrapped tank, say): a source port and what's left to give. */
  pours: { port: FluidPort; left: number; stuck: number }[] = [];
  /** The main base first, then any outposts. */
  bases: BaseSite[] = [];
  /** Ore drones have brought home over the whole shift. */
  oreDelivered = 0;
  /**
   * The tutorial: a checklist per step (see TUTORIAL). Items tick themselves as the player does
   * them, and the step advances once they're all ticked. `step` past the end means it's finished.
   */
  tutorial: TutorialState = { step: 0, skipped: false, checked: [], view0: null, flags: new Set(), doneAt: null };
  /**
   * Dig orders that would undermine these struts are on hold until the player confirms or cancels
   * them; drones leave orders near the struts alone meanwhile.
   */
  strutConfirm: { strutIds: number[]; x: number; y: number } | null = null;
  platesMade = 0;
  bots: Bot[] = [];
  debris: Debris[] = [];
  struts: Strut[] = [];
  smelters: Smelter[] = [];
  girders: Girder[] = [];
  ramps: Ramp[] = [];
  depots: Depot[] = [];
  vehicles: Vehicle[] = [];
  /** The vehicle the player is driving (the camera follows it, and the keys steer it). */
  driving: Vehicle | null = null;
  /** The depot whose vehicle design panel is open (see openDesigner), or null. */
  designing: number | null = null;
  /** Driving input, set by the camera rig from the keys: throttle and drill tilt -1..1, and the drill toggle. */
  drive = { throttle: 0, tilt: 0, drill: false };
  /** Debug tools (main menu): draw what each vehicle's drill cuts (see boreShape). */
  showHitboxes = false;
  /** Debug tools: whatever is dug, by drones or vehicles, goes straight into the stockpiles as it's cut. */
  directDeposit = false;
  /** A girder being dragged out with the Girder tool: where the drag started and where it is now. */
  girderDrag: { x0: number; y0: number; x1: number } | null = null;
  /**
   * A pipe or wire being dragged out (the Pipe and Wire tools): from `a` to `b` (each snapped to a
   * port, node or span close by), how long and what it costs, and why it can't be laid, if not.
   */
  serviceDrag: { kind: ServiceKind; a: LineEnd; b: LineEnd; length: number; cost: number; error: string | null } | null = null;
  /** The pipes and wires, and their networks (see services.ts). */
  readonly lines: ServiceLines;
  bubbles: Bubble[] = [];
  log: LogEntry[] = [];
  /**
   * What the base is saying through its face: the line, how it feels about it, when it started
   * and when it's done saying it (`talkUntil`; the line stays up a beat after, to `until`).
   */
  voice: { id: number; text: string; mood: Mood; at: number; talkUntil: number; until: number } | null = null;
  private voiceQueue: { text: string; mood: Mood }[] = [];
  /** When the base last said anything: a while after, it nods off. */
  lastSpoke = 0;
  pendingCollapses: PendingCollapse[] = [];
  unstable: Unstable[] = [];
  /** Incremented whenever entity lists change, so React can re-render the lists. */
  entityVersion = 0;
  shake = 0;
  /** 'select' is a plain cursor, 'info' describes what it hovers; the others act on click. */
  tool: Tool = 'select';
  /** The Level tool's floor row, fixed when the mouse goes down (see levelRow); null when not painting. */
  levelLock: number | null = null;
  /** 0 normal, 1 heat, 2 oxygen, 3 structural integrity, 4 materials. */
  overlay: Overlay = 0;
  /** Materials the material layer shows, one bit per material id (all solids by default). */
  materialMask = 0b1111111110;
  /** What the camera shows (world units), set by the renderer; drives chunk streaming. */
  view = { x: 0, y: 0, halfW: 12, halfH: 8 };
  readonly chunks: ChunkStreamer;
  /**
   * Opening sequence. The base starts on the surface and drills straight down to the start cavern
   * (`offset` is its height above its final resting place), then deploys; play starts after.
   */
  intro = { phase: 'drill' as 'drill' | 'deploy' | 'done', t: 0, offset: 0 };
  /** The intro waits while this is set: the scene holds it until the loading screen is gone. */
  introHeld = true;
  /** Initial / last-loaded fluid (water, magma, oxygen, toxic) and temperature per cell. */
  readonly fluidInit = new Float32Array(CELLS * 4);
  readonly tempInit = new Float32Array(CELLS);

  private readonly terrainBody: RAPIER.RigidBody;
  private readonly chunkColliders = new Map<number, RAPIER.Collider[]>();
  private readonly marked = new Set<number>();
  private readonly claims = new Map<number, number>();
  private structuralAt = 0;
  private readbackAt = 0;
  /** Set by `advance`: a readback falls due here instead of being started (see `advance`). */
  private readbackDue: boolean | null = null;
  private emitterAt = 0;
  private carlCooldown = 20;
  private cogCooldown = 0;
  private deepestY: number;
  private oreDeliveries: number[] = [];
  private caveIns: { time: number; x: number; y: number; botIds: number[]; checked: boolean }[] = [];
  private quotaAnnounced = false;
  private pendingCheckAt = 0;
  private rangeWarnAt = 0;
  /** Path nodes the drones can fly to from the base (see updateReachability). */
  private readonly access = new Uint8Array(GW * GH);
  private reachAt = 0;
  private chunkAt = 0;
  private revealAt = 0;
  private stressMapAt = 0;
  private stressVersion = -1;
  private readonly warnedUnstable = new Map<string, number>();
  private strutsVersion = -1;
  private girdersVersion = -1;
  private girderEndsAt = 0;
  /** Bumped whenever girder cells come or go (girders, and ramps settling or swinging), for the depots' ramps. */
  private girderEdits = 0;
  private drillY = 0;
  private drillFxAt = 0;

  /**
   * `level` 'debug' loads the debug level: the deployed base in a big, braced cavern with its furnace
   * and vehicle depot already out, and 100 of every resource. 'faces' is the face demo (see
   * setUpFaceDemo); 'lines' the lines demo (see setUpLinesDemo).
   */
  static async create(seed?: number, level: Level = 'normal') {
    await RAPIER.init();
    return new Game(new WorldGen(seed, level === 'faces' ? 'normal' : level), level);
  }

  /** The debug level (see create). */
  get debug() { return this.level === 'debug'; }

  private constructor(gen: WorldGen, readonly level: Level = 'normal') {
    this.layout = gen.layout;
    this.terrain = new Terrain();
    this.lines = new ServiceLines(this.terrain);
    this.lines.walled = (k) => this.terrain.occupied[k] === 1 && !this.depotCell(k);
    this.physics = new RAPIER.World({ x: 0, y: -9.81 });
    this.terrainBody = this.physics.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.chunks = new ChunkStreamer(this.terrain, gen, this.fluidInit, this.tempInit, {
      loaded: (id) => this.chunkLoaded(id),
      fields: (id) => ({
        fluid: chunkRows(this.gpu?.fluidSnapshot ?? this.fluidInit, id, 4),
        temp: chunkRows(this.gpu?.tempSnapshot ?? this.tempInit, id, 1),
      }),
      unloaded: (id) => this.chunkUnloaded(id),
    });
    const layout = this.layout;
    this.view = { x: layout.depot.x, y: layout.depot.y + 1, halfW: 12, halfH: 8 };
    this.bases = [{ id: 'main', kind: 'main', x: layout.depot.x, y: layout.depot.y }];
    this.intro.offset = layout.surfaceY - layout.depot.y;
    this.drillY = layout.surfaceY + 0.5;
    for (const id of this.wantedChunks()) this.chunks.loadNow(id);
    gen.locate(this.terrain);
    this.rebuildColliders();
    this.terrain.structuralDirty = null;
    this.deepestY = layout.depot.y;
    this.reveal(layout.depot.x, layout.depot.y + 1, 9);

    this.spawnBot(false);
    // The base cavern struts from worldgen become real struts, as if bought: scrapped, they give
    // back what a strut costs.
    for (const i of layout.strutCols) {
      let j0 = -1, j1 = -1;
      for (let j = 0; j < H; j++) if (this.terrain.strut[cellIndex(i, j)]) { if (j0 < 0) j0 = j; j1 = j; }
      if (j0 >= 0) this.struts.push({ id: nextId++, i, j0, j1, broken: false, atRisk: false, cost: COST.strut.scrap });
    }
    this.info('Drilling down to the dig site…');
  }

  attachGpu(renderer: WebGPURenderer) {
    this.gpu = new GpuSim(renderer, this.terrain, this.fluidInit, this.tempInit);
    for (const id of this.chunks.resident) this.gpu.activate(id);
    this.gpu.setEmitters(this.emitters());
    if (this.level === 'debug') this.setUpDebug();
    if (this.level === 'vehicles') this.setUpShowroom();
    if (this.level === 'turns') this.setUpTurnDemo();
    if (this.level === 'faces') this.setUpFaceDemo();
    if (this.level === 'lines') this.setUpLinesDemo();
  }

  /**
   * The face demo (level 'faces'): the base deployed with both wings out and a full stockpile,
   * saying a line in each mood in turn, to watch its face act each one out.
   */
  private setUpFaceDemo() {
    this.skipIntro();
    this.skipTutorial();
    for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] = 100;
    this.digDepotSite();
    this.deployFurnace();
    this.deployDepot();
    this.voiceQueue = [];
    this.voice = null;
    this.faceDemoAt = this.time + 1;
  }

  /** The face demo's next line, and when it's due. */
  private faceDemoAt = Infinity;
  private faceDemoLine = 0;
  private updateFaceDemo() {
    if (this.time < this.faceDemoAt || this.voice) return;
    const [mood, text] = FACE_DEMO_LINES[this.faceDemoLine++ % FACE_DEMO_LINES.length];
    if (mood === 'sleepy') { this.lastSpoke = this.time - 60; this.faceDemoAt = this.time + 7; return; }
    this.say(text, mood);
    this.faceDemoAt = this.time + 1.2;
  }

  /**
   * The turn demo (level 'turns'): a vehicle for each way of turning round (see TURN_STYLES), short
   * wheelbase on the lower tier and long on the upper, each driving back and forth along its bay
   * and turning at each end.
   */
  private setUpTurnDemo() {
    this.skipIntro();
    this.skipTutorial();
    for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] = 100;
    const g = this.layout.gallery!;
    // The long one with every fitting, so each style shows what it does with all of them.
    const designs: VehicleDesign[] = [DEFAULT_DESIGN, { length: 'long', frame: 'heavy', cargo: 'large', drill: 'heavy', engine: 'heavy', droneBay: true }];
    designs.forEach((d, tier) => (Object.keys(TURN_STYLES) as TurnStyle[]).forEach((style, n) => {
      const x = g.x0 + (n + 0.5) * g.bayW, v = this.spawnVehicle({ x, y: g.floors[tier] + 0.45 }, -1, d, TURN_STYLES[style].name);
      v.turnStyle = style;
      v.demo = { x0: x - g.bayW * 0.22, x1: x + g.bayW * 0.22, wait: 1 + n * 0.25 };
    }));
    for (const id of this.wantedChunks()) this.chunks.loadNow(id);
    this.rebuildColliders();
    this.info('Turn demo: each vehicle drives back and forth, turning round its own way; short wheelbase below, long above. Click one to drive it yourself.');
  }

  /**
   * The vehicle showroom (level 'vehicles'): one vehicle of every design the panel would build,
   * parked in the gallery for comparing, and a depot at its left end to build more. Each chassis
   * (short light, short heavy, long light, long heavy duty, from the bottom) on as many tiers as
   * it takes (see showroomRows), and along them the cargo, drill, engine and bay, in that order of
   * slowest to fastest changing (see allDesigns). A heavier frame carries more fittings, and the
   * short chassis takes no large bin, so the long heavy-duty one has the most. Every part is
   * unlocked here, for its depot.
   */
  private setUpShowroom() {
    this.skipIntro();
    this.skipTutorial();
    for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] = 100;
    const g = this.layout.gallery!;
    let n = 0;
    showroomRows().forEach((row, tier) => row.designs.forEach((d, bay) => {
      const x = g.x0 + (bay + 0.5) * g.bayW, y = g.floors[tier];
      this.spawnVehicle({ x, y: y + 0.45 }, -1, d, `#${String(++n).padStart(2, '0')}`);
    }));
    // The showroom's depot can build any of them.
    for (const ids of Object.values(PART_TECH)) for (const id of Object.values(ids ?? {})) if (id) this.unlockWithPrereqs(id);
    // The gallery's chunks now, with their floors' colliders, or the vehicles parked where none
    // is loaded yet fall through before streaming gets to them.
    for (const id of this.wantedChunks()) this.chunks.loadNow(id);
    this.rebuildColliders();
    this.placeDepot(g.depot, g.floors[0] + 0.1);
    for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] = 100;
    this.info('Vehicle showroom: one of every buildable design, in the gallery right of the base. Hover one with Info (I) for its build; click one to drive it, or click the depot to design another.');
  }

  /** The debug level's start (see create): skip the intro and tutorial, build, stock up. */
  private setUpDebug() {
    this.skipIntro();
    this.skipTutorial();
    const fill = () => { for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] = 100; };
    fill();
    this.deployFurnace();
    this.deployDepot();
    fill();
    // The water arc done (outposts open), and every vehicle part unlocked, so any design can be tried out.
    this.waterPumped = WATER_SUPPLY;
    this.foundWater = true;
    for (const ids of Object.values(PART_TECH)) for (const id of Object.values(ids ?? {})) if (id) this.unlockWithPrereqs(id);
    this.unlockWithPrereqs('outposts');
    this.info('Debug level: 100 of everything, every vehicle part unlocked, the furnace and vehicle depot deployed. Click the depot (or press V) to design a vehicle.');
  }

  /**
   * The lines demo (level 'lines'): the debug level's start in a taller cavern, with pipes and
   * wires hung over it at all sorts of angles: runs from the base's ports out to two pumps, with
   * bends shallow and sharp, a hairpin, junctions of three and four, and wires sagging over long
   * spans and none on a straight drop.
   */
  private setUpLinesDemo() {
    this.setUpDebug();
    for (const id of this.wantedChunks()) this.chunks.loadNow(id);
    const d = this.layout.depot, ports = () => this.linePorts();
    const P = (x: number, y: number) => ({ x: d.x + x, y: d.y + y });
    /** A run through `pts` (relative to the base), each point snapping as the tools' drags do. */
    const run = (kind: ServiceKind, pts: { x: number; y: number }[]) => {
      for (let n = 1; n < pts.length; n++) {
        const a = this.lines.snap(kind, pts[n - 1].x, pts[n - 1].y, ports()), b = this.lines.snap(kind, pts[n].x, pts[n].y, ports());
        const error = this.lines.check(kind, a, b);
        if (error) console.warn(`lines demo: ${kind} ${n}: ${error}`);
        else this.lines.add(kind, a, b);
      }
    };
    const base = (kind: ServiceKind) => P(PORTS.base[kind].x, PORTS.base[kind].y);
    // Two pumps out on either side, piped back to the base and wired from it.
    for (const [x, y] of [[-6.2, 1.2], [4.4, 1.6]]) this.pumps.push({ id: nextId++, x: d.x + x, y: d.y + y, intake: { len: 0, port: null }, status: 'no pipe', flow: 0 });
    const port = (n: number, kind: ServiceKind) => ({ x: this.pumps[n].x + PORTS.pump[kind].x, y: this.pumps[n].y + PORTS.pump[kind].y });
    run('pipe', [base('pipe'), P(0.88, 2.4), P(2.2, 2.4), P(3.1, 3.3), P(5.2, 3.3), P(5.2, 1.58), port(1, 'pipe')]);
    run('pipe', [P(3.1, 3.3), P(3.1, 4.4), P(1.6, 4.4)]);
    run('wire', [base('wire'), P(-0.95, 2.6), P(-3.4, 2.9), P(-6.33, 2.9), port(0, 'wire')]);
    run('wire', [P(-0.95, 2.6), P(1.2, 3.0), P(3.6, 2.2), port(1, 'wire')]);
    // The left pump's pipe: a long way round, with a hairpin and a zigzag.
    run('pipe', [port(0, 'pipe'), P(-5.4, 1.18), P(-5.4, 3.6), P(-5.0, 3.6), P(-5.0, 2.2), P(-4.3, 2.8), P(-3.6, 2.2), P(-2.9, 3.4), P(-2.2, 3.4), P(-1.6, 4.0), P(0.5, 4.0), P(0.5, 2.4), P(0.88, 2.4)]);
    // A junction of four, its branches at odd angles, and a pipe crossing a wire without joining it.
    run('pipe', [P(-1.6, 4.0), P(-1.2, 4.9)]);
    run('pipe', [P(-1.6, 4.0), P(-2.3, 4.7)]);
    run('pipe', [P(-0.6, 2.2), P(-0.6, 3.2)]);
    // Wires: a long sagging span, a steep one, a straight drop, and a branch.
    run('wire', [P(-3.4, 2.9), P(-2.6, 4.8), P(2.8, 4.8), P(2.8, 3.8)]);
    run('wire', [P(-6.33, 2.9), P(-7.2, 4.2)]);
    this.lines.update();
    this.entityVersion++;
    this.voiceQueue = [];
    this.voice = null;
    this.info('Lines demo: pipes and wires hung point to point. With the Pipe or Wire tool out, the ports on the base and the pumps light up, and a line\'s ends snap to them, to other lines\' ends, and along them.');
  }

  // ---------------------------------------------------------------- chunk streaming

  /**
   * Chunks the game needs resident, most important first: the base and everything within dig
   * range, the drones and where they are headed, falling debris and cracking rock, then what
   * the camera sees (plus a margin), nearest the view centre first.
   */
  private wantedChunks() {
    const out: number[] = [];
    const seen = new Set<number>();
    const add = (x: number, y: number, rx: number, ry = rx) => {
      const ci0 = Math.max(0, Math.floor((x - rx) / (CHUNK * CELL))), ci1 = Math.min(CW - 1, Math.floor((x + rx) / (CHUNK * CELL)));
      const cj0 = Math.max(0, Math.floor((y - ry) / (CHUNK * CELL))), cj1 = Math.min(CH - 1, Math.floor((y + ry) / (CHUNK * CELL)));
      for (let cj = cj0; cj <= cj1; cj++) for (let ci = ci0; ci <= ci1; ci++) {
        const id = chunkId(ci, cj);
        if (!seen.has(id)) { seen.add(id); out.push(id); }
      }
    };
    for (const b of this.bases) { const c = digCenter(b); add(c.x, c.y, DIG_RADIUS + 2); }
    if (this.intro.phase !== 'done') {
      // The whole drill shaft, so it can be carved as the base descends.
      const d = this.layout.depot, top = this.layout.surfaceY + 1;
      add(d.x, (d.y + top) / 2, 2, (top - d.y) / 2 + 1);
    }
    for (const b of this.bots) {
      if (b.dead) continue;
      const p = b.body.translation();
      add(p.x, p.y, 3);
      if (b.target >= 0) add(cellCenter(b.target % W), cellCenter((b.target / W) | 0), 2);
    }
    for (const d of this.debris) { const p = d.body.translation(); add(p.x, p.y, 4); }
    for (const v of this.vehicles) { const p = v.body.translation(); add(p.x, p.y, 3); }
    for (const p of this.pendingCollapses) add(p.x, p.y, 4);
    const v = this.view, margin = CHUNK * CELL;
    const viewIds: number[] = [];
    const before = out.length;
    add(v.x, v.y, v.halfW + margin, v.halfH + margin);
    viewIds.push(...out.splice(before));
    const cx = (id: number) => ((id % CW) + 0.5) * CHUNK * CELL - v.x, cy = (id: number) => (Math.floor(id / CW) + 0.5) * CHUNK * CELL - v.y;
    viewIds.sort((a, b) => Math.hypot(cx(a), cy(a)) - Math.hypot(cx(b), cy(b)));
    return [...out, ...viewIds].slice(0, MAX_ACTIVE);
  }

  private chunkLoaded(id: number) {
    const t = this.terrain;
    const { i0, j0 } = origin(id);
    // Not a structural change: natural caves stay up until something disturbs them.
    t.markDirty(i0, j0, i0 + CHUNK - 1, j0 + CHUNK - 1, false);
    for (let j = j0; j < j0 + CHUNK; j++) for (let i = i0; i < i0 + CHUNK; i++) {
      const k = cellIndex(i, j);
      if (t.digMark[k] & DIG_BIT) this.marked.add(k);
    }
    if (this.gpu && !this.gpu.activate(id)) console.warn('No free GPU slot for chunk', id);
    this.gpu?.loadFields(i0, j0, CHUNK, chunkRows(this.fluidInit, id, 4), chunkRows(this.tempInit, id, 1));
    this.stressVersion = -1;
  }

  private chunkUnloaded(id: number) {
    const { i0, j0 } = origin(id);
    for (const c of this.chunkColliders.get(id) ?? []) this.physics.removeCollider(c, false);
    this.chunkColliders.delete(id);
    this.terrain.dirtyChunks.delete(id);
    this.gpu?.deactivate(id);
    // Placeholders replaced the chunk's rows; neighbours' meshes read across the border.
    this.terrain.solidRects.push({ i0, j0, i1: i0 + CHUNK - 1, j1: j0 + CHUNK - 1 });
    this.terrain.touchMarks(i0, j0, i0 + CHUNK - 1, j0 + CHUNK - 1);
    for (const [di, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      const ci = id % CW + di, cj = Math.floor(id / CW) + dj;
      if (ci >= 0 && cj >= 0 && ci < CW && cj < CH && this.chunks.isLoaded(chunkId(ci, cj))) this.terrain.meshDirty.add(chunkId(ci, cj));
    }
  }

  // ---------------------------------------------------------------- fog of war

  /** Mark cells within `radius` (world units) as explored. */
  reveal(x: number, y: number, radius: number) {
    const t = this.terrain, marks = t.digMark;
    const r = radius / CELL, ci = x / CELL, cj = y / CELL;
    let changed = false;
    for (let j = Math.max(0, Math.floor(cj - r)); j <= Math.min(H - 1, cj + r); j++) {
      for (let i = Math.max(0, Math.floor(ci - r)); i <= Math.min(W - 1, ci + r); i++) {
        const k = cellIndex(i, j);
        if (marks[k] & EXPLORED_BIT || Math.hypot(i + 0.5 - ci, j + 0.5 - cj) > r || !t.isLoadedCell(i, j)) continue;
        marks[k] |= EXPLORED_BIT;
        changed = true;
        if (!this.foundWater && this.gpu && this.gpu.fluidSnapshot[k * 4] > 0.5 && this.intro.phase === 'done') this.waterFound();
        if (!this.foundCopper && t.material[k] === Mat.Copper && t.density[k] > 0.5 && j < toCell(this.layout.depot.y) - COPPER_BELOW && this.intro.phase === 'done') this.copperFound();
      }
    }
    if (changed) t.touchMarks(Math.floor(ci - r), Math.floor(cj - r), Math.ceil(ci + r), Math.ceil(cj + r));
  }

  // ---------------------------------------------------------------- structural stress

  /**
   * Stress map for the integrity overlay and early warnings. Each ceiling's span as a fraction of
   * what its weakest material holds, highest mid-span, is written into the ceiling and the rock
   * above it. Ceilings in the drones' working area that pass STRESS_WARN get a warning.
   */
  private updateStressMap() {
    if (this.time < this.stressMapAt || (this.stressVersion === this.terrain.version + this.struts.length)) return;
    this.stressMapAt = this.time + 1;
    this.stressVersion = this.terrain.version + this.struts.length;
    const t = this.terrain, marks = t.digMark;
    let i0 = W, j0 = H, i1 = 0, j1 = 0;
    for (const id of this.chunks.resident) {
      const o = origin(id);
      i0 = Math.min(i0, o.i0); j0 = Math.min(j0, o.j0); i1 = Math.max(i1, o.i0 + CHUNK - 1); j1 = Math.max(j1, o.j0 + CHUNK - 1);
    }
    if (i1 < i0) return;
    for (let j = j0; j <= j1; j++) for (let k = j * W + i0; k <= j * W + i1; k++) marks[k] &= ~STRESS_MASK;
    const unstable: Unstable[] = [];
    for (const ceil of ceilings(t, { i0, j0, i1, j1 })) {
      if (!ceil.whole) continue;
      const ratio = ceil.span / ceil.maxSpan;
      if (ratio < 0.25) continue;
      const first = ceil.cols[0], mid = (first + ceil.cols[ceil.cols.length - 1]) / 2, half = Math.max(1, ceil.width / 2);
      for (const i of ceil.cols) {
        const centred = 1 - Math.abs(i - mid) / half;
        let s = Math.min(1, ratio * (0.6 + 0.4 * centred));
        for (let j = ceil.rowOf.get(i)!, n = 0; n < 5 && j < H && t.density[cellIndex(i, j)] > ISO; j++, n++, s *= 0.85) {
          const k = cellIndex(i, j);
          const q = Math.round(s * STRESS_MAX);
          if (q > ((marks[k] & STRESS_MASK) >> STRESS_SHIFT)) marks[k] = (marks[k] & ~STRESS_MASK) | (q << STRESS_SHIFT);
        }
      }
      const x = cellCenter(Math.round(mid)), y = cellCenter(ceil.rowOf.get(ceil.cols[Math.floor(ceil.cols.length / 2)])!);
      if (ratio >= STRESS_WARN && ratio <= 1 && this.bases.some((b) => dist({ x, y }, digCenter(b)) <= DIG_RADIUS + 3)) {
        unstable.push({ key: `${Math.round(x / 2)}:${Math.round(y / 2)}`, x, y, ratio });
      }
    }
    t.touchMarks(i0, j0, i1, j1);
    for (const u of unstable) {
      if ((this.warnedUnstable.get(u.key) ?? -Infinity) > this.time - 60) continue;
      this.warnedUnstable.set(u.key, this.time);
      this.warn(`Structural warning: a ceiling is at ${Math.round(u.ratio * 100)}% of its safe span. Add a strut before it gives.`, 'structural');
    }
    this.unstable = unstable;
  }

  // ---------------------------------------------------------------- opening sequence

  /** Drill down: carve the shaft ahead of the base, throw rock and sparks, then deploy. */
  private updateIntro(dt: number) {
    const intro = this.intro, d = this.layout.depot;
    intro.t += dt;
    if (intro.phase === 'drill') {
      intro.offset = Math.max(0, intro.offset - DRILL_SPEED * dt);
      this.carveShaft(d.y + intro.offset - 0.25);
      this.shake = Math.max(this.shake, 0.25);
      if (this.time >= this.drillFxAt && this.gpu) {
        this.drillFxAt = this.time + 0.05;
        const y = d.y + intro.offset - 0.3;
        const k = cellIndex(toCell(d.x), Math.max(0, toCell(y - 0.4)));
        this.gpu.burst(d.x + (Math.random() - 0.5) * 2, y, 24, this.terrain.material[k] || Mat.Dirt, 3, 0.3);
        this.gpu.burst(d.x + (Math.random() - 0.5) * 1.6, y, 8, ParticleKind.Spark, 4, 0.1);
        if (Math.random() < 0.15) rumble(0.6);
      }
      if (intro.offset === 0) {
        intro.phase = 'deploy';
        intro.t = 0;
        this.shake = 0.8;
        rumble(2.5);
        this.gpu?.burst(d.x, d.y + 0.1, 160, Mat.Dirt, 3, 1.1);
        this.gpu?.burst(d.x - 0.12, d.y + 1.24, 60, ParticleKind.Steam, 1.6, 0.05);
        this.info('Touchdown. Deploying the base.');
      }
    } else if (intro.phase === 'deploy' && intro.t >= DEPLOY_TIME) {
      this.finishIntro();
    }
  }

  /**
   * Carve the shaft from the last drilled height down to `y`, as wide as the base. It stops short
   * of the cavern floor: once the drill breaks into the cavern there is nothing left to cut.
   */
  private carveShaft(y: number) {
    const d = this.layout.depot;
    const lowest = d.y + 1.3;
    for (; this.drillY > Math.max(y, lowest); this.drillY -= 0.2) this.terrain.carve(d.x, this.drillY, 1.25, 4);
  }

  private finishIntro() {
    const d = this.layout.depot;
    this.carveShaft(d.y - 0.25);
    this.intro = { phase: 'done', t: 0, offset: 0 };
    // The boiler house is a building drones route around (they dock on its roof, above this).
    this.occupy(d.x - HUB.w / 2 - 0.1, d.y, d.x + HUB.w / 2 + 0.1, d.y + HUB.h, 1);
    // Drones rode down on their pads; make sure they're on them (skipping jumps the base down).
    for (const bot of this.bots) bot.body.setTranslation(this.slotOf(bot), true);
    this.reveal(d.x, d.y + 1, 9);
    this.entityVersion++;
    this.pushLog('Shift started. Oxygen is strictly optional.', 'info');
    this.pushLog(`Quarterly quota: ${QUOTA} copper plates. Management believes in you, statistically.`, 'info');
    // K.O.I. opens the tutorial (see TUTORIAL), or just says hello.
    const step = TUTORIAL[this.tutorial.step];
    this.say(step ? step.text : 'Shift started. Mark rock to dig and the drone will mine it.', 'happy');
  }

  /** Jump straight to the deployed base (the intro's skip button, and tests). */
  skipIntro() {
    if (this.intro.phase === 'done') return;
    for (const id of this.wantedChunks()) this.chunks.loadNow(id);
    this.finishIntro();
  }

  // ---------------------------------------------------------------- strut dig confirmation

  /**
   * The area around a strut whose dig orders are held while the player decides: its column
   * (± 1.5m) from 4m below its bottom plate to 4m above its top plate.
   */
  private strutArea(s: Strut) {
    const pad = 6;
    return { i0: s.i - pad, i1: s.i + pad, j0: Math.max(0, s.j0 - MAX_STRUT_CELLS - 2), j1: Math.min(H - 1, s.j1 + MAX_STRUT_CELLS + 2) };
  }

  /** Pin the confirmation to the held dig orders: the middle of those around the struts. */
  private anchorStrutConfirm() {
    const c = this.strutConfirm;
    if (!c) return;
    let sx = 0, sy = 0, n = 0;
    for (const k of this.marked) {
      if (!(this.terrain.digMark[k] & DIG_BIT) || !this.heldForStrut(k)) continue;
      sx += cellCenter(k % W); sy += cellCenter((k / W) | 0); n++;
    }
    if (n) { c.x = sx / n; c.y = sy / n; }
  }

  private heldForStrut(k: number) {
    if (!this.strutConfirm) return false;
    const i = k % W, j = (k / W) | 0;
    return this.strutConfirm.strutIds.some((id) => {
      const s = this.struts.find((o) => o.id === id);
      if (!s) return false;
      const a = this.strutArea(s);
      return i >= a.i0 && i <= a.i1 && j >= a.j0 && j <= a.j1;
    });
  }

  /** The player's answer: dig anyway, or cancel the dig orders around the threatened struts. */
  resolveStrutConfirm(dig: boolean) {
    const confirm = this.strutConfirm;
    this.strutConfirm = null;
    if (!confirm || dig) return;
    const t = this.terrain, marks = t.digMark;
    for (const id of confirm.strutIds) {
      const s = this.struts.find((o) => o.id === id);
      if (!s) continue;
      const a = this.strutArea(s);
      for (let j = a.j0; j <= a.j1; j++) for (let i = Math.max(0, a.i0); i <= Math.min(W - 1, a.i1); i++) {
        const k = cellIndex(i, j);
        if (!(marks[k] & DIG_BIT)) continue;
        marks[k] &= ~(DIG_BIT | REACH_BIT);
        this.marked.delete(k);
      }
      t.touchMarks(a.i0, a.j0, a.i1, a.j1);
    }
    this.updateStruts(true);
    this.reachAt = 0;
    this.info('Cancelled the dig orders around the strut.');
  }

  // ---------------------------------------------------------------- tutorial

  skipTutorial() {
    const step = TUTORIAL[this.tutorial.step];
    this.tutorial = { ...this.tutorial, step: TUTORIAL.length, skipped: true };
    // K.O.I. stops explaining.
    if (step && this.voice?.text === step.text) this.voice = null;
    this.voiceQueue = this.voiceQueue.filter((l) => l.text !== step?.text);
  }

  /** Record something the player did that a checklist item watches for (e.g. 'saw:base'). */
  tutorialNote(flag: string) {
    this.tutorial.flags.add(flag);
  }

  /**
   * Where K.O.I.'s scans point, while an objective is to find something: the nearest water during
   * Find water, the copper deposit below the base during More copper. The HUD points the way to it
   * from the screen's edge until it's found.
   */
  get scanHint(): { x: number; y: number; what: 'water' | 'copper' } | null {
    const step = TUTORIAL[this.tutorial.step]?.title, d = this.layout.depot;
    const nearest = (spots: Vec[]) => spots.reduce<Vec | null>((best, p) => (!best || dist(p, d) < dist(best, d) ? p : best), null);
    if (step === 'Find water' && !this.foundWater) {
      const at = nearest(this.layout.pockets.filter((p) => p.fluid === Fluid.Water).map((p) => ({ x: (p.x + 0.5) * CELL, y: (p.y + 0.5) * CELL })));
      return at && { ...at, what: 'water' };
    }
    if (step === 'More copper' && !this.foundCopper) {
      const at = nearest(this.layout.deposits.filter((p) => p.mat === Mat.Copper && p.y < d.y - COPPER_BELOW * CELL));
      return at && { x: at.x, y: at.y, what: 'copper' };
    }
    return null;
  }

  /** Move to the next step (when its checklist is complete, or the player skips it). */
  tutorialNext() {
    const t = this.tutorial;
    if (t.step >= TUTORIAL.length) return;
    t.step++;
    Object.assign(t, { checked: [], view0: null, doneAt: null });
    const next = TUTORIAL[t.step];
    if (next) { this.pushLog(`${next.objective ? 'New objective' : 'Tutorial'}: ${next.title}.`, 'info'); this.say(next.text, 'happy'); }
    else this.info('That\'s the basics. The quarry is yours, and I\'ll be right here.', undefined, 'elated');
  }

  /** Tick checklist items as they're done; advance a beat after the last one so it can be seen. */
  private updateTutorial() {
    const t = this.tutorial, step = TUTORIAL[t.step];
    if (!step || this.intro.phase !== 'done') return;
    t.view0 ??= { x: this.view.x, y: this.view.y, halfH: this.view.halfH };
    step.items.forEach((item, n) => {
      if (t.checked[n] || !item.done(this, t)) return;
      t.checked[n] = true;
      chirp(1, 2);
    });
    if (t.doneAt === null && step.items.every((_, n) => t.checked[n])) {
      t.doneAt = this.time;
      // K.O.I. is pleased (the next step's line follows a moment later).
      this.say(KOI_CHEERS[Math.floor(Math.random() * KOI_CHEERS.length)], 'elated');
    }
    if (t.doneAt !== null && this.time - t.doneAt > 1.2) this.tutorialNext();
  }

  // ---------------------------------------------------------------- strut upkeep

  /**
   * The open run of column i around a strut's cells, grown up and down until it hits rock (cells
   * with dig orders count as already dug when `withOrders` is set). `ok` when both ends are solid
   * within the strut's maximum length.
   */
  private strutSpan(s: Strut, withOrders: boolean) {
    const t = this.terrain;
    const open = (j: number) => t.isOpen(s.i, j) || (withOrders && (t.digMark[cellIndex(s.i, j)] & DIG_BIT) !== 0);
    let a = s.j0, b = s.j1;
    while (a > 0 && open(a - 1) && b - a < MAX_STRUT_CELLS) a--;
    while (b < H - 1 && open(b + 1) && b - a < MAX_STRUT_CELLS) b++;
    const ok = b - a + 1 <= MAX_STRUT_CELLS && !open(a - 1) && !open(b + 1) && t.isSolid(s.i, a - 1) && t.isSolid(s.i, b + 1);
    return { a, b, ok };
  }

  /**
   * Struts follow the rock: when the ground under a plate (or the rock above one) is dug away,
   * the strut telescopes to the new floor or ceiling. If that would take it past its maximum
   * length it gives up and stops supporting anything until the gap is short enough again.
   */
  private updateStruts(force = false) {
    const t = this.terrain;
    if (!force && this.strutsVersion === t.version) return;
    this.strutsVersion = t.version;
    for (const s of this.struts) {
      if (!t.isLoadedCell(s.i, s.j0)) continue;
      const span = this.strutSpan(s, false);
      if (span.ok) {
        if (span.a !== s.j0 || span.b !== s.j1 || s.broken) {
          for (let j = span.a; j <= span.b; j++) t.strut[cellIndex(s.i, j)] = 1;
          if (s.broken) this.info('A strut is braced again.', 'strut');
          s.j0 = span.a; s.j1 = span.b; s.broken = false;
          this.entityVersion++;
        }
      } else if (!s.broken) {
        s.broken = true;
        for (let j = s.j0; j <= s.j1; j++) t.strut[cellIndex(s.i, j)] = 0;
        this.entityVersion++;
        this.warn('A strut was dug out and is no longer supporting the ceiling.', 'strut');
        // Whatever it held up needs re-checking.
        const r = t.structuralDirty, i0 = s.i - 2, i1 = s.i + 2, j0 = s.j0 - 2, j1 = s.j1 + 2;
        t.structuralDirty = r ? { i0: Math.min(r.i0, i0), j0: Math.min(r.j0, j0), i1: Math.max(r.i1, i1), j1: Math.max(r.j1, j1) } : { i0, j0, i1, j1 };
      }
      s.atRisk = !s.broken && !this.strutSpan(s, true).ok;
    }
  }

  // ---------------------------------------------------------------- environment queries

  env(x: number, y: number): Env {
    const i = Math.min(W - 1, Math.max(0, toCell(x))), j = Math.min(H - 1, Math.max(0, toCell(y)));
    const k = cellIndex(i, j);
    const f = this.gpu?.fluidSnapshot ?? this.fluidInit;
    const t = this.gpu?.tempSnapshot ?? this.tempInit;
    return { water: f[k * 4], magma: f[k * 4 + 1], o2: f[k * 4 + 2], toxic: f[k * 4 + 3], temp: t[k] };
  }

  /** Height of the floor under x, searching from roughly height y. */
  floorY(x: number, y: number) {
    const i = toCell(x);
    let j = toCell(y + 0.3);
    while (j > 0 && this.terrain.isClear(i, j - 1)) j--;
    while (j < H - 1 && !this.terrain.isClear(i, j)) j++;
    return j * CELL;
  }

  get quota() { return QUOTA; }
  canAfford(cost: Cost) {
    return Object.entries(cost).every(([k, v]) => this.resources[k as Resource] >= (v ?? 0));
  }
  private pay(cost: Cost) {
    if (!this.canAfford(cost)) return false;
    for (const [k, v] of Object.entries(cost)) this.resources[k as Resource] -= v ?? 0;
    return true;
  }

  // ---------------------------------------------------------------- logging & emotes

  private pushLog(text: string, kind: LogEntry['kind']) {
    this.log.push({ id: nextId++, time: this.time, text, kind });
    if (this.log.length > 40) this.log.shift();
  }
  /** Alert categories switched on (see ALERTS); the Settings dialog edits this. */
  alerts: Record<AlertKind, boolean> = { caveIn: true, structural: true, strut: true, drones: true, chatter: true, hints: true };
  /** True while the main menu is open: nothing in the world moves. */
  paused = false;

  /** A log line, which the base also says through its face, cheerfully unless `mood` says otherwise. */
  info(text: string, kind?: AlertKind, mood: Mood = 'happy') {
    if (kind && !this.alerts[kind]) return;
    this.pushLog(text, 'info');
    this.say(text, mood);
  }
  /** A warning: the base says it worried, alarmed for cave-ins, puzzled at an order it can't carry out. */
  warn(text: string, kind?: AlertKind) {
    if (kind && !this.alerts[kind]) return;
    this.pushLog(text, 'warn');
    this.say(text, kind === 'caveIn' ? 'alarmed' : kind === 'hints' ? 'puzzled' : 'worried');
    chirp(-1, 2);
  }

  /**
   * Queue a line for the base's face. It talks at a steady pace and holds each line a moment
   * after; a backlog keeps only the latest few, so it never falls far behind the log.
   */
  say(text: string, mood: Mood) {
    this.voiceQueue.push({ text, mood });
    if (this.voiceQueue.length > 3) this.voiceQueue.shift();
    if (!this.voice || this.time >= this.voice.talkUntil + 0.6) this.nextLine();
  }

  private nextLine() {
    const line = this.voiceQueue.shift();
    if (!line) return;
    // Typed out briskly (75 characters a second, 2.5s at most), then left up long enough to read.
    const talk = Math.min(2.5, 0.25 + line.text.length / 75), read = Math.max(2.5, line.text.length / 40);
    this.voice = { id: nextId++, ...line, at: this.time, talkUntil: this.time + talk, until: this.time + talk + read };
    this.lastSpoke = this.time;
  }

  // ---------------------------------------------------------------- K.O.I.

  /**
   * K.O.I. (the base's helper AI, on its face) can hold a conversation: lines the player steps
   * through by clicking its bubble (`koiNext`). It can also make an offer (`koiOffer`), which waits
   * in the bubble for the player to take it up (`koiClick`) or leave it; taking it up starts the
   * conversation its `accept` returns.
   */
  koiTalk: { lines: { text: string; mood: Mood }[]; n: number } | null = null;
  koiOffer: { id: string; text: string; until: number; accept: () => { text: string; mood: Mood }[] } | null = null;

  /** Start a conversation: K.O.I. says the first line, and the player clicks through the rest. */
  koiConverse(lines: { text: string; mood: Mood }[]) {
    if (!lines.length) return;
    this.koiTalk = { lines, n: 0 };
    this.koiOffer = null;
    this.voiceQueue = [];
    this.voice = null;
    this.say(lines[0].text, lines[0].mood);
  }

  /** Make an offer, once: it waits in K.O.I.'s bubble for `ttl` seconds unless taken up. */
  makeKoiOffer(id: string, text: string, accept: () => { text: string; mood: Mood }[], ttl = 30) {
    if (this.koiTalk) return;
    this.koiOffer = { id, text, until: this.time + ttl, accept };
    this.say(text, 'worried');
    this.pushLog(text, 'info');
  }

  /** The next line of the conversation, or the end of it. */
  koiNext() {
    const t = this.koiTalk;
    if (!t) return;
    t.n++;
    if (t.n >= t.lines.length) { this.koiTalk = null; this.voice = null; return; }
    this.voiceQueue = [];
    this.voice = null;
    this.say(t.lines[t.n].text, t.lines[t.n].mood);
  }

  /** The player clicked K.O.I.'s bubble: take up its offer, or move the conversation on. */
  koiClick() {
    const offer = this.koiOffer;
    if (offer) { this.koiOffer = null; this.koiConverse(offer.accept()); return; }
    this.koiNext();
  }

  /** Turn down K.O.I.'s offer. */
  koiDismiss() { this.koiOffer = null; }

  private updateVoice() {
    if (this.koiOffer && this.time >= this.koiOffer.until) this.koiOffer = null;
    const v = this.voice;
    if (!v) return;
    if (this.voiceQueue.length && this.time >= v.talkUntil + 0.6) this.nextLine();
    else if (this.time >= v.until) this.voice = null;
  }

  emote(bot: Bot | undefined, id: EmoteId, cooldown = 0) {
    if (!this.alerts.chatter) return;
    if (bot) {
      const last = bot.emoteAt[id] ?? -Infinity;
      if (this.time - last < cooldown) return;
      bot.emoteAt[id] = this.time;
    }
    const e = EMOTES[id];
    const pos = bot ? bot.body.translation() : { x: 0, y: 0 };
    this.bubbles.push({ id: nextId++, text: e.text, bot, x: pos.x, y: pos.y, ttl: 3.2 });
    this.pushLog(`${bot ? bot.name : 'Crew'}: "${e.text}"`, 'emote');
    chirp(e.mood, 4);
  }

  private randomBot(near?: Vec, radius = Infinity) {
    const alive = this.bots.filter((b) => !b.dead && (!near || dist(b.body.translation(), near) < radius));
    return alive[Math.floor(Math.random() * alive.length)];
  }

  // ---------------------------------------------------------------- player actions

  /**
   * Apply the current tool at a world position. `drag` is true for painting while held. `pick` is
   * what the pointer's ray hit first among the models (see render/pick.ts), null for nothing: Scrap
   * and Select act on that when it's given, rather than on what's round (x, y).
   */
  useTool(x: number, y: number, drag: boolean, pick?: Picked | null) {
    if (this.intro.phase !== 'done') return;
    if (this.driving?.winch.aim) { if (!drag) this.fireWinch(this.driving, x, y); return; }
    switch (this.tool) {
      case 'select': if (!drag) this.selectAt(x, y, pick); break;
      case 'dig': this.designate(x, y, BRUSH.dig, true); break;
      case 'level':
        if (!drag || this.levelLock === null) this.levelLock = this.levelRow(x, y);
        this.designate(x, y, BRUSH.dig, true, this.levelLock);
        break;
      case 'cancel': this.designate(x, y, BRUSH.cancel, false); break;
      case 'strut': if (!drag) this.placeStrut(x, y); break;
      case 'girder': case 'ramp':
        if (!drag) this.girderDrag = { x0: x, y0: y, x1: x };
        else if (this.girderDrag) this.girderDrag.x1 = x;
        break;
      case 'outpost': if (!drag) this.placeOutpost(x, y); break;
      case 'pipe': case 'wire': this.dragService(this.tool, x, y, drag); break;
      case 'pump': if (!drag) this.placePump(x, y); break;
      case 'beacon': if (!drag) this.placeBeacon(x, y); break;
      case 'scrap': if (!drag) this.scrapAt(x, y, pick); break;
    }
  }

  /** Right-click: back to the plain Select cursor, dropping any drag and getting out of a vehicle. */
  resetCursor() {
    if (this.intro.phase !== 'done') return;
    // Right-click lets a readied or hooked winch go, before it gets out of the vehicle.
    const w = this.driving?.winch;
    if (w && (w.aim || w.anchor)) { this.releaseWinch(this.driving!); return; }
    const tool = this.tool;
    this.tool = 'select';
    this.girderDrag = null;
    this.serviceDrag = null;
    // With a tool in hand it only puts the tool down (still driving); with the plain cursor, it gets out.
    if (this.driving && tool !== 'select') return;
    this.driving = null;
    this.designing = null;
    this.drive.drill = false;
  }

  /** The mouse button came up: a dragged-out girder is built. */
  toolUp(x?: number) {
    this.levelLock = null;
    if (this.serviceDrag) { this.layService(); return; }
    const drag = this.girderDrag;
    this.girderDrag = null;
    if (!drag) return;
    if (this.tool === 'girder') this.placeGirder(drag.x0, drag.y0, x ?? drag.x1);
    else if (this.tool === 'ramp') this.placeRamp(drag.x0, drag.y0, x ?? drag.x1);
  }

  /** The plain cursor: click a vehicle to drive it (or switch to it), a ramp to swing it, a depot to design there. */
  private selectAt(x: number, y: number, pick?: Picked | null) {
    const picked = <T extends { id: number }>(kind: Picked['kind'], list: T[]) => (pick?.kind === kind ? list.find((o) => o.id === pick.id) : undefined);
    const v = pick !== undefined ? picked('vehicle', this.vehicles) : this.vehicleAt(x, y);
    const ramp = v ? undefined : pick !== undefined ? picked('ramp', this.ramps) : this.rampAt(x, y);
    if (ramp) return this.toggleRamp(ramp);
    // A depot (anywhere but its vehicle) opens its design panel; anywhere else closes it.
    const depot = v ? undefined : pick !== undefined ? picked('depot', this.depots) : this.depotAt(x, y);
    if (depot) return this.openDesigner(depot.id);
    this.designing = null;
    // Driving, a click on nothing in particular keeps driving: right-click gets out (resetCursor).
    if (!v || v === this.driving) return;
    this.driving = v;
    // A tank's hose stays as it was left; Space raises or lowers it.
    this.drive.drill = v?.design.cargo === 'tank' ? v.hose.down : false;
    if (v) this.info(`Driving ${v.name}. ${this.drivingHint(v)}`, 'hints');
  }

  /** The controls for a vehicle, as it's fitted and as far as research goes. */
  private drivingHint(v: Vehicle) {
    const keys = ['A/D drive'];
    if (v.design.drill !== 'none') keys.push('W/S aim the drill', 'Space starts and stops the drill');
    if (v.design.cargo !== 'tank' && this.researched.has('tipper')) keys.push('E tips out the bin');
    keys.push('Q turns it round', 'right-click gets out');
    return `${keys.join(', ')}.`;
  }

  /**
   * Scrap tool: whatever `pick` is (the first model along the pointer's ray), or without one,
   * whatever is round (x, y): a vehicle, a ramp, a girder, a strut, a pump, a beacon or the lines.
   */
  scrapAt(x: number, y: number, pick?: Picked | null) {
    if (pick !== undefined) return this.scrapPicked(pick);
    const v = this.vehicleAt(x, y);
    if (v) return this.scrapVehicle(v);
    const ramp = this.rampAt(x, y);
    if (ramp) return this.scrapRamp(ramp);
    const g = this.girderAt(x, y);
    if (g) return this.scrapGirder(g);
    if (this.strutAt(x, y)) return this.scrapStrut(x, y);
    const pump = this.pumpAt(x, y);
    if (pump) return this.scrapPump(pump);
    const beacon = this.beaconAt(x, y);
    if (beacon) return this.scrapBeacon(beacon);
    const span = this.lines.spanNear(x, y, CELL * 1.5);
    if (span) return this.scrapSpan(span.id);
    this.warn('Nothing there to scrap.', 'hints');
  }

  private scrapPicked(pick: Picked | null) {
    const find = <T extends { id: number }>(list: T[]) => list.find((o) => o.id === pick!.id);
    const k = pick?.kind;
    const v = k === 'vehicle' && find(this.vehicles), ramp = k === 'ramp' && find(this.ramps), g = k === 'girder' && find(this.girders);
    const s = k === 'strut' && find(this.struts), pump = k === 'pump' && find(this.pumps), beacon = k === 'beacon' && find(this.beacons);
    if (v) return this.scrapVehicle(v);
    if (ramp) return this.scrapRamp(ramp);
    if (g) return this.scrapGirder(g);
    if (s) return this.scrapStrut(pick!.x, pick!.y, s);
    if (pump) return this.scrapPump(pump);
    if (beacon) return this.scrapBeacon(beacon);
    const span = (k === 'pipe' || k === 'wire') && this.lines.spans.get(pick!.id);
    if (span) return this.scrapSpan(span.id);
    this.warn(k === 'depot' ? 'Depots can\'t be scrapped.' : 'Nothing there to scrap.', 'hints');
  }

  // ---------------------------------------------------------------- beacons and vehicle programs

  /** Marker posts vehicle programs drive to (see program.ts). */
  beacons: Beacon[] = [];
  /** The depot whose vehicle's program is open on the breadboard, if any. */
  programming: number | null = null;
  private boardTalked = false;

  /** Where a beacon would stand for a click at (x, y): on the floor under it, in open cave. */
  beaconSite(x: number, y: number): { x: number; y: number; error?: string } {
    const t = this.terrain, i = toCell(x);
    let j = toCell(y);
    if (!t.inBounds(i, j) || !t.isOpen(i, j)) return { x, y, error: 'A beacon stands in open cave, on the floor' };
    for (let n = 0; n < 24 && j > 0 && t.isOpen(i, j - 1); n++) j--;
    if (j <= 0 || t.isOpen(i, j - 1)) return { x, y, error: 'There\'s no floor under it' };
    const at = { x: (i + 0.5) * CELL, y: j * CELL };
    if (this.beacons.some((b) => Math.abs(b.x - at.x) < 0.3 && Math.abs(b.y - at.y) < 0.5)) return { ...at, error: 'There\'s a beacon there already' };
    return at;
  }

  placeBeacon(x: number, y: number) {
    if (!this.researched.has('programming')) return this.warn('Beacons mark places for vehicle programs: research Circuit programming first.', 'hints');
    const site = this.beaconSite(x, y);
    if (site.error) return this.warn(`${site.error}.`, 'hints');
    if (!this.pay(BEACON.cost)) return this.warn(`A beacon takes ${costText(BEACON.cost)}.`, 'hints');
    let n = 1;
    while (this.beacons.some((b) => b.n === n)) n++;
    this.beacons.push({ id: nextId++, n, x: site.x, y: site.y });
    this.entityVersion++;
    chirp(1, 3);
    this.info(`Beacon ${n} set. Vehicle programs can drive to it.`, 'hints');
  }

  beaconAt(x: number, y: number) { return this.beacons.find((b) => Math.abs(b.x - x) < 0.2 && y > b.y - 0.1 && y < b.y + 0.7); }

  private scrapBeacon(b: Beacon) {
    this.beacons = this.beacons.filter((o) => o !== b);
    for (const [k, n] of Object.entries(BEACON.cost)) this.resources[k as Resource] += n ?? 0;
    this.entityVersion++;
    this.info(`Beacon ${b.n} taken down.`);
  }

  /** Open the breadboard on a depot's vehicle program, or close it (null). */
  openProgram(depotId: number | null) {
    if (depotId === null) { this.programming = null; return; }
    if (!this.researched.has('programming')) return this.warn('Research Circuit programming to program vehicles.', 'hints');
    if (!this.depots.some((d) => d.id === depotId)) return;
    this.programming = depotId;
    this.designing = null;
    if (!this.boardTalked) { this.boardTalked = true; this.koiConverse(BOARD_TALK); }
  }

  /** The breadboard's edits to a depot's program. A running vehicle whose chip is pulled stops. */
  setProgram(depotId: number, p: Program) {
    const d = this.depots.find((o) => o.id === depotId);
    if (!d) return;
    const ids = new Set(p.chips.map((c) => c.id));
    d.program = {
      chips: p.chips.map((c) => ({ ...c })),
      wires: p.wires.filter((w) => (w.from === RAIL || ids.has(w.from)) && ids.has(w.to)),
      start: p.start !== null && ids.has(p.start) ? p.start : null,
    };
    const v = this.vehicleOf(d);
    if (v?.auto.running && !ids.has(v.auto.chip ?? -1)) this.stopProgram(v, 'the chip it was running was unplugged');
  }

  /** What a vehicle carries, as programs care: a drill, a tank. */
  private fitOf(v: Vehicle) { return { drill: v.design.drill !== 'none', tank: v.design.cargo === 'tank' }; }

  /** Start (or stop) a depot's vehicle on its program. Starting it lets go of the wheel. */
  runProgram(depotId: number, run = true) {
    const d = this.depots.find((o) => o.id === depotId), v = d && this.vehicleOf(d);
    if (!d || !v) return this.warn('That depot has no vehicle out to run its program.', 'hints');
    if (!run) { if (v.auto.running) this.stopProgram(v); return; }
    const error = programError(d.program, this.fitOf(v), new Set(this.beacons.map((b) => b.id)));
    if (error) return this.warn(`${error}.`, 'hints');
    v.auto = { ...idleAuto(), running: true, full: this.cargoFull(v) };
    v.stuck.samples = [];
    if (this.driving === v) { this.driving = null; this.drive.drill = false; }
    this.enterChip(v, d, d.program.start!);
    if (v.auto.running) this.info(`${v.name} is running its program.`);
  }

  /** Stop a vehicle's program: `why` it halted (K.O.I. says so), or stopped by the player. */
  private stopProgram(v: Vehicle, why?: string) {
    v.auto = { ...idleAuto(), halted: why ?? null };
    v.hose.down = false;
    if (why) this.warn(`${v.name} halted: ${why}.`);
    else this.info(`${v.name} stopped its program.`);
  }

  /** Is its bin (or tank) full? */
  private cargoFull(v: Vehicle) {
    return v.design.cargo === 'tank' ? v.water >= v.stats.tank - 0.05 : bucketTotal(v) >= this.bucketCap(v) - 1e-6;
  }

  /** Move a vehicle's program onto chip `id`: a Halt stops it there, a Resume goes back to what an interrupt broke off. */
  private enterChip(v: Vehicle, d: Depot, id: number, depth = 0): void {
    const a = v.auto, chip = d.program.chips.find((c) => c.id === id);
    if (!chip) return this.stopProgram(v, 'a wire leads to a chip that isn\'t there');
    if (depth > 8) return this.stopProgram(v, 'its Resume chips go round in a loop');
    a.chip = id;
    a.t = 0;
    v.hose.down = chip.kind === 'fill';
    if (chip.kind === 'halt') return this.stopProgram(v, 'it reached a Halt chip');
    if (chip.kind === 'resume') {
      const back = a.resume;
      a.resume = null;
      if (back === null) return this.stopProgram(v, 'it reached a Resume chip with nothing to go back to');
      return this.enterChip(v, d, back, depth + 1);
    }
  }

  /**
   * A signal on a chip's pin (or the interrupt rail's, RAIL): follow its wire to the next chip.
   * An interrupt remembers the chip it broke off, for a Resume. A chip's pin with nothing wired
   * to it halts the program; an interrupt with nothing wired is ignored (but Stuck halts).
   */
  private signal(v: Vehicle, d: Depot, from: number, pin: Signal) {
    const wire = d.program.wires.find((w) => w.from === from && w.pin === pin);
    if (!wire) {
      if (from !== RAIL) {
        const chip = d.program.chips.find((c) => c.id === from)!;
        this.stopProgram(v, `nothing is wired to ${chipLabel(chip, this.beaconNumbers)}'s ${SIGNAL_NAMES[pin]} pin`);
      } else if (pin === 'stuck') this.stopProgram(v, 'it\'s stuck. Take the wheel to free it, or wire the Stuck interrupt to a handler');
      return;
    }
    if (from === RAIL) v.auto.resume = v.auto.chip;
    this.enterChip(v, d, wire.to);
  }

  /** Each beacon's number, by its id. */
  get beaconNumbers() { return new Map(this.beacons.map((b) => [b.id, b.n])); }

  /**
   * A vehicle's autopilot: the input its program's current chip gives it this frame, through the
   * same controls the player uses (so the physics, the drill, stuck detection and the winch all
   * work as they do driven), and the signals it raises. Paused while the player has the wheel.
   */
  private autoInput(v: Vehicle, dt: number) {
    const idle = { throttle: 0, tilt: 0, drill: false };
    const a = v.auto, d = this.depots.find((o) => o.id === v.depotId);
    if (!d) { this.stopProgram(v, 'its depot is gone'); return idle; }
    const chip = d.program.chips.find((c) => c.id === a.chip);
    if (!chip) { this.stopProgram(v, 'the chip it was running was unplugged'); return idle; }
    if (a.driven) { a.driven = false; this.enterChip(v, d, chip.id); v.stuck.samples = []; return idle; }
    a.t += dt;
    // Interrupts first: the cargo filling up (unless this chip has a Full pin of its own), stuck.
    const full = this.cargoFull(v), wasFull = a.full;
    a.full = full;
    if (full && !wasFull && !CHIPS[chip.kind].pins.includes('full') && d.program.wires.some((w) => w.from === RAIL && w.pin === 'full')) {
      this.signal(v, d, RAIL, 'full');
      return idle;
    }
    if (a.stuck) { a.stuck = false; this.signal(v, d, RAIL, 'stuck'); return idle; }
    const p = v.body.translation();
    /** Drive along the floor to x, slowing as it gets there; true once it's there and stopped. */
    const goTo = (x: number) => {
      const dx = x - p.x;
      if (Math.abs(dx) < 0.25 && Math.abs(v.body.linvel().x) < 0.3) return true;
      return Math.sign(dx) * Math.max(0.25, Math.min(0.7, Math.abs(dx) * 0.8));
    };
    switch (chip.kind) {
      case 'drive': {
        const b = this.beacons.find((o) => o.id === chip.beacon);
        if (!b) { this.stopProgram(v, 'its beacon has been taken down'); return idle; }
        const go = goTo(b.x);
        if (go === true) { this.signal(v, d, chip.id, 'arrived'); return idle; }
        return { ...idle, throttle: go };
      }
      case 'home': case 'unload': {
        const go = goTo(this.depotSpawn(d, v.design).x);
        if (go !== true) return { ...idle, throttle: go };
        if (chip.kind === 'home') this.signal(v, d, chip.id, 'arrived');
        else if (bucketTotal(v) < 1e-6 && v.water < 1e-3) this.signal(v, d, chip.id, 'empty');
        return idle;
      }
      case 'dig': {
        if (full) { this.signal(v, d, chip.id, 'full'); return idle; }
        const dir = chip.dir ?? 1;
        if (v.turn) return idle;
        if (v.facing !== dir) { this.startTurn(v); return idle; }
        // Aimed level, or a gentle slope up or down: well inside what a loaded vehicle can climb.
        const aim = (chip.aim ?? 0) * DRILL_AIM * 0.6, off = aim - v.drillAngle;
        return { throttle: dir * 0.6, tilt: Math.abs(off) > 0.01 ? Math.sign(off) * Math.min(1, Math.abs(off) * 20) : 0, drill: true };
      }
      case 'fill': {
        if (v.water >= v.stats.tank - 0.05) { this.signal(v, d, chip.id, 'full'); return idle; }
        v.hose.down = true;
        if (v.hose.idle > 3) { v.hose.down = false; this.signal(v, d, chip.id, 'dry'); }
        return idle;
      }
      case 'wait':
        if (a.t >= (chip.secs ?? 5)) this.signal(v, d, chip.id, 'timer');
        return idle;
      default:
        return idle;
    }
  }

  // ---------------------------------------------------------------- traffic

  /** The depth a vehicle is drawn at: the lane, or pulled over toward the back wall. */
  laneZ(v: Vehicle) {
    const e = v.lane * v.lane * (3 - 2 * v.lane);
    return Z_LANE - e * VEHICLE.pass.offset;
  }

  /** Is the back of the lane taken by a building along a vehicle's length, where it stands? */
  laneBlocked(v: Vehicle) {
    const p = v.body.translation(), reach = v.geom.hw + 0.25;
    // A depot's deck runs the lane's whole depth, from the cutaway face to the wall.
    if (this.depots.some((d) => Math.abs(p.x - d.x) < DEPOT.width / 2 + reach && p.y > d.y - 0.5 && p.y < d.y + DEPOT.deck + 1.5)) return true;
    for (let x = p.x - reach; x <= p.x + reach; x += CELL) {
      if (this.buildingAt(x, p.y) || this.buildingAt(x, p.y - 0.25) || this.buildingAt(x, p.y + 0.3)) return true;
    }
    return false;
  }

  /**
   * Vehicles meeting head on: of two closing on each other along the same tunnel, one gives way.
   * Only a vehicle running a program does: the one the player drives never yields, and of two
   * running programs, the smaller chassis gives way, or with the same chassis, the lighter (load
   * and all). The other drives straight past (vehicles don't collide with each other).
   */
  private updateTraffic() {
    const cfg = VEHICLE.pass, vs = this.vehicles.filter((v) => !v.turn);
    const yields = (v: Vehicle) => v.auto.running && v !== this.driving && !v.demo;
    const size = (v: Vehicle) => v.geom.hw, weight = (v: Vehicle) => v.stats.mass + v.loadMass;
    for (let a = 0; a < vs.length; a++) for (let b = a + 1; b < vs.length; b++) {
      const va = vs[a], vb = vs[b];
      if (va.yielding?.to === vb.id || vb.yielding?.to === va.id) continue;
      const pa = va.body.translation(), pb = vb.body.translation();
      if (Math.abs(pa.y - pb.y) > cfg.sameLevel) continue;
      const gap = Math.abs(pb.x - pa.x) - va.geom.hw - vb.geom.hw;
      if (gap > cfg.range) continue;
      // Closing: at least one heading for the other, and the gap shrinking.
      const side = Math.sign(pb.x - pa.x), ua = va.body.linvel().x * side, ub = -vb.body.linvel().x * side;
      if (Math.max(ua, ub) < 0.1 || ua + ub < 0.1) continue;
      const ya = yields(va) && !va.yielding, yb = yields(vb) && !vb.yielding;
      if (!ya && !yb) continue;
      const giver = ya && yb ? (size(va) !== size(vb) ? (size(va) < size(vb) ? va : vb) : weight(va) <= weight(vb) ? va : vb) : ya ? va : vb;
      const other = giver === va ? vb : va, gp = giver.body.translation();
      giver.yielding = { to: other.id, phase: this.laneBlocked(giver) ? 'back' : 'pull', side: Math.sign(other.body.translation().x - gp.x), from: gp.x };
      giver.hose.down = false;
    }
  }

  /**
   * A vehicle giving way: it backs away from the other until the back of the lane is clear (or
   * it has backed as far as it will), pulls over, waits until the other is past, and pulls back
   * out, when its program carries on where it was.
   */
  private yieldInput(v: Vehicle, dt: number) {
    const y = v.yielding!, cfg = VEHICLE.pass, idle = { throttle: 0, tilt: 0, drill: false };
    const other = this.vehicles.find((o) => o.id === y.to), p = v.body.translation();
    // Past: the other is clear of it on the far side, or it has gone off another way.
    const past = !other || (() => {
      const q = other.body.translation(), gap = Math.abs(q.x - p.x) - v.geom.hw - other.geom.hw;
      return (Math.sign(q.x - p.x) === -y.side && gap > 0.2) || gap > cfg.range + 1 || Math.abs(q.y - p.y) > cfg.sameLevel * 2;
    })();
    switch (y.phase) {
      case 'back':
        if (past) { y.phase = 'out'; return idle; }
        if (!this.laneBlocked(v)) { y.phase = 'pull'; return idle; }
        // Backed as far as it will: it waits in the lane, and the other squeezes by.
        if (Math.abs(p.x - y.from) > cfg.backUp) { y.phase = 'wait'; return idle; }
        return { ...idle, throttle: -y.side * 0.6 };
      case 'pull':
        v.lane = Math.min(1, v.lane + dt * cfg.speed);
        if (v.lane >= 1) y.phase = 'wait';
        return idle;
      case 'wait':
        if (past) y.phase = 'out';
        return idle;
      case 'out':
        v.lane = Math.max(0, v.lane - dt * cfg.speed);
        if (v.lane <= 0) {
          v.yielding = null;
          v.stuck.samples = [];
          // Its program picks up its chip afresh, from wherever it ended up.
          if (v.auto.running) v.auto.driven = true;
        }
        return idle;
    }
  }

  // ---------------------------------------------------------------- pipes and wires

  /**
   * The Pipe and Wire tools: press where the span starts, drag to where it ends. Either end snaps
   * to a building's port, a node or a span of the same kind close by (see ServiceLines.snap):
   * drag on from the end of a line to bend it there, or from along one to branch off it.
   */
  private dragService(kind: ServiceKind, x: number, y: number, drag: boolean) {
    const ports = this.linePorts();
    if (!drag) {
      const a = this.lines.snap(kind, x, y, ports);
      this.serviceDrag = { kind, a, b: a, length: 0, cost: 0, error: null };
    }
    const d = this.serviceDrag;
    if (!d || d.kind !== kind) return;
    d.b = this.lines.snap(kind, x, y, ports);
    d.length = Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y);
    d.cost = serviceCost(kind, d.length);
    d.error = this.lines.check(kind, d.a, d.b) ?? (d.cost > this.resources.plates ? 'Not enough copper plates' : null);
  }

  /** Lay the span being dragged out, if it can run there and there are the plates to pay for it. */
  private layService() {
    const d = this.serviceDrag;
    this.serviceDrag = null;
    if (!d) return;
    const error = this.lines.check(d.kind, d.a, d.b);
    // A click without a drag just puts nothing down.
    if (error) return d.length < CELL ? undefined : this.warn(`${error}.`, 'hints');
    if (!this.pay({ plates: d.cost })) return this.warn(`Not enough copper plates for that ${d.kind} (${d.cost}).`, 'hints');
    this.lines.add(d.kind, d.a, d.b);
    this.entityVersion++;
    chirp(1, 2);
    const to = d.b.port ?? d.a.port;
    this.pushLog(`Laid ${metres(d.length).toFixed(1)}m of ${d.kind} (${d.cost} plates)${to ? ` to the ${to.owner}` : ''}.`, 'info');
  }

  /**
   * Where pipes and wires meet the buildings (see PORTS): the base's, and each pump's. Lines snap
   * to them, and the tools show them.
   */
  linePorts(): LinePort[] {
    const d = this.layout.depot, out: LinePort[] = [];
    const add = (owner: LinePort['owner'], id: number, x: number, y: number) => {
      for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
        const p = PORTS[owner][kind];
        out.push({ kind, owner, id, x: x + p.x, y: y + p.y, dx: p.dx, dy: p.dy });
      }
    };
    add('base', 0, d.x, d.y);
    for (const p of this.pumps) add('pump', p.id, p.x, p.y);
    return out;
  }

  // ---------------------------------------------------------------- pumps

  /** A pump's cells, where pipes and wires join it: the 3×3 round where it hangs. */
  private pumpCells(p: Pump) {
    const i = toCell(p.x), j = toCell(p.y), out: number[] = [];
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) out.push(cellIndex(i + di, j + dj));
    return out;
  }

  /** The main base's cells, where pipes reach the boiler and wires take its power. */
  private baseCells() {
    const d = this.layout.depot, out: number[] = [];
    for (let j = toCell(d.y); j <= toCell(d.y + HUB.h); j++) for (let i = toCell(d.x - HUB.w / 2); i <= toCell(d.x + HUB.w / 2); i++) out.push(cellIndex(i, j));
    // And its ports, high on its back plate (see PORTS).
    for (const p of Object.values(PORTS.base)) out.push(cellIndex(toCell(d.x + p.x), toCell(d.y + p.y)));
    return out;
  }

  pumpAt(x: number, y: number) { return this.pumps.find((p) => Math.abs(p.x - x) < 0.25 && y > p.y - 0.3 && y < p.y + 0.35); }

  /** Where a pump can hang: open cave, clear of other pumps. */
  pumpSite(x: number, y: number): string | null {
    const t = this.terrain, i = toCell(x), j = toCell(y);
    if (!t.isOpen(i, j) || !t.isOpen(i, j + 1)) return 'A pump hangs in open cave, on the back wall.';
    if (this.pumps.some((p) => Math.hypot(p.x - x, p.y - y) < 0.6)) return 'Too close to another pump.';
    return null;
  }

  /**
   * How far a pump hung at (x, y) drops its intake: straight down to the ground, or as far as it
   * reaches (PUMP.reach), measured from just under the pump.
   */
  private intakeReach(x: number, y: number) {
    const t = this.terrain, i = toCell(x);
    for (let dd = 0.2; dd <= PUMP.reach; dd += CELL / 2) if (!t.isOpen(i, toCell(y - dd))) return dd - CELL / 2;
    return PUMP.reach;
  }

  /** Whether there's water where an intake of length `len` under a pump at (x, y) ends. */
  private intakeWet(x: number, y: number, len: number) {
    const f = this.gpu?.fluidSnapshot, k = cellIndex(toCell(x), toCell(y - 0.2 - len));
    return !!f && f[k * 4] > 0.15;
  }

  /**
   * The Pump tool's preview at (x, y): where it would hang (snapped to a cell), how far its intake
   * would reach, whether that's into water, and why it can't hang there, if it can't.
   */
  pumpPreview(x: number, y: number) {
    const i = toCell(x), j = toCell(y), px = (i + 0.5) * CELL, py = (j + 0.5) * CELL;
    const error = this.pumpSite(px, py), reach = error ? 0 : this.intakeReach(px, py);
    return { x: px, y: py, reach, wet: !error && this.intakeWet(px, py, reach), error };
  }

  placePump(x: number, y: number) {
    const i = toCell(x), j = toCell(y), px = (i + 0.5) * CELL, py = (j + 0.5) * CELL;
    const error = this.pumpSite(px, py);
    if (error) return this.warn(error, 'hints');
    if (!this.pay(PUMP.cost)) return this.warn(`A pump takes ${costText(PUMP.cost)}.`, 'hints');
    this.pumps.push({ id: nextId++, x: px, y: py, intake: { len: 0, port: null }, status: 'no pipe', flow: 0 });
    this.entityVersion++;
    chirp(1, 3);
    this.info('Pump hung. Run a pipe from it to the base, and a wire from the base to it for power.', 'hints');
  }

  private scrapPump(p: Pump) {
    if (p.intake.port) this.ports.close(p.intake.port);
    this.pumps = this.pumps.filter((o) => o !== p);
    for (const [k, n] of Object.entries(PUMP.cost) as [Resource, number][]) this.resources[k] += n;
    this.entityVersion++;
    this.info(`Pump scrapped (+${costText(PUMP.cost)}).`);
  }

  /** Pumps that would draw power this frame: wired to the base, and with something to do. */
  private pumpsWanting() {
    return this.pumps.filter((p) => p.status === 'pumping' || p.status === 'relay').length;
  }

  /**
   * The pumps and their pipes, each frame. A pump wired to the base (a wire network touching it)
   * has power, at the boiler's share. Each pipe network that reaches the base carries water to the
   * boiler from its pumps whose intakes are in water, if their lifts, added up along the run, reach
   * from the lowest intake to the pipe's highest point; as much as they push (at the power they
   * get), the pipe carries, and the boiler has room for. What the intakes draw out of the fluid
   * simulation is what reaches the boiler.
   */
  private updatePumps(dt: number) {
    // A span laid or scrapped since the last frame (the tools act between them) must be in the
    // cells' index before it's read; this is a no-op when nothing changed.
    this.lines.update();
    const lines = this.lines, base = this.baseCells();
    const powerNets = lines.netsAt('wire', base), boilerNets = lines.netsAt('pipe', base);
    const f = this.gpu?.fluidSnapshot;
    const byNet = new Map<number, Pump[]>(), drawing = new Set<Pump>();
    let inflow = 0;
    for (const p of this.pumps) {
      // The intake drops straight down from the pump to the ground, or as far as it reaches.
      const reach = this.intakeReach(p.x, p.y);
      p.intake.len += Math.max(-dt, Math.min(dt, reach - p.intake.len));
      const cells = this.pumpCells(p);
      const pipe = [...lines.netsAt('pipe', cells)].find((n) => boilerNets.has(n)) ?? [...lines.netsAt('pipe', cells)][0] ?? 0;
      const powered = [...lines.netsAt('wire', cells)].some((n) => powerNets.has(n));
      p.status = !powered ? 'unpowered' : !pipe ? 'no pipe' : !boilerNets.has(pipe) ? 'not to the boiler' : 'relay';
      if (p.status === 'relay') byNet.set(pipe, [...(byNet.get(pipe) ?? []), p]);
    }
    for (const [net, pumps] of byNet) {
      const tip = (p: Pump) => ({ x: p.x, y: p.y - 0.2 - p.intake.len });
      const wet = (p: Pump) => this.intakeWet(p.x, p.y, p.intake.len);
      const intakes = pumps.filter(wet);
      // The climb: from the lowest intake up to the pipe's highest point; each powered pump on it lifts some.
      const top = lines.netTop('pipe', net) + CELL / 2;
      const low = intakes.length ? Math.min(...intakes.map((p) => tip(p).y)) : 0;
      const short = intakes.length && top - low > pumps.length * PUMP.lift;
      const room = (BOILER.capacity - this.boiler.water) / 0.75;
      const flow = Math.max(0, Math.min(intakes.length * PUMP.rate * this.boiler.ratio, PUMP.pipeFlow, room));
      for (const p of pumps) {
        const q = tip(p), on = intakes.includes(p) && !short && flow > 0.01;
        p.status = !intakes.includes(p) ? (intakes.length ? 'relay' : 'dry') : short ? 'too high' : room <= 0.01 ? 'boiler full' : 'pumping';
        if (on) {
          drawing.add(p);
          p.intake.port ??= this.ports.open(Fluid.Water);
          const c = discCells(q.x, q.y, 2 * CELL);
          if (p.intake.port) this.ports.set(p.intake.port, c, -(flow / intakes.length) / c.length);
        }
      }
    }
    for (const p of this.pumps) {
      if (p.intake.port && !drawing.has(p)) this.ports.set(p.intake.port, p.intake.port.cells, 0);
      const took = p.intake.port ? this.ports.collect(p.intake.port).taken : 0;
      if (took > 0) {
        this.fillBoilerWith(took);
        inflow += took;
        const was = this.waterSupplied;
        this.waterPumped += took;
        if (!was && this.waterSupplied) this.info('The boiler has a steady water supply! That frees us up to expand: Field outposts is open for research.', undefined, 'elated');
      }
      p.flow += (took / Math.max(dt, 1e-3) - p.flow) * Math.min(1, dt * 0.5);
    }
    this.boilerInflow += (inflow / Math.max(dt, 1e-3) - this.boilerInflow) * Math.min(1, dt * 0.5);
  }

  /** Scrap a span of pipe or wire: all its copper comes back. */
  private scrapSpan(id: number) {
    const s = this.lines.spans.get(id);
    if (!s) return;
    const back = serviceCost(s.kind, this.lines.length(s));
    this.lines.remove(id);
    this.resources.plates += back;
    this.entityVersion++;
    this.info(`Scrapped a ${s.kind}${back ? ` (+${back} plates)` : ''}.`);
  }

  /**
   * Lines through cells that have filled in (rubble settling, say) are cut; so are those where
   * falling rock lands (see impact). The player hears about it, once in a while.
   */
  private cutServices() {
    const t = this.terrain;
    const cells = new Set<number>();
    let at: Vec | null = null;
    this.lines.update();
    for (const r of t.serviceRects) {
      for (let j = Math.max(0, r.j0); j <= Math.min(H - 1, r.j1); j++) for (let i = Math.max(0, r.i0); i <= Math.min(W - 1, r.i1); i++) {
        const k = cellIndex(i, j);
        if (!this.lines.byCell.has(k) || t.density[k] <= ISO || !t.isLoadedCell(i, j)) continue;
        cells.add(k);
        at ??= { x: (i + 0.5) * CELL, y: (j + 0.5) * CELL };
      }
    }
    t.serviceRects.length = 0;
    if (cells.size && this.lines.cut(cells)) this.servicesCut(at!);
  }

  private servicesCut(at: Vec) {
    this.entityVersion++;
    if (this.time >= this.cutWarnAt) {
      this.cutWarnAt = this.time + 5;
      this.warn(`A line was cut ${Math.round(metres(Math.hypot(at.x - this.layout.depot.x, at.y - this.layout.depot.y)))}m from the base. Lay it again round the damage.`, 'structural');
    }
  }
  private cutWarnAt = 0;

  /** Centre of the drones' working range. */
  get digCenter() { return digCenter(this.layout.depot); }
  get digRadius() { return DIG_RADIUS; }
  /** Dig orders work within DIG_RADIUS of any base. */
  inDigRange(x: number, y: number) { return this.bases.some((b) => dist({ x, y }, digCenter(b)) <= DIG_RADIUS); }

  // ---------------------------------------------------------------- research and upgrades

  /** Research a project: needs its predecessor and its cost. Returns false (with a hint) if not. */
  /** Debug tools: 1000 of every resource. */
  giveResources() {
    for (const r of Object.keys(this.resources) as Resource[]) this.resources[r] += 1000;
  }

  toggleHitboxes() { this.showHitboxes = !this.showHitboxes; }

  toggleDirectDeposit() { this.directDeposit = !this.directDeposit; }
  toggleFillBoiler() { this.fillBoiler = !this.fillBoiler; }

  /** Debug tools: every project researched at once, free (a project under way is called off and refunded). */
  unlockAllTech() {
    if (this.researching) this.cancelResearch();
    for (const t of TECHS) this.researched.add(t.id);
    this.entityVersion++;
    this.info('Debug: the whole tech tree is researched.');
  }

  /** `n` of rock of material `m` into the stockpiles, as the depot unloads a bin. */
  private stockRock(m: number, n: number) {
    for (const [res, per] of Object.entries(MATERIALS[m].yields) as [Resource, number][]) this.resources[res] += per * n;
    if (m === Mat.Copper) this.oreDelivered += n;
  }

  /** Start researching a project: paid for up front, it runs for `researchTime` at full power. */
  research(id: string) {
    const tech = TECHS.find((t) => t.id === id);
    if (!tech || this.researched.has(id) || this.researching?.id === id) return false;
    if (this.researching) { this.warn(`${TECHS.find((t) => t.id === this.researching!.id)!.name} is still being researched: one project at a time.`, 'hints'); return false; }
    const missing = techNeeds(tech).filter((r) => !this.researched.has(r));
    if (missing.length) { this.warn(`Research ${missing.map((r) => TECHS.find((t) => t.id === r)!.name).join(' and ')} first.`, 'hints'); return false; }
    if (tech.condition && !this.techCondition(tech.condition)) {
      this.warn(`${tech.name} has to wait: the boiler needs a steady water supply first. Get a pump piping water into it.`, 'hints');
      return false;
    }
    if (!this.pay(tech.cost)) { this.warn(`Not enough materials for ${tech.name}.`, 'hints'); return false; }
    this.researching = { id, progress: 0 };
    this.info(`Researching ${tech.name}.`);
    return true;
  }

  /** Call off the project under way, refunding what it cost. */
  cancelResearch() {
    const r = this.researching;
    if (!r) return;
    const tech = TECHS.find((t) => t.id === r.id)!;
    for (const [k, v] of Object.entries(tech.cost)) this.resources[k as Resource] += v ?? 0;
    this.researching = null;
    this.info(`Research on ${tech.name} called off; its materials are back in the stockpile.`);
  }

  /** Whether a threshold a project waits for (Tech.condition) has been reached. */
  techCondition(c: TechCondition) {
    return c === 'waterSupplied' ? this.waterSupplied : true;
  }

  /** Mark a project and everything it needs researched, free and at once (debug levels). */
  private unlockWithPrereqs(id: string) {
    if (this.researched.has(id)) return;
    for (const r of techNeeds(TECHS.find((t) => t.id === id)!)) this.unlockWithPrereqs(r);
    this.researched.add(id);
  }

  /** Research a project and finish it at once (tests and debug levels). */
  researchNow(id: string) {
    if (!this.research(id)) return false;
    this.finishResearch();
    return true;
  }

  private finishResearch() {
    const tech = TECHS.find((t) => t.id === this.researching!.id)!;
    this.researching = null;
    this.researched.add(tech.id);
    this.info(`Research complete: ${tech.name}. ${tech.effect}.`, undefined, 'elated');
    chirp(1, 4);
    this.entityVersion++;
  }

  /**
   * The main boiler, each frame: what the base asks of it (lamps, charging drones on its pads, the
   * furnace at work, research), what it can make (full output while it has water, the core's
   * trickle once dry), and the share of the demand met, which every powered machine works at this
   * frame. The power it makes boils its water off.
   */
  private updatePower(dt: number) {
    const b = this.boiler;
    if (this.fillBoiler) b.water = BOILER.capacity;
    if (this.intro.phase !== 'done') { b.demand = 0; b.output = 0; b.ratio = 1; return; }
    const charging = this.bots.filter((bot) => !bot.dead && bot.state === 'docked' && bot.battery < 100 && bot.pad.startsWith('main:')).length;
    b.demand = POWER_DRAW.lamps + charging * POWER_DRAW.pad
      + this.smelters.filter((sm) => sm.crafting).length * POWER_DRAW.furnace
      + (this.researching ? POWER_DRAW.research : 0)
      + this.depots.filter((d) => d.job && d.baseId === 'main').length * POWER_DRAW.depot
      + this.pumpsWanting() * POWER_DRAW.pump;
    const supply = b.water > 0 ? BOILER.maxOutput : BOILER.trickle;
    b.output = Math.min(b.demand, supply);
    b.ratio = b.demand > 0 ? Math.min(1, supply / b.demand) : 1;
    if (b.water > 0) b.water = Math.max(0, b.water - b.output * dt * BOILER.waterPerKJ);
    this.boilerWarnings();

    if (this.researching) {
      this.researching.progress += (dt * b.ratio) / researchTime(TECHS.find((t) => t.id === this.researching!.id)!);
      if (this.researching.progress >= 1) this.finishResearch();
    }
  }

  /**
   * The boiler's alarm, by its water: 'low' under BOILER.low, 'dry' under BOILER.dry (empty
   * included). Its sight window pulses yellow or red, the HUD tags it, and once dry the lamps away
   * from the middle of the view dim and K.O.I. looks concerned.
   */
  get boilerAlarm(): 'low' | 'dry' | null {
    if (this.intro.phase !== 'done') return null;
    const level = this.boiler.water / BOILER.capacity;
    return level < BOILER.dry ? 'dry' : level < BOILER.low ? 'low' : null;
  }

  /** The base's warnings as the boiler's water runs down, once per threshold until it's topped up again. */
  private boilerWarnings() {
    const b = this.boiler, level = b.water / BOILER.capacity;
    if (level > 0.6) { b.warned = 1; return; }
    const steps: [number, string, 'happy' | 'worried' | 'alarmed'][] = [
      [0.5, 'The boiler is down to half its water. We\'ll need to find more before long.', 'worried'],
      [0.25, 'The boiler is down to a quarter of its water. We need a water supply soon.', 'worried'],
      [0.1, 'The boiler is nearly dry! Once it is, the core alone can barely keep the lights on.', 'alarmed'],
      [0, 'The boiler has run dry. Running on the core\'s trickle: everything that needs power has slowed to a crawl.', 'alarmed'],
    ];
    for (const [at, text, mood] of steps) {
      if (b.warned > at && (at === 0 ? b.water <= 0 : level <= at)) {
        b.warned = at;
        this.pushLog(text, 'warn');
        this.say(text, mood);
        chirp(-1, 2);
        break;
      }
    }
  }

  /** Copper revealed well below the cavern's floor: more to mine once the start's deposit runs out. */
  private copperFound() {
    this.foundCopper = true;
    this.info('Copper, down there! A good seam of it. Worth the trip, once the deposit by the depot runs low.', undefined, 'happy');
  }

  /** The first water revealed: K.O.I. is delighted. */
  private waterFound() {
    this.foundWater = true;
    this.info('Water! There\'s a pocket of it out there. Now we need a way to bring it home to the boiler.', undefined, 'elated');
  }

  /** Pour `cells` of water back into the world around (x, y), a little at a time. */
  releaseWater(x: number, y: number, cells: number) {
    const port = this.ports.open(Fluid.Water);
    if (!port) return;
    this.ports.setDisc(port, x, y, 3 * CELL, 0);
    this.ports.set(port, port.cells, 3 / port.cells.length);
    this.pours.push({ port, left: cells, stuck: 0 });
  }

  /** Pours under way. One with nowhere to put its water (the space round it is full) gives up after a while. */
  private updatePours(dt: number) {
    for (const pour of this.pours) {
      const given = this.ports.collect(pour.port).given;
      pour.left -= given;
      pour.stuck = given > 0.01 ? 0 : pour.stuck + dt;
      if (pour.left <= 0.05 || pour.stuck > 8) this.ports.close(pour.port);
      // Near the end, slow down so it doesn't overshoot by much before the next count comes in.
      else if (pour.left < 1.5) this.ports.set(pour.port, pour.port.cells, Math.max(0.3, pour.left) / pour.port.cells.length);
    }
    this.pours = this.pours.filter((p) => !p.port.closed);
  }

  /** Pour water (full cells) into the main boiler; returns what it took. */
  fillBoilerWith(water: number) {
    const b = this.boiler, before = b.water;
    b.water = Math.min(BOILER.capacity, b.water + water);
    return b.water - before;
  }

  /** Drone-related multipliers from research. */
  get laserBoost() { return this.researched.has('laser2') ? 2 : this.researched.has('laser1') ? 1.5 : 1; }
  get speedBoost() { return this.researched.has('rotor2') ? 1.5 : this.researched.has('rotor1') ? 1.25 : 1; }
  get batteryBoost() { return this.researched.has('cell2') ? 2 : this.researched.has('cell1') ? 1.5 : 1; }
  get canCutTitanium() { return this.researched.has('laser2'); }
  get cargoCap() { return this.researched.has('cargo') ? 9 : CARGO_CAP; }
  /** Smelting speed (Steam bellows) and vehicle drilling speed (Hardened bit, Titanium tricone). */
  get smeltBoost() { return this.researched.has('bellows') ? 1.5 : 1; }
  get drillBoost() { return this.researched.has('drill2') ? 2 : this.researched.has('drill1') ? 1.5 : 1; }
  /** What a strut costs, with or without Pressed struts. */
  get strutCost() { return this.researched.has('pressed') ? { scrap: 1 } : COST.strut; }

  // ---------------------------------------------------------------- bases and landing pads

  /** Landing pads at a base: the main base's one, an outpost's two. */
  padsAt(b: BaseSite) {
    return b.kind === 'outpost' ? OUTPOST.pads : MAIN_PADS;
  }

  /** Every usable landing pad: the bases' (main base first), then each vehicle's drone bay. */
  get pads() {
    return [...this.bases.flatMap((b) => Array.from({ length: this.padsAt(b) }, (_, n) => `${b.id}:${n}`)), ...this.vehicles.filter((v) => v.design.droneBay).map(bayPad)];
  }
  get droneCapacity() { return this.pads.length; }

  /** The vehicle whose drone bay a pad is, if it is one. */
  padVehicle(pad: string) {
    return pad.startsWith('vehicle') ? this.vehicles.find((v) => bayPad(v) === pad) : undefined;
  }
  /** The drone that calls a vehicle's bay home, if any. */
  bayDrone(v: Vehicle) {
    const pad = bayPad(v);
    return this.bots.find((b) => !b.dead && b.pad === pad);
  }

  /** Where a pad is: on the boiler at the main base, on the deck at an outpost, on a vehicle's roof. */
  padPos(pad: string) {
    const v = this.padVehicle(pad);
    if (v) {
      // Lifted with the vehicle when it hops or goes up on its jack to turn.
      const lift = turnLift(v);
      return this.chassisPoint(v, v.geom.bayX, lift.y + (v.geom.bayY + 0.1) * lift.squash);
    }
    const [id, n] = pad.split(':');
    const b = this.bases.find((o) => o.id === id) ?? this.bases[0];
    if (b.kind === 'main') return dockSlot(this.layout.depot);
    return { x: b.x - 0.35 + Number(n) * 0.7, y: b.y + OUTPOST.height + 0.1 };
  }

  /**
   * Where an outpost would stand for a click at (x, y): dropped to the floor, centred on the
   * clicked column. `error` explains why it can't go there.
   */
  outpostSite(x: number, y: number): { x: number; y: number; error?: string } {
    const t = this.terrain;
    const i = toCell(x);
    let j = toCell(y);
    if (!t.isClear(i, j)) return { x, y, error: 'Outposts must be placed in open space.' };
    while (j > 0 && t.isClear(i, j - 1)) j--;
    const site = { x: cellCenter(i), y: j * CELL };
    const nearest = Math.min(...this.bases.map((b) => dist(b, site)));
    if (nearest < OUTPOST.minDistance) return { ...site, error: `Too close to another base (${metres(nearest).toFixed(0)}m): outposts need ${metres(OUTPOST.minDistance).toFixed(0)}m of space.` };
    const half = Math.round(OUTPOST.width / CELL / 2);
    for (let di = -half; di < half; di++) {
      if (!t.isFloor(i + di, j - 1) || !t.isOpen(i + di, j)) return { ...site, error: 'Outposts need flat ground: the floor under it must be level.' };
      for (let dj = 0; dj < 6; dj++) {
        const k = cellIndex(i + di, j + dj);
        if (!t.isOpen(i + di, j + dj)) return { ...site, error: 'Not enough room for an outpost (needs 2m × 1.5m).' };
        if (t.occupied[k] || t.strut[k] || t.girder[k]) return { ...site, error: 'Something is already built there.' };
      }
    }
    if (!this.canAfford(OUTPOST.cost)) return { ...site, error: 'An outpost needs 10 copper plates and 8 iron bars.' };
    return site;
  }

  placeOutpost(x: number, y: number) {
    if (!this.researched.has('outposts')) return this.warn(this.waterSupplied ? 'Research Field outposts first.' : 'First things first: the boiler needs a steady water supply. Once a pump is piping water into it, we can research outposts.', 'hints');
    const site = this.outpostSite(x, y);
    if (site.error || !this.pay(OUTPOST.cost)) return this.warn(site.error ?? 'An outpost needs 10 copper plates and 8 iron bars.', 'hints');
    const b: BaseSite = { id: `outpost${nextId++}`, kind: 'outpost', x: site.x, y: site.y };
    this.bases.push(b);
    this.occupy(site.x - OUTPOST.width / 2 + 0.1, site.y, site.x + OUTPOST.width / 2 - 0.1, site.y + OUTPOST.height, 1);
    this.reveal(site.x, site.y + 1, 7);
    this.reachAt = 0;
    this.entityVersion++;
    this.info(`Outpost online: two more landing pads, and ${metres(DIG_RADIUS).toFixed(0)}m of dig range around it.`);
    chirp(1, 4);
  }

  /**
   * The Level tool's floor for a click at (x, y): the lowest open row inside the brush, so it digs
   * everything above the lowest ground there down to that level. Solid all through: the click's row.
   */
  levelRow(x: number, y: number) {
    const r = BRUSH.dig / CELL, ci = x / CELL - 0.5, cj = y / CELL - 0.5;
    for (let j = Math.ceil(cj - r); j <= cj + r; j++) for (let i = Math.ceil(ci - r); i <= ci + r; i++) {
      if (Math.hypot(i - ci, j - cj) <= r && this.terrain.isOpen(i, j)) return j;
    }
    return toCell(y);
  }

  /** Mark (on) or clear dig orders in a round brush; `minRow` spares the rows below it (Level). */
  designate(x: number, y: number, radius: number, on: boolean, minRow = -Infinity) {
    const r = radius / CELL;
    const ci = x / CELL - 0.5, cj = y / CELL - 0.5;
    const marks = this.terrain.digMark;
    let changed = false, outOfRange = false;
    const swept: number[] = [];
    for (let j = Math.max(Math.floor(cj - r), minRow); j <= cj + r; j++) for (let i = Math.floor(ci - r); i <= ci + r; i++) {
      if (!this.terrain.inBounds(i, j) || Math.hypot(i - ci, j - cj) > r) continue;
      const k = cellIndex(i, j);
      // Level also sweeps out the loose skin of open cells that still hold some rock (along the
      // foot of a slope, say): they're air, but the surface is drawn through them, so left alone
      // they'd keep the old slope's shape over the new floor.
      const d = this.terrain.density[k];
      if (on && minRow > -Infinity && d > 0 && d <= ISO && this.terrain.material[k] !== Mat.Bedrock && this.inDigRange(cellCenter(i), cellCenter(j))) swept.push(k);
      if (on && (this.terrain.density[k] <= ISO || this.terrain.material[k] === Mat.Bedrock || marks[k] & DIG_BIT)) continue;
      if (on && !this.inDigRange(cellCenter(i), cellCenter(j))) { outOfRange = true; continue; }
      if (!on && !(marks[k] & DIG_BIT)) continue;
      marks[k] = on ? marks[k] | DIG_BIT : marks[k] & ~(DIG_BIT | REACH_BIT);
      if (on) this.marked.add(k); else this.marked.delete(k);
      changed = true;
    }
    if (swept.length) this.terrain.clearCells(swept);
    if (changed) {
      this.terrain.touchMarks(Math.floor(ci - r), Math.floor(cj - r), Math.ceil(ci + r), Math.ceil(cj + r));
      this.reachAt = 0;
      const risky = this.struts.filter((s) => s.atRisk).length;
      this.updateStruts(true);
      this.anchorStrutConfirm();
      if (on && this.struts.filter((s) => s.atRisk).length > risky) {
        // Hold the risky orders and ask the player (see strutConfirm).
        const ids = new Set(this.strutConfirm?.strutIds ?? []);
        for (const st of this.struts) if (st.atRisk) ids.add(st.id);
        this.strutConfirm = { strutIds: [...ids], x: 0, y: 0 };
        this.anchorStrutConfirm();
        this.warn(`This dig would undermine a strut: it can only stretch to ${metres(MAX_STRUT_CELLS * CELL).toFixed(0)}m, then it stops holding up the ceiling.`, 'strut');
      }
    }
    if (outOfRange && !changed && this.time >= this.rangeWarnAt) {
      this.rangeWarnAt = this.time + 3;
      this.warn(`Out of drone range. Dig orders must be within ${metres(DIG_RADIUS).toFixed(0)}m of a base.`, 'hints');
    }
  }

  /**
   * The floor-to-ceiling span a strut would fill for a click at (x, y), in the clicked column.
   * `error` says why it can't be built there (also used by the placement hologram, which draws
   * the span it found even when it is too tall).
   */
  strutSite(x: number, y: number): { i: number; j0: number; j1: number; error?: string } {
    const t = this.terrain;
    const i = toCell(x);
    const j = toCell(y);
    // Struts stand behind girders (GIRDER.depth), so they brace rock to rock straight through them.
    if (!t.isOpen(i, j)) return { i, j0: j, j1: j, error: 'Struts must be placed in open space.' };
    // Search a little past the limit so an over-tall gap reads as too tall, not as bottomless.
    const search = MAX_STRUT_CELLS * 2;
    let j0 = j, j1 = j;
    while (j0 > 0 && t.isOpen(i, j0 - 1) && j - j0 < search) j0--;
    while (j1 < H - 1 && t.isOpen(i, j1 + 1) && j1 - j < search) j1++;
    const site = { i, j0, j1 };
    if (j1 - j0 + 1 > MAX_STRUT_CELLS) return { ...site, error: `Too tall: a strut spans at most ${metres(MAX_STRUT_CELLS * CELL).toFixed(0)}m.` };
    if (!t.isSolid(i, j0 - 1) || !t.isSolid(i, j1 + 1) || j1 >= H - SKY_ROWS - 1) {
      return { ...site, error: 'A strut needs both a floor and a ceiling to brace between.' };
    }
    if (t.strut[cellIndex(i, j)]) return { ...site, error: 'There is already a strut here.' };
    if (!this.canAfford(this.strutCost)) return { ...site, error: `Insufficient scrap for a strut (${this.strutCost.scrap}).` };
    return site;
  }

  /** Mark (1) or clear (0) the cells a building stands in, from a world-space box. */
  private occupy(x0: number, y0: number, x1: number, y1: number, v: number) {
    for (let j = toCell(y0); j <= toCell(y1 - 0.001); j++) for (let i = toCell(x0); i <= toCell(x1); i++) {
      if (this.terrain.inBounds(i, j)) this.terrain.occupied[cellIndex(i, j)] = v;
    }
  }

  /** A drone route between two points: around buildings if possible, else straight past them. */
  route(ax: number, ay: number, bx: number, by: number, reach = 0.6) {
    return findRoute(this.terrain, ax, ay, bx, by, reach, 40000);
  }

  /**
   * Whether cell k is one of a depot's (its shed and platform, or a ramp): the one building that
   * stands out in front of the struts rather than on the back wall, so pipes may run behind it.
   */
  private depotCell(k: number) {
    const i = k % W, j = Math.floor(k / W), hw = DEPOT.width / 2;
    return this.depots.some((d) => (i >= toCell(d.x - hw + 0.05) && i <= toCell(d.x + hw - 0.05) && j >= toCell(d.y) && j <= toCell(d.y + DEPOT.deck + DEPOT.height))
      || d.sideCells.some((cells) => cells.includes(k)));
  }

  /** True if a building stands at this world position. */
  buildingAt(x: number, y: number) {
    const i = toCell(x), j = toCell(y);
    return this.terrain.inBounds(i, j) && this.terrain.occupied[cellIndex(i, j)] === 1;
  }

  /**
   * True if a girder (or a ramp's deck at rest) lies within the box round (x, y), `rx` by `ry`
   * either way: a drone there flies in front of it (see DroneModel), as girders reach from the
   * cutaway face almost back to where drones fly.
   */
  girderNear(x: number, y: number, rx: number, ry: number) {
    const t = this.terrain;
    for (let j = toCell(y - ry); j <= toCell(y + ry); j++) for (let i = toCell(x - rx); i <= toCell(x + rx); i++) {
      if (t.inBounds(i, j) && t.girder[cellIndex(i, j)] === 1) return true;
    }
    return false;
  }

  /** The strut under a world position (its column ±1 cell, plates included), if any. */
  strutAt(x: number, y: number) {
    const i = toCell(x);
    return this.struts.find((s) => Math.abs(s.i - i) <= 1 && y >= s.j0 * CELL - 0.2 && y <= (s.j1 + 1) * CELL + 0.2);
  }

  /** Take a strut down (the one round (x, y), or `s`) for all its scrap back. Whatever it held up is re-checked. */
  scrapStrut(x: number, y: number, s = this.strutAt(x, y)) {
    if (!s) return this.warn('No strut there to scrap.', 'hints');
    const t = this.terrain;
    if (!s.broken) for (let j = s.j0; j <= s.j1; j++) t.strut[cellIndex(s.i, j)] = 0;
    this.struts = this.struts.filter((o) => o !== s);
    this.resources.scrap += s.cost;
    const r = t.structuralDirty, i0 = s.i - 2, i1 = s.i + 2, j0 = s.j0 - 2, j1 = s.j1 + 2;
    t.structuralDirty = r ? { i0: Math.min(r.i0, i0), j0: Math.min(r.j0, j0), i1: Math.max(r.i1, i1), j1: Math.max(r.j1, j1) } : { i0, j0, i1, j1 };
    this.pendingCheckAt = 0;
    this.entityVersion++;
    this.info(`Strut scrapped (+${s.cost} scrap).`);
    this.gpu?.burst((s.i + 0.5) * CELL, (s.j0 + s.j1 + 1) * CELL / 2, 40, ParticleKind.Spark, 2.5, 0.3);
  }

  placeStrut(x: number, y: number) {
    const t = this.terrain;
    const { i, j0, j1, error } = this.strutSite(x, y);
    const cost = this.strutCost;
    if (error || !this.pay(cost)) return this.warn(error ?? `Insufficient scrap for a strut (${cost.scrap}).`, 'hints');
    for (let j = j0; j <= j1; j++) t.strut[cellIndex(i, j)] = 1;
    this.struts.push({ id: nextId++, i, j0, j1, broken: false, atRisk: false, cost: cost.scrap });
    // A strut may have saved cracking rock; re-evaluate straight away.
    this.pendingCheckAt = 0;
    this.entityVersion++;
    this.info(`Steel strut installed (${metres((j1 - j0 + 1) * CELL).toFixed(1)}m).`);
  }

  /**
   * Whether columns i+di0..i+di1 have `rows` of open, unbuilt space from row j up: null if so.
   * `struts` false lets struts stand there (the vehicle depot stands in front of them).
   */
  private room(i: number, j: number, di0: number, di1: number, rows: number, struts = true): 'room' | 'built' | null {
    const t = this.terrain;
    for (let dj = 0; dj < rows; dj++) for (let di = di0; di <= di1; di++) {
      if (!t.isOpen(i + di, j + dj)) return 'room';
      const k = cellIndex(i + di, j + dj);
      if (t.occupied[k] || (struts && t.strut[k]) || t.girder[k]) return 'built';
    }
    return null;
  }

  // ---------------------------------------------------------------- girders

  /** Longest girder the player can build now (m). */
  /** Cells a vehicle's bucket holds, with the Vehicles research. */
  get bucketSize() { return VEHICLE.bucket[this.bucketLevel]; }
  /** Bucket projects researched (0-2): each doubles what it holds and draws it 10% bigger. */
  get bucketLevel() { return this.researched.has('bucket2') ? 2 : this.researched.has('bucket1') ? 1 : 0; }
  get girderMax() { return GIRDER.maxLength[this.researched.has('girder2') ? 2 : this.researched.has('girder1') ? 1 : 0]; }

  /** Plates a girder of n cells costs. */
  girderCost(cells: number) { return Math.max(1, Math.ceil(metres(cells * CELL) * GIRDER.platesPerMetre)); }

  /**
   * Whether a girder end at cell (i, j) is held: rock, a strut, another girder or the side of a
   * building beyond it (`out` is the outward direction; buildings hang off the back wall, so
   * their edges take a girder's end like rock does), rock right under or over it, or a strut it's
   * bolted to.
   */
  private girderAnchored(i: number, j: number, out: number) {
    const t = this.terrain, k = cellIndex(i + out, j);
    const beyond = t.isLoadBearing(i + out, j) || (t.inBounds(i + out, j) && (t.girder[k] === 1 || t.occupied[k] === 1));
    return beyond || t.isSolid(i, j - 1) || t.isSolid(i, j + 1) || (t.inBounds(i, j) && t.strut[cellIndex(i, j)] === 1);
  }

  /**
   * What holds a girder's end cell (i, j), for its model's fitting (`out` is outward): a strut
   * (in the end cell or just beyond, column `i`), rock beside it (`side`), rock under or over it,
   * or something else (another girder or a building's side).
   */
  girderHold(i: number, j: number, out: number): { kind: 'strut'; i: number } | { kind: 'side' | 'under' | 'over' | 'other' } {
    const t = this.terrain, open = (i: number) => t.inBounds(i, j) && t.density[cellIndex(i, j)] <= ISO;
    if (t.inBounds(i, j) && t.strut[cellIndex(i, j)] === 1) return { kind: 'strut', i };
    if (open(i + out) && t.strut[cellIndex(i + out, j)] === 1) return { kind: 'strut', i: i + out };
    if (t.inBounds(i + out, j) && !open(i + out)) return { kind: 'side' };
    if (t.isSolid(i, j - 1)) return { kind: 'under' };
    if (t.isSolid(i, j + 1)) return { kind: 'over' };
    return { kind: 'other' };
  }

  /**
   * The girder a drag from (x0, y0) to x1 would build: the row of the press, from the pressed cell
   * towards x1, stopping at rock, buildings or the length limit. `error` says why it can't go there.
   */
  girderSite(x0: number, y0: number, x1: number): { i0: number; i1: number; j: number; cost: number; error?: string } {
    const t = this.terrain;
    const j = toCell(y0), start = toCell(x0), want = toCell(x1), dir = want >= start ? 1 : -1;
    // Girders run in front of the struts (GIRDER.depth), so they cross them freely. They may run
    // through a depot's ramp, which then comes to meet them (see updateDepotSides).
    const ramps = new Set(this.depots.flatMap((d) => d.sideCells.flat()));
    const blocked = (i: number) => !t.isClear(i, j) || (t.occupied[cellIndex(i, j)] === 1 && !ramps.has(cellIndex(i, j)));
    if (!t.inBounds(start, j) || blocked(start)) return { i0: start, i1: start, j, cost: 1, error: 'Girders must be placed in open space.' };
    const max = Math.round(this.girderMax / metres(CELL));
    let end = start;
    while (end !== want && Math.abs(end + dir - start) < max && t.inBounds(end + dir, j) && !blocked(end + dir)) end += dir;
    const i0 = Math.min(start, end), i1 = Math.max(start, end), cells = i1 - i0 + 1;
    const site = { i0, i1, j, cost: this.girderCost(cells) };
    if (cells < 2) return { ...site, error: 'Drag sideways to set the girder\'s length.' };
    if (!this.girderAnchored(i0, j, -1) || !this.girderAnchored(i1, j, 1)) return { ...site, error: 'Each end of a girder must rest on rock or butt against a wall (or a strut, girder or building).' };
    if (!this.canAfford({ plates: site.cost })) return { ...site, error: `A ${metres(cells * CELL).toFixed(2).replace(/\.?0+$/, '')}m girder needs ${site.cost} copper plates.` };
    return site;
  }

  placeGirder(x0: number, y0: number, x1: number) {
    const site = this.girderSite(x0, y0, x1);
    if (site.error || !this.pay({ plates: site.cost })) return this.warn(site.error ?? 'Not enough copper plates for that girder.', 'hints');
    const { i0, i1, j } = site, t = this.terrain;
    for (let i = i0; i <= i1; i++) t.girder[cellIndex(i, j)] = 1;
    const w = (i1 - i0 + 1) * CELL;
    const collider = this.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(w / 2, CELL / 2).setTranslation(i0 * CELL + w / 2, (j + 0.5) * CELL).setFriction(0.9)
        .setCollisionGroups(groups(G_TERRAIN, G_DEBRIS | G_VEHICLE)),
      this.terrainBody,
    );
    const girder: Girder = { id: nextId++, i0, i1, j, cost: site.cost, collider, ends: [], pads: [] };
    this.girders.push(girder);
    this.fitGirderEnds(girder);
    this.girderEdits++;
    this.reachAt = 0;
    this.entityVersion++;
    this.info(`Girder installed (${metres(w).toFixed(2).replace(/\.?0+$/, '')}m).`);
  }

  /** The girder under a world position (±1 cell), if any. */
  girderAt(x: number, y: number) {
    const i = toCell(x), j = toCell(y);
    return this.girders.find((g) => i >= g.i0 && i <= g.i1 && Math.abs(g.j - j) <= 1);
  }

  private removeGirder(g: Girder) {
    for (let i = g.i0; i <= g.i1; i++) this.terrain.girder[cellIndex(i, g.j)] = 0;
    this.physics.removeCollider(g.collider, true);
    for (const c of g.pads) this.physics.removeCollider(c, true);
    this.girders = this.girders.filter((o) => o !== g);
    this.girderEdits++;
    this.reachAt = 0;
    this.entityVersion++;
    this.gpu?.burst((g.i0 + g.i1 + 1) * CELL / 2, (g.j + 0.5) * CELL, 40, ParticleKind.Spark, 2.5, (g.i1 - g.i0) * CELL / 2);
  }

  /** Take a girder down for all its plates back. */
  scrapGirder(g: Girder) {
    this.removeGirder(g);
    const back = g.cost;
    this.resources.plates += back;
    this.info(`Girder scrapped (+${back} plates).`);
  }

  /**
   * Each end's fitting, as `girderHold` has it, with its grout pad on rock: poured from the end to
   * the rock beside it (or under or over it), measured from the rock surface and run a little into
   * it, so it never stops short of an uneven face. On a strut, the arm reaching to it.
   */
  private measureGirderEnds(g: Girder): GirderEnd[] {
    const t = this.terrain, gy = (g.j + 0.5) * CELL;
    const gap = (x: number, y: number, dx: number, dy: number) => { let d = 0; while (d < 0.6 && t.sample(x + dx * d, y + dy * d) <= ISO) d += 0.01; return +d.toFixed(2); };
    return ([[g.i0, -1], [g.i1, 1]] as const).map(([i, out]) => {
      const hold = this.girderHold(i, g.j, out), ex = (out > 0 ? i + 1 : i) * CELL;
      if (hold.kind === 'side') {
        const w = Math.max(gap(ex, gy + CELL * 0.3, out, 0), gap(ex, gy - CELL * 0.3, out, 0)) + 0.08;
        return { ...hold, out, ex, pad: { x: ex + out * w / 2, y: gy, w, h: CELL * 1.15 } };
      }
      if (hold.kind === 'under' || hold.kind === 'over') {
        const s = hold.kind === 'under' ? -1 : 1, x = ex - out * CELL * 0.5, h = gap(x, gy + s * CELL * 0.45, 0, s) + 0.08;
        return { ...hold, out, ex, pad: { x, y: gy + s * (CELL * 0.45 + h / 2), w: CELL * 1.05, h } };
      }
      if (hold.kind === 'strut') {
        // The arm out to the strut's collar: as deep and as tall as the girder, so it's deck too.
        const sx = (hold.i + 0.5) * CELL, ax0 = ex - out * 0.12, w = Math.abs(sx - ax0) + 0.12;
        return { ...hold, out, ex, pad: { x: (ax0 + sx) / 2, y: gy, w, h: CELL } };
      }
      return { ...hold, out, ex, pad: null };
    });
  }

  /** Re-measure a girder's ends and, where they changed, rebuild their pads' colliders. */
  private fitGirderEnds(g: Girder) {
    const ends = this.measureGirderEnds(g);
    if (JSON.stringify(ends) === JSON.stringify(g.ends)) return;
    for (const c of g.pads) this.physics.removeCollider(c, true);
    g.ends = ends;
    g.pads = ends.flatMap((e) => e.pad ? [this.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(e.pad.w / 2, e.pad.h / 2).setTranslation(e.pad.x, e.pad.y).setFriction(0.9)
        .setCollisionGroups(groups(G_TERRAIN, G_DEBRIS | G_VEHICLE)),
      this.terrainBody,
    )] : []);
  }

  /** A girder whose ends have both been dug free tears loose. */
  private updateGirders() {
    for (const g of [...this.girders]) {
      if (!this.terrain.isLoadedCell(g.i0, g.j)) continue;
      if (this.girderAnchored(g.i0, g.j, -1) || this.girderAnchored(g.i1, g.j, 1)) continue;
      this.removeGirder(g);
      this.warn('A girder lost its footing at both ends and fell to pieces.', 'strut');
    }
  }

  // ---------------------------------------------------------------- ramps

  /** Is the point (x, y) in rock, or in a girder (other than ramp `own`'s cells)? */
  private rampHits(x: number, y: number, own?: Set<number>) {
    const i = toCell(x), j = toCell(y), t = this.terrain;
    if (t.isSolid(i, j)) return true;
    if (!t.inBounds(i, j)) return false;
    const k = cellIndex(i, j);
    return t.girder[k] === 1 && !own?.has(k);
  }

  /**
   * How far a ramp hinged at (hx, hy), `len` long and running `dir`, swings up (`sign` 1) or down
   * (-1) before its deck meets rock or a girder: a degree at a time, up to RAMP.maxAngle.
   */
  private rampRest(hx: number, hy: number, dir: number, len: number, sign: number, own?: Set<number>) {
    const hits = (a: number) => {
      const c = Math.cos(a * sign), s = Math.sin(a * sign);
      for (let d = CELL * 0.6; d <= len + 1e-6; d += CELL / 4) {
        // Its deck's top, and its underside when it swings up (which may lift off a ledge's lip).
        if (this.rampHits(hx + dir * d * c, hy + d * s, own)) return true;
        if (sign > 0 && this.rampHits(hx + dir * d * c + dir * s * RAMP.thick, hy + d * s - c * RAMP.thick, own)) return true;
      }
      return false;
    };
    const step = Math.PI / 180;
    for (let a = step; a <= RAMP.maxAngle + 1e-6; a += step) {
      if (!hits(a)) continue;
      // Narrowed down, so it comes to rest right on the rock, with no lip at its tip.
      let lo = a - step, hi = a;
      for (let n = 0; n < 8; n++) { const mid = (lo + hi) / 2; if (hits(mid)) hi = mid; else lo = mid; }
      return lo * sign;
    }
    return RAMP.maxAngle * sign;
  }

  /**
   * The ramp a drag from (x0, y0) to x1 would build: hinged on the floor of the pressed cell, at
   * its edge toward the drag, as long as the drag (two cells at least, the girder limit at most).
   */
  rampSite(x0: number, y0: number, x1: number) {
    const t = this.terrain, i = toCell(x0), j = toCell(y0), dir: 1 | -1 = x1 >= x0 ? 1 : -1;
    const hx = (i + (dir > 0 ? 1 : 0)) * CELL, hy = j * CELL;
    const max = Math.round(this.girderMax / metres(CELL));
    const cells = Math.max(2, Math.min(max, Math.round(Math.abs(x1 - hx) / CELL))), len = cells * CELL;
    const cost = this.girderCost(cells) + RAMP.hinge;
    const site = { i, j, hx, hy, dir, len, cost, rest: { up: 0, down: 0 }, anchored: t.isSolid(i, j - 1) };
    if (!t.isClear(i, j) || t.occupied[cellIndex(i, j)] === 1) return { ...site, error: 'A ramp\'s hinge goes in open space, on the floor.' };
    if (!t.isFloor(i, j - 1)) return { ...site, error: 'A ramp\'s hinge sits on the floor (or a girder): press just above it.' };
    site.rest = { up: this.rampRest(hx, hy, dir, len, 1), down: this.rampRest(hx, hy, dir, len, -1) };
    if (Math.abs(site.rest.up) < 1e-3 && Math.abs(site.rest.down) < 1e-3) return { ...site, error: 'No room for the ramp to swing either way.' };
    if (!this.canAfford({ plates: cost })) return { ...site, error: `A ${metres(len).toFixed(2).replace(/\.?0+$/, '')}m ramp needs ${cost} copper plates.` };
    return site as typeof site & { error?: string };
  }

  placeRamp(x0: number, y0: number, x1: number) {
    const site = this.rampSite(x0, y0, x1);
    if (site.error || !this.pay({ plates: site.cost })) return this.warn(site.error ?? 'Not enough copper plates for that ramp.', 'hints');
    const collider = this.physics.createCollider(
      RAPIER.ColliderDesc.cuboid(site.len / 2, RAMP.thick / 2).setFriction(0.9).setCollisionGroups(groups(G_TERRAIN, G_DEBRIS | G_VEHICLE)),
      this.terrainBody,
    );
    // On rock, a concrete anchor round the hinge, its top flush with the floor (see RAMP_ANCHOR).
    const anchor = site.anchored ? this.physics.createCollider(
      RAPIER.ColliderDesc.convexHull(new Float32Array(rampAnchorOutline(site.dir).flat()))!.setTranslation(site.hx, site.hy)
        .setFriction(0.9).setCollisionGroups(groups(G_TERRAIN, G_DEBRIS | G_VEHICLE)),
      this.terrainBody,
    ) : null;
    const r: Ramp = { id: nextId++, i: site.i, j: site.j, hx: site.hx, hy: site.hy, dir: site.dir, len: site.len, cost: site.cost, raised: false, angle: 0, rest: site.rest, collider, anchor, cells: [], blocked: null, warnedAt: -99 };
    this.ramps.push(r);
    this.poseRamp(r);
    this.entityVersion++;
    this.info(`Ramp installed (${metres(r.len).toFixed(2).replace(/\.?0+$/, '')}m). Click it to raise or lower it.`, 'hints');
  }

  /** Set a ramp's collider where its deck is now: its top flush with the hinge line. */
  private poseRamp(r: Ramp) {
    const a = r.angle, c = Math.cos(a), s = Math.sin(a), mid = r.len / 2, h = RAMP.thick / 2;
    // Relative to the terrain's body (at the origin): an attached collider ignores setTranslation.
    r.collider.setTranslationWrtParent({ x: r.hx + r.dir * (mid * c + s * h), y: r.hy + mid * s - c * h });
    r.collider.setRotationWrtParent(r.dir > 0 ? a : Math.PI - a);
  }

  /** The cells a ramp's deck lies in, at its angle now. */
  private rampCells(r: Ramp) {
    const out = new Set<number>(), c = Math.cos(r.angle), s = Math.sin(r.angle), t = this.terrain;
    for (let d = CELL * 0.5; d <= r.len; d += CELL / 2) {
      const i = toCell(r.hx + r.dir * d * c), j = toCell(r.hy + d * s - CELL * 0.3);
      if (t.inBounds(i, j) && !t.isSolid(i, j)) out.add(cellIndex(i, j));
    }
    return [...out];
  }

  /** The ramp under a world position (within a few centimetres of its deck), if any. */
  rampAt(x: number, y: number) {
    return this.ramps.find((r) => {
      // Along its deck, and no further from the deck's line than the girder is deep.
      const ux = r.dir * Math.cos(r.angle), uy = Math.sin(r.angle), dx = x - r.hx, dy = y - r.hy;
      const along = dx * ux + dy * uy;
      return along > -0.05 && along < r.len + 0.05 && Math.abs(dx * uy - dy * ux) < CELL * 0.9;
    });
  }

  /**
   * A vehicle with a wheel resting on the ramp's deck: within a wheel's radius (and a little) of
   * the deck's top face, which runs along the line out from the hinge, on the side a rider sits.
   */
  private rampRider(r: Ramp) {
    const c = Math.cos(r.angle), s = Math.sin(r.angle);
    for (const v of this.vehicles) {
      for (let n = 0; n < v.wheels.length; n++) {
        const p = v.wheels[n].translation(), wr = v.wheelRs[n] ?? v.geom.wheelR;
        const dx = p.x - r.hx, dy = p.y - r.hy, along = dx * r.dir * c + dy * s, above = -dx * r.dir * s + dy * c;
        if (along > -wr && along < r.len + wr && above > -0.02 && above < wr + 0.1) return v;
      }
    }
    return null;
  }

  /** Raise a ramp, or lower it (not onto anything in the way); never with a vehicle on it. */
  toggleRamp(r: Ramp) {
    const rider = this.rampRider(r);
    if (rider) return this.warn(`${rider.name} is on the ramp: drive it off before raising or lowering it.`, 'hints');
    if (r.raised) {
      // Anything it would come down on, all the way down to where it rests.
      let v: Vehicle | null = null;
      for (let a = r.angle - 0.02; a > r.rest.down - 0.02 && !v; a -= 0.02) v = this.rampObstacle(r, Math.max(a, r.rest.down));
      if (v) return this.warn(`${v.name} is in the way of the ramp: move it clear to lower it.`, 'hints');
    }
    r.raised = !r.raised;
    this.info(r.raised ? 'Ramp raising.' : 'Ramp lowering.');
    chirp(1, 2);
  }

  /**
   * A vehicle the ramp's deck would come down on at `angle`: one under the deck as it is now
   * (one riding on top just comes down with it) that the deck at `angle` would cut into.
   */
  private rampObstacle(r: Ramp, angle: number) {
    const c0 = Math.cos(r.angle), s0 = Math.sin(r.angle), c = Math.cos(angle), s = Math.sin(angle);
    for (const v of this.vehicles) {
      const p = v.body.translation(), rot = v.body.rotation(), rc = Math.cos(rot), rs = Math.sin(rot);
      // Under the deck now: on the far side of its line from where a rider would sit.
      const dx = p.x - r.hx, dy = p.y - r.hy, along = dx * r.dir * c0 + dy * s0;
      if (along < -0.2 || along > r.len + 0.2 || -dx * r.dir * s0 + dy * c0 > 0) continue;
      const reach = v.geom.hh + v.geom.wheelR * 2 + 0.05;
      for (let d = CELL * 0.6; d <= r.len; d += CELL / 2) {
        // The deck's point, in the vehicle's own frame: inside its hull, or between it and its wheels.
        const qx = r.hx + r.dir * d * c - p.x, qy = r.hy + d * s - p.y;
        const lx = qx * rc + qy * rs, ly = -qx * rs + qy * rc;
        // Up to the top of its boiler and stacks, over the hull (or its drone bay's deck).
        if (Math.abs(lx) < v.geom.hw + 0.05 && ly < v.geom.hh + RAMP.clearance && ly > -reach) return v;
      }
    }
    return null;
  }

  private removeRamp(r: Ramp) {
    for (const k of r.cells) this.terrain.girder[k] = 0;
    this.physics.removeCollider(r.collider, true);
    if (r.anchor) this.physics.removeCollider(r.anchor, true);
    this.ramps = this.ramps.filter((o) => o !== r);
    this.girderEdits++;
    this.reachAt = 0;
    this.entityVersion++;
  }

  /** Take a ramp down for all its plates back. */
  scrapRamp(r: Ramp) {
    this.removeRamp(r);
    const back = r.cost;
    this.resources.plates += back;
    this.info(`Ramp scrapped (+${back} plates).`);
  }

  /**
   * Ramps each frame: swing toward the resting angle for the way they're set, carrying whatever's
   * on them; the deck's cells count as girder cells once it's at rest (for drones to fly in front of and
   * winches to hook). When the ground changes they find their rest again, and one whose floor is
   * dug out from under its hinge falls to pieces.
   */
  private updateRamps(dt: number) {
    const t = this.terrain;
    const restChanged = this.rampsVersion !== t.version;
    this.rampsVersion = t.version;
    for (const r of [...this.ramps]) {
      if (restChanged && t.isLoadedCell(r.i, r.j)) {
        if (!t.isFloor(r.i, r.j - 1) && !r.cells.includes(cellIndex(r.i, r.j - 1))) {
          this.removeRamp(r);
          this.warn('A ramp\'s hinge lost its footing and it fell to pieces.', 'strut');
          continue;
        }
        const own = new Set(r.cells);
        r.rest = { up: this.rampRest(r.hx, r.hy, r.dir, r.len, 1, own), down: this.rampRest(r.hx, r.hy, r.dir, r.len, -1, own) };
      }
      const target = r.raised ? r.rest.up : r.rest.down;
      if (Math.abs(target - r.angle) < 1e-4) {
        if (!r.cells.length) {
          r.cells = this.rampCells(r);
          for (const k of r.cells) t.girder[k] = 1;
          this.reachAt = 0;
          this.girderEdits++;
        }
        continue;
      }
      const next = r.angle + Math.sign(target - r.angle) * Math.min(Math.abs(target - r.angle), RAMP.speed * dt);
      // Coming down onto a vehicle: it waits, held where it is, until the way is clear.
      const blocker = next < r.angle ? this.rampObstacle(r, next) : null;
      if (blocker && !r.blocked && this.time - r.warnedAt > 4) { r.warnedAt = this.time; this.warn(`The ramp is stopped: ${blocker.name} is in its way.`, 'hints'); }
      r.blocked = blocker?.name ?? null;
      if (blocker) continue;
      if (r.cells.length) { for (const k of r.cells) t.girder[k] = 0; r.cells = []; this.reachAt = 0; this.girderEdits++; }
      r.angle = next;
      this.poseRamp(r);
      // Whatever's on it rides along rather than sleeping through it.
      for (const v of this.vehicles) {
        const p = v.body.translation();
        if (Math.abs(p.x - (r.hx + r.dir * r.len / 2)) < r.len / 2 + 1 && Math.abs(p.y - r.hy) < r.len + 1) { for (const b of this.vehicleBodies(v)) b.wakeUp(); v.riding = this.time; }
      }
    }
  }
  private rampsVersion = -1;

  // ---------------------------------------------------------------- vehicle depots and vehicles

  /** The base a depot at (x, y) would belong to: the nearest one whose dig range it's in. */
  private baseFor(x: number, y: number) {
    let best: BaseSite | undefined, bestD = Infinity;
    for (const b of this.bases) {
      const d = dist({ x, y }, digCenter(b));
      if (d <= DIG_RADIUS && d < bestD) { best = b; bestD = d; }
    }
    return best;
  }

  /**
   * The ground in column i near row j: the first open row above rock or a girder, found by dropping
   * down through open space or climbing up through rock, at most `reach` rows. Null if none.
   */
  private groundNear(i: number, j: number, reach: number) {
    const t = this.terrain;
    if (t.isClear(i, j)) {
      for (let dj = 0; dj <= reach; dj++) {
        if (!t.isClear(i, j - dj)) return null;
        if (t.isFloor(i, j - dj - 1)) return j - dj;
      }
      return null;
    }
    for (let dj = 1; dj <= reach; dj++) if (t.isClear(i, j + dj)) return j + dj;
    return null;
  }

  /**
   * Where a vehicle depot would stand for a click at (x, y), and why it can't, if it can't. The
   * platform sits on the highest ground under the shed, on a foundation down to the lowest
   * (`foot`). `sides` is, left then right, the ramp down (or up) to the ground, or null where there
   * is no ground within reach beside it, or no headroom, and it gets a fence instead. `free`
   * leaves out whether it's affordable (only where it can go).
   */
  depotSite(x: number, y: number, wing = false, free = false): DepotSite {
    const t = this.terrain;
    const i = toCell(x);
    let j = toCell(y);
    const sides: DepotSide[] = [null, null];
    if (!t.isClear(i, j)) return { x, y, foot: y, sides, error: 'Vehicle depots must be placed in open space.' };
    while (j > 0 && t.isClear(i, j - 1)) j--;
    // The shed's columns: i - half to i + half - 1, its middle on the edge between them.
    const reach = Math.round(DEPOT.reach / CELL), half = Math.round(DEPOT.width / 2 / CELL);
    const shed = { x: i * CELL, y: j * CELL, foot: j * CELL, sides };
    // Whether it may go here at all comes first: no use fitting it where it can't be built.
    const base = this.baseFor(shed.x, shed.y);
    if (!base) return { ...shed, error: `Vehicle depots must be built within a base's dig range (${metres(DIG_RADIUS).toFixed(0)}m).` };
    if (this.depots.some((d) => d.baseId === base.id)) return { ...shed, baseId: base.id, error: 'This base already has a vehicle depot: one per base.' };
    // The ground under each of the shed's columns, which may step up or down a little.
    let top = -Infinity, low = Infinity;
    for (let di = -half; di < half; di++) {
      const g = this.groundNear(i + di, j, reach);
      if (g === null) return { ...shed, baseId: base.id, error: `The ground under a vehicle depot can only vary by ${metres(DEPOT.reach).toFixed(2)}m.` };
      top = Math.max(top, g); low = Math.min(low, g);
    }
    if (top - low > reach) return { ...shed, baseId: base.id, error: `The ground under a vehicle depot can only vary by ${metres(DEPOT.reach).toFixed(2)}m.` };
    const site = { ...shed, y: top * CELL, foot: low * CELL, baseId: base.id };
    // Struts don't count: the depot stands in front of them (see DepotBody), so it can share
    // their columns, and they never change where its ramps go.
    const room = this.room(i, top, -half, half - 1, 5, false);
    if (room === 'room') return { ...site, error: `Not enough room for a vehicle depot (needs ${metres(DEPOT.width).toFixed(1)}m × ${metres(1.25).toFixed(1)}m).` };
    if (room === 'built') return { ...site, error: 'Something is already built there.' };
    sides.splice(0, 2, ...this.depotSides(i, top, wing));
    if (sides.every((g) => g === null)) return { ...site, error: `A vehicle depot needs ground within ${metres(DEPOT.climb).toFixed(1)}m up or down at one end at least, to ramp down (or up) to.` };
    if (!free && !this.canAfford(DEPOT.cost)) return { ...site, error: 'A vehicle depot needs 6 scrap and 4 copper plates.' };
    return site;
  }

  /**
   * A depot's ramp off each end (left, then right) for a shed over columns i - half..i + half - 1
   * whose platform stands on row `top`: null where it gets a fence. Each end follows the ground
   * out column by column (it may step up or down, as long as it stays within climb of the
   * platform), then picks where the ramp meets it. Any end will do where no ground pokes up
   * through the ramp and it has headroom all along; the shortest that is gentle enough wins, else
   * the least steep.
   */
  private depotSides(i: number, top: number, wing: boolean): DepotSide[] {
    const half = Math.round(DEPOT.width / 2 / CELL);
    const deckTop = top * CELL + DEPOT.deck, climb = Math.round(DEPOT.climb / CELL);
    return [-1, 1].map((s) => {
      // The ramps are narrow enough to run in front of buildings (see DepotBody), so a depot
      // unfolded beside the base ramps down in front of it: the base's cells don't block that end.
      const passes = wing && s < 0;
      const edge = s < 0 ? i - half : i + half, ground: number[] = [];
      for (let d = 0, row = top; d < Math.round(DEPOT.ramp / CELL); d++) {
        const g = this.groundNear(edge + s * d, row, climb);
        if (g === null || Math.abs(g - top) > climb) break;
        ground.push(g * CELL);
        row = g;
      }
      const minCells = Math.min(ground.length, Math.round(DEPOT.rampMin / CELL));
      let best: { run: number; y: number; slope: number } | null = null;
      for (let e = 0; e < ground.length; e++) {
        const run = (e + 1) * CELL, y = ground[e], slope = Math.abs(y - deckTop) / run;
        if (slope > DEPOT.steepest) continue;
        const line = (d: number) => deckTop + (y - deckTop) * (d / run);
        let fits = true;
        for (let c = 0; c <= e && fits; c++) {
          // Ground under the ramp may stand up to 10cm proud of it at the column's inner edge
          // (the wheels ride over that); and the ramp needs headroom above it.
          const above = this.room(edge + s * c, toCell(line((c + 0.5) * CELL) + 0.05), 0, 0, 2, false);
          if (ground[c] > line(c * CELL) + 0.1 || above === 'room' || (above === 'built' && !passes)) fits = false;
        }
        if (!fits) continue;
        if (slope <= DEPOT.slope && e + 1 >= minCells) { best = { run, y, slope }; break; }
        if (!best || slope < best.slope) best = { run, y, slope };
      }
      return best && { run: best.run, y: best.y };
    });
  }

  /** Build a vehicle depot at (x, y), as the Depot upgrade (`wing`) or anywhere (the showroom, tests). */
  placeDepot(atX: number, atY: number, wing = false) {
    const site = this.depotSite(atX, atY, wing);
    if (site.error || !site.baseId || !this.pay(DEPOT.cost)) return this.warn(site.error ?? 'A vehicle depot needs 6 scrap and 4 copper plates.', 'hints');
    // A raised floor the vehicle drives up onto, on a foundation down to the ground, with a ramp
    // down (or up) to the ground or a fence at each end.
    const { x, y, foot, sides } = site, hw = DEPOT.width / 2, top = y + DEPOT.deck, bottom = foot - 0.1;
    const colliders = [this.depotSolid(RAPIER.ColliderDesc.cuboid(hw, (top - bottom) / 2).setTranslation(x, (top + bottom) / 2))];
    const d: Depot = { id: nextId++, baseId: site.baseId, x, y, foot, sides, colliders, sideCells: [[], []], design: { ...DEFAULT_DESIGN }, since: this.time, wing, job: null, program: structuredClone(EMPTY_PROGRAM) };
    for (const n of [0, 1]) { colliders.push(this.depotSideCollider(d, n)); this.occupyDepotSide(d, n); }
    this.depots.push(d);
    this.occupy(x - hw + 0.05, y, x + hw - 0.05, top + DEPOT.height, 1);
    this.entityVersion++;
    this.info(`Vehicle depot ${wing ? 'deployed' : 'built'}. Click it (or press Vehicle, V) to design a mining vehicle there.`, undefined, 'elated');
  }

  /** A piece of a depot's structure: solid ground to vehicles, drones and debris. */
  private depotSolid(desc: RAPIER.ColliderDesc) {
    return this.physics.createCollider(desc.setFriction(0.9).setCollisionGroups(groups(G_TERRAIN, G_BOT | G_DEBRIS | G_VEHICLE)), this.terrainBody);
  }

  /** The collider for a depot's end `n` (0 left, 1 right): its ramp down (or up) to the ground, or a fence. */
  private depotSideCollider(d: Depot, n: number) {
    const s = n ? 1 : -1, side = d.sides[n], ex = d.x + s * DEPOT.width / 2, top = d.y + DEPOT.deck;
    if (side === null) return this.depotSolid(RAPIER.ColliderDesc.cuboid(0.02, DEPOT.fence / 2).setTranslation(ex - s * 0.02, top + DEPOT.fence / 2));
    // A slab along the deck, as deep as the truss it's drawn as (see DepotBody), not a wedge
    // filled in to the ground: what's under it stays open.
    const fx = ex + s * side.run, g = side.y, deep = DEPOT.rampDepth;
    return this.depotSolid(RAPIER.ColliderDesc.convexHull(new Float32Array([ex, top, fx, g, fx, g - deep, ex, top - deep]))!);
  }

  /**
   * Mark the cells a depot's ramp at end `n` stands in as built on, keeping the ones it marked
   * (`sideCells`) so a refit clears only those: the wing's left ramp runs in front of the base,
   * whose cells stay its own.
   */
  private occupyDepotSide(d: Depot, n: number) {
    const side = d.sides[n], t = this.terrain, cells: number[] = [];
    d.sideCells[n] = cells;
    if (side === null) return;
    const s = n ? 1 : -1, ex = d.x + s * DEPOT.width / 2, fx = ex + s * side.run, top = d.y + DEPOT.deck;
    const x0 = Math.min(ex, fx) + 0.05, x1 = Math.max(ex, fx) - 0.05, y0 = Math.min(side.y, d.y), y1 = Math.max(side.y, top);
    for (let j = toCell(y0); j <= toCell(y1 - 0.001); j++) for (let i = toCell(x0); i <= toCell(x1); i++) {
      if (!t.inBounds(i, j) || t.occupied[cellIndex(i, j)]) continue;
      t.occupied[cellIndex(i, j)] = 1;
      cells.push(cellIndex(i, j));
    }
  }

  /**
   * Depots' ramps each frame the ground or the girders change: each end is fitted again as it
   * would be for a new depot there, so a ramp whose ground is dug away reaches down to the new
   * ground (or gives way to a fence), and one that finds a girder or fresh ground in its way
   * meets that instead.
   */
  private updateDepotSides() {
    const t = this.terrain;
    if (this.depotSidesAt === t.version && this.depotSidesGirders === this.girderEdits) return;
    this.depotSidesAt = t.version;
    this.depotSidesGirders = this.girderEdits;
    for (const d of this.depots) {
      const i = Math.round(d.x / CELL), top = Math.round(d.y / CELL);
      if (!t.isLoadedCell(i, top)) continue;
      // Its own ramps' cells mustn't count as something built in their way.
      for (const cells of d.sideCells) for (const k of cells) t.occupied[k] = 0;
      const sides = this.depotSides(i, top, d.wing);
      for (const n of [0, 1]) {
        const was = d.sides[n], now = sides[n];
        const same = was === null ? now === null : now !== null && Math.abs(was.run - now.run) < 1e-6 && Math.abs(was.y - now.y) < 1e-6;
        if (!same) {
          d.sides = d.sides.map((o, m) => (m === n ? now : o));
          this.physics.removeCollider(d.colliders[1 + n], true);
          d.colliders[1 + n] = this.depotSideCollider(d, n);
          // Anything standing on that end isn't held parked on ground that has moved.
          const ex = d.x + (n ? 1 : -1) * DEPOT.width / 2;
          for (const v of this.vehicles) {
            const p = v.body.translation();
            if (Math.abs(p.x - ex) < DEPOT.ramp + 1 && Math.abs(p.y - d.y) < 2) { v.riding = this.time; v.parked = null; for (const b of this.vehicleBodies(v)) b.wakeUp(); }
          }
          this.reachAt = 0;
          this.entityVersion++;
        }
        this.occupyDepotSide(d, n);
      }
    }
  }
  private depotSidesAt = -1;
  private depotSidesGirders = -1;

  /** The depot under a world position, if any: its shed, floor to roof. */
  depotAt(x: number, y: number) {
    return this.depots.find((d) => Math.abs(x - d.x) <= DEPOT.width / 2 && y >= d.y - 0.1 && y <= d.y + DEPOT.deck + DEPOT.height + 0.1);
  }

  /**
   * The Vehicle button: open the design panel at a depot that doesn't have its vehicle out (or the
   * one given), or if every depot's vehicle is already out, take the wheel of the next one.
   */
  openDesigner(depotId?: number) {
    if (this.intro.phase !== 'done') return;
    if (!this.depots.length) return this.warn('Deploy the vehicle depot first (7).', 'hints');
    // V: the depot the vehicle being driven is parked on (to refit it), else one without its vehicle out, else any with its vehicle parked.
    const home = this.driving && this.depots.find((d) => d.id === this.driving!.depotId && this.parkedAt(d));
    const depot = depotId !== undefined ? this.depots.find((d) => d.id === depotId)
      : home || this.depots.find((d) => !this.vehicleOf(d)) || this.depots.find((d) => this.parkedAt(d));
    if (!depot) return this.nextVehicle();
    this.designing = depot.id;
    this.programming = null;
    this.tutorialNote('open:designer');
  }

  /** Take the wheel of the next vehicle out, if there is another to take. */
  private nextVehicle() {
    const next = this.vehicles[(this.vehicles.indexOf(this.driving!) + 1) % this.vehicles.length];
    if (next && next !== this.driving) this.selectAt(next.body.translation().x, next.body.translation().y);
    else this.warn('Each depot keeps one vehicle at a time. Scrap one to build another.', 'hints');
  }

  /** The vehicle a depot has out, if any. */
  vehicleOf(d: Depot) { return this.vehicles.find((v) => v.depotId === d.id); }

  /** The vehicle parked on a depot's deck (it can be refitted there), if any. */
  parkedAt(d: Depot) {
    const v = this.vehicleOf(d);
    if (!v || v.turn) return undefined;
    const p = v.body.translation();
    return Math.abs(p.x - d.x) < DEPOT.width / 2 && Math.abs(p.y - (d.y + DEPOT.deck + 0.3)) < 0.35 && Math.abs(v.body.linvel().x) < 0.3 ? v : undefined;
  }

  /** What the next vehicle built will be called, unless the player names it. */
  get nextVehicleName() {
    const n = this.vehiclesBuilt;
    return VEHICLE_NAMES[n % VEHICLE_NAMES.length] + (n >= VEHICLE_NAMES.length ? ' II' : '');
  }

  /**
   * Build a vehicle to `design` at a depot (the one given, else the first without its vehicle out)
   * and take the wheel. Without a depot free, take the wheel of the next vehicle instead.
   */
  buildVehicle(design: VehicleDesign = DEFAULT_DESIGN, depotId?: number, name?: string) {
    if (this.intro.phase !== 'done') return;
    if (!this.depots.length) return this.warn('Deploy the vehicle depot first (7).', 'hints');
    const free = depotId === undefined ? this.depots.find((d) => !this.vehicleOf(d) && !d.job) : this.depots.find((d) => d.id === depotId);
    if (!free) return this.nextVehicle();
    if (free.job) return this.warn('That depot is already at work.', 'hints');
    const out = this.vehicleOf(free);
    if (out) return this.warn(`Each depot keeps one vehicle at a time: ${out.name} is out. Park it on the depot to refit it, or scrap it to build another.`, 'hints');
    const d = { ...DEFAULT_DESIGN, ...design };
    const stats = vehicleStats(d, this.bucketSize);
    if (stats.errors.length) return this.warn(stats.errors[0], 'hints');
    const locked = lockedParts(d, this.researched);
    if (locked.length) return this.warn(`Research ${locked.map((id) => TECHS.find((t) => t.id === id)!.name).join(' and ')} first.`, 'hints');
    if (!this.pay(stats.cost)) return this.warn(`Not enough materials for this vehicle (${costText(stats.cost)}).`, 'hints');
    free.design = d;
    free.job = { kind: 'build', design: d, name: name?.trim().slice(0, 20) || undefined, progress: 0 };
    this.designing = null;
    this.entityVersion++;
    this.info(`The depot is building ${free.job.name ?? this.nextVehicleName}.`);
  }

  /**
   * Refit the vehicle parked on a depot to a new design: what's added is paid for, what's taken
   * off comes back. Its bin or tank has to be empty (it unloads on the deck). It's rebuilt under
   * the same name, as a depot job, and phases back in when that's done.
   */
  refitVehicle(design: VehicleDesign, depotId: number) {
    const depot = this.depots.find((d) => d.id === depotId);
    const v = depot && this.parkedAt(depot);
    if (!depot || !v) return this.warn('Park the vehicle on its depot to refit it.', 'hints');
    if (depot.job) return this.warn('That depot is already at work.', 'hints');
    const d = { ...DEFAULT_DESIGN, ...design };
    const stats = vehicleStats(d, this.bucketSize);
    if (stats.errors.length) return this.warn(stats.errors[0], 'hints');
    const locked = lockedParts(d, this.researched);
    if (locked.length) return this.warn(`Research ${locked.map((id) => TECHS.find((t) => t.id === id)!.name).join(' and ')} first.`, 'hints');
    if (bucketTotal(v) > 0.01 || v.water > 0.01) return this.warn(`${v.name} is still unloading.`, 'hints');
    const { pay, back } = refitCost(v.stats.cost, stats.cost);
    if (!this.pay(pay)) return this.warn(`Not enough materials for the refit (${costText(pay)}).`, 'hints');
    for (const [k, n] of Object.entries(back) as [Resource, number][]) this.resources[k] += n;
    depot.design = d;
    depot.job = { kind: 'refit', design: d, name: v.name, progress: 0 };
    this.removeVehicle(v);
    this.entityVersion++;
    this.designing = null;
    this.info(`${v.name} is being refitted.`);
  }

  /** Depots at work: building or refitting a vehicle, which rolls out when it's done. */
  private updateDepots(dt: number) {
    for (const depot of this.depots) {
      const job = depot.job;
      // A recovery's progress follows its sequence (see updateRecovery).
      if (!job || job.kind === 'recover') continue;
      const power = depot.baseId === 'main' ? this.boiler.ratio : 1;
      job.progress += (dt * power) / (job.kind === 'build' ? VEHICLE.buildTime : VEHICLE.refitTime);
      if (job.progress < 1) continue;
      depot.job = null;
      this.entityVersion++;
      // Centred on the deck by its whole drawn length, bin to drill tip, so even the long chassis
      // clears a fence at either end.
      const v = this.spawnVehicle(this.depotSpawn(depot, job.design), depot.id, job.design, job.name);
      this.info(job.kind === 'build' ? `${v.name} rolls out of the depot.` : `${v.name} is refitted.`);
      chirp(1, 4);
      if (!this.driving) this.selectAt(v.body.translation().x, v.body.translation().y);
    }
  }

  /** Where a tank's hose comes off its reel, at the back of the tank (world units). */
  hoseTop(v: Vehicle) {
    const p = v.body.translation(), a = v.body.rotation();
    const lx = -v.facing * (v.geom.bucketX + 0.15), ly = v.geom.bucketY + 0.1;
    return { x: p.x + lx * Math.cos(a) - ly * Math.sin(a), y: p.y + lx * Math.sin(a) + ly * Math.cos(a) };
  }

  /**
   * A tank's hose: lowered (Space, while it's driven), it pays out straight down from its reel
   * until it meets the ground or runs out, and its nozzle draws water through a fluid port until
   * the tank is full or there's nothing to draw, when it reels itself in.
   */
  private updateHose(v: Vehicle, dt: number) {
    const h = v.hose, cap = v.stats.tank;
    if (v === this.driving) h.down = this.drive.drill;
    const top = this.hoseTop(v), t = this.terrain;
    let reach = VEHICLE.hose.reach;
    for (let d = 0; d <= VEHICLE.hose.reach; d += CELL / 2) {
      const i = Math.floor(top.x / CELL), j = Math.floor((top.y - d) / CELL);
      if (!t.isOpen(i, j)) { reach = Math.max(0, d - CELL / 2); break; }
    }
    const target = h.down ? reach : 0;
    h.len += Math.max(-VEHICLE.hose.speed * dt, Math.min(VEHICLE.hose.speed * dt, target - h.len));
    const drawing = h.down && h.len >= target - 0.02 && v.water < cap;
    if (drawing) {
      h.port ??= this.ports.open(Fluid.Water);
      // Near full, it draws no more than the room left over the time the last counts take to come in.
      const cells = discCells(top.x, top.y - h.len, 2 * CELL), rate = Math.min(VEHICLE.hose.fill, (cap - v.water) / 0.75);
      if (h.port) this.ports.set(h.port, cells, -rate / cells.length);
    } else if (h.port) this.ports.set(h.port, h.port.cells, 0);
    if (h.port) {
      const took = this.ports.collect(h.port).taken;
      v.water = Math.min(cap, v.water + took);
      // Counts come in a couple of times a second, so "nothing drawn" means nothing for a while.
      h.idle = drawing && took <= 0.01 ? h.idle + dt : 0;
    }
    if (h.down && v.water >= cap - 0.05) {
      h.down = false;
      this.info(`${v.name}'s tank is full: ${Math.round(v.water * BOILER.litres).toLocaleString()} litres. Take it back to the depot for the boiler.`);
    } else if (drawing && h.idle > 3) {
      h.down = false;
      h.idle = 0;
      this.warn(`${v.name}'s hose found no water to draw. Lower it into a pool of water.`, 'hints');
    }
    if (v === this.driving) this.drive.drill = h.down;
  }

  // ---------------------------------------------------------------- winch and recovery

  /** Where the winch's cable leaves the vehicle: the deck stand over its middle (world units). */
  winchMount(v: Vehicle) {
    const p = v.body.translation(), a = v.body.rotation(), ly = v.geom.bayY;
    return { x: p.x - ly * Math.sin(a), y: p.y + ly * Math.cos(a) };
  }

  /** H: ready the winch of the vehicle being driven (a click then fires it), or let it go. */
  toggleWinch() {
    const v = this.driving;
    if (!v || this.recovery?.v === v) return;
    if (v.winch.aim || v.winch.anchor) return this.releaseWinch(v);
    v.winch.aim = true;
    this.info('Winch ready: click where to anchor the cable. W winds it in, S lets it out; H or right-click lets go.', 'hints');
  }

  releaseWinch(v: Vehicle) {
    v.winch.aim = false;
    v.winch.anchor = null;
    v.winch.strain = 0;
  }

  /** Fire the winch's cable toward (x, y): it hooks onto the first rock, strut or girder it meets within reach. */
  fireWinch(v: Vehicle, x: number, y: number) {
    const m = this.winchMount(v), t = this.terrain, d = Math.hypot(x - m.x, y - m.y);
    if (d < 0.05) return;
    const ux = (x - m.x) / d, uy = (y - m.y) / d;
    for (let r = 0.25; r <= VEHICLE.winch.reach; r += CELL / 3) {
      const px = m.x + ux * r, py = m.y + uy * r, i = Math.floor(px / CELL), j = Math.floor(py / CELL);
      if (!t.inBounds(i, j)) break;
      const k = cellIndex(i, j);
      const kind = t.girder[k] ? 'girder' : t.strut[k] ? 'strut' : t.isSolid(i, j) ? 'rock' : null;
      if (!kind) continue;
      // Rock it hooks into is anchored a little short of where it hit; soft ground can tear out.
      const mat = t.material[k], soft = kind === 'rock' && (mat === Mat.Dirt || mat === Mat.Rubble);
      v.winch = { aim: false, anchor: { x: px - ux * 0.04, y: py - uy * 0.04, kind, soft, j }, len: r, strain: 0 };
      chirp(1, 2);
      return;
    }
    this.warn(`Nothing for the winch to anchor to within ${metres(VEHICLE.winch.reach).toFixed(0)}m that way.`, 'hints');
  }

  /**
   * The winch at work: W winds the cable in, S lets it out, and it pulls the vehicle toward its
   * anchor when the cable is taut, harder than the engine can drive it. An anchor in soft ground
   * pulled hard tears out; winching up to a girder from below hops the vehicle up onto it.
   */
  private updateWinch(v: Vehicle, input: { tilt: number }, dt: number) {
    const w = v.winch, a = w.anchor;
    if (!a) return;
    w.len = Math.max(0.3, Math.min(VEHICLE.winch.reach, w.len - input.tilt * VEHICLE.winch.wind * dt));
    const m = this.winchMount(v), dx = a.x - m.x, dy = a.y - m.y, d = Math.hypot(dx, dy);
    const ux = dx / d, uy = dy / d, vel = v.body.linvel(), out = -(vel.x * ux + vel.y * uy);
    const mass = v.body.mass() + v.wheels.reduce((s, b) => s + b.mass(), 0), cap = mass * 9.81 * VEHICLE.winch.pull;
    const stretch = d - w.len;
    let pull = 0;
    if (stretch > 0) {
      pull = Math.min(cap, mass * (stretch * 40 + Math.max(0, out) * 8));
      v.body.applyImpulse({ x: ux * pull * dt, y: uy * pull * dt }, true);
    }
    // Soft ground gives way under a hard pull.
    w.strain = a.soft && pull > cap * 0.6 ? w.strain + dt : 0;
    if (w.strain > VEHICLE.winch.tearAfter) {
      this.gpu?.burst(a.x, a.y, 30, Mat.Dirt, 1.5, 0.15);
      this.releaseWinch(v);
      return this.warn(`The winch's anchor tore out of the soft ground. Try sound rock, a strut or a girder.`, 'hints');
    }
    // Up against a girder's underside: hop up onto it.
    const p = v.body.translation(), under = a.j * CELL, top = p.y + v.geom.hh + 0.12;
    if (a.kind === 'girder' && p.y < under && top >= under - 0.08 && Math.abs(p.x - a.x) < v.geom.hw + 0.3) {
      const lift = (a.j + 1) * CELL - (p.y + v.geom.wheelY - v.geom.wheelR) + 0.06;
      for (const b of this.vehicleBodies(v)) {
        const q = b.translation();
        b.setTranslation({ x: q.x, y: q.y + lift }, true);
        b.setLinvel({ x: 0, y: 1.2 }, true);
      }
      this.releaseWinch(v);
      chirp(1, 3);
      this.info(`${v.name} hops up onto the girder.`, 'hints');
    }
  }

  /**
   * Is the vehicle being driven stuck? Completely under water, or the throttle held for most of
   * the last few seconds while it hardly moved. K.O.I. offers help once, until it gets going again.
   */
  private checkStuck(v: Vehicle, input: { throttle: number }) {
    const st = v.stuck, p = v.body.translation();
    const stuck = this.stuckNow(v, input);
    // Moving freely again (well away from where help was offered): it can be offered again.
    if (st.offered && st.since && Math.hypot(p.x - st.since.x, p.y - st.since.y) > 2) { st.offered = false; st.since = null; }
    if (st.offered || this.koiOffer || this.koiTalk || !stuck) return;
    st.offered = true;
    st.since = { x: p.x, y: p.y };
    this.makeKoiOffer('stuck', 'Uh oh, looks like you\'re stuck! Let me know if you want a hand!', () => RECOVERY_TALK, 40);
  }

  /**
   * Stuck detection, each frame for a vehicle being driven or running a program: completely under
   * water, or the throttle held for most of the last few seconds while it hardly moved. Crawling
   * along behind its drill as it cuts doesn't count as held.
   */
  private stuckNow(v: Vehicle, input: { throttle: number }) {
    const st = v.stuck, p = v.body.translation(), cfg = VEHICLE.stuck;
    st.samples.push({ t: this.time, held: input.throttle !== 0 && !(v.drilling && Number.isFinite(v.crawl)), x: p.x, y: p.y });
    while (st.samples.length && st.samples[0].t < this.time - cfg.window) st.samples.shift();
    let held = 0;
    for (let n = 1; n < st.samples.length; n++) if (st.samples[n].held) held += st.samples[n].t - st.samples[n - 1].t;
    const xs = st.samples.map((s) => s.x), ys = st.samples.map((s) => s.y);
    const moved = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const f = this.gpu?.fluidSnapshot, wet = (x: number, y: number) => {
      const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
      return !!f && this.terrain.inBounds(i, j) && f[cellIndex(i, j) * 4] > 0.8;
    };
    const top = this.winchMount(v), submerged = wet(p.x, p.y) && wet(top.x, top.y);
    return submerged || (held > cfg.held && moved < cfg.moved);
  }

  /**
   * Recover a depot's vehicle, wherever it is: the camera goes to it, it fades into its hologram
   * and dumps what it carries where it stands (a bin's load spills, a tank's water pours out), then
   * the camera comes back to the depot, where it phases back in. Free, but it takes a moment.
   */
  recoverVehicle(depotId: number) {
    const depot = this.depots.find((d) => d.id === depotId), v = depot && this.vehicleOf(depot);
    if (!depot || !v) return this.warn('That depot has no vehicle out to recover.', 'hints');
    if (this.parkedAt(depot)) return this.warn(`${v.name} is already home.`, 'hints');
    if (depot.job || this.recovery) return this.warn('Busy: one thing at a time.', 'hints');
    this.releaseWinch(v);
    if (this.driving === v) this.driving = null;
    this.designing = null;
    this.recovery = { v, depot, t: 0, dumped: false };
    this.info(`Recovering ${v.name}.`);
  }

  private updateRecovery(dt: number) {
    const r = this.recovery;
    if (!r) return;
    const { to, fade, back } = VEHICLE.recover, v = r.v;
    r.t += dt;
    if (!v.removed) {
      const p = v.body.translation();
      this.focus = { x: p.x, y: p.y + 0.6 };
      v.ghost = Math.max(0, Math.min(1, (r.t - to) / fade));
      // Halfway faded, it lets go of its load.
      if (!r.dumped && v.ghost > 0.5) {
        r.dumped = true;
        const spilled = this.spill(p.x, p.y, v.bucket, 0);
        v.bucket = {};
        if (v.water > 0.01) this.releaseWater(p.x, p.y + 0.1, v.water);
        if (spilled || v.water > 0.01) this.pushLog(`${v.name} dumped its load where it stood.`, 'info');
        v.water = 0;
      }
      if (r.t >= to + fade) {
        this.removeVehicle(v);
        r.depot.job = { kind: 'recover', design: v.design, name: v.name, progress: 0 };
        this.entityVersion++;
      }
      return;
    }
    const job = r.depot.job!;
    this.focus = { x: r.depot.x, y: r.depot.y + 1 };
    job.progress = Math.min(1, (r.t - to - fade) / back);
    if (job.progress < 1) return;
    r.depot.job = null;
    this.entityVersion++;
    const nv = this.spawnVehicle(this.depotSpawn(r.depot, job.design), r.depot.id, job.design, job.name);
    this.recovery = null;
    this.focus = null;
    this.info(`${nv.name} is back at the depot.`);
    chirp(1, 4);
  }

  /** Where a vehicle of `design` stands on a depot's deck: centred by its drawn length. */
  depotSpawn(depot: Depot, design: VehicleDesign) {
    const g = vehicleGeom(design), front = g.pivotX + (design.drill === 'none' ? 0.05 : g.drillLen), back = g.binOnDeck ? g.hw : g.bucketX + 0.12;
    return { x: depot.x + (back - front) / 2, y: depot.y + DEPOT.deck + 0.3 };
  }

  /**
   * Step the game `seconds` on in frames of 1/30 s (tests). Each readback of the GPU's fluid state
   * is waited for where it falls due, so what the game sees of the fluids, and what the ports are
   * credited with, is the same however busy the GPU is. Played live, readbacks land whenever the
   * GPU gets to them. `each` runs after every frame; returning true stops early.
   */
  async advance(seconds: number, each?: (frame: number) => boolean | void) {
    // The live frame loop holds off meanwhile, or it would step the game between these frames.
    const outer = this.readbackDue, paused = this.paused;
    this.readbackDue = false;
    this.paused = true;
    try {
      for (let n = 0; n < Math.round(seconds * 30); n++) {
        this.update(1 / 30);
        if (each?.(n)) break;
        if (this.readbackDue) { this.readbackDue = false; await this.gpu?.readback(); }
      }
    } finally {
      this.readbackDue = outer;
      this.paused = paused;
    }
  }

  /**
   * Take a fresh readback and pass on what it credits, so the fluid snapshot and what the ports
   * have moved agree (tests). One frame passes, for the vehicles, pumps and boiler to collect
   * their ports' credit; no readback is taken in it, so the snapshot stays the one they collected.
   */
  async settleFluids() {
    // The first waits out any readback already on its way, which may predate the last frame.
    await this.gpu?.readback();
    await this.gpu?.readback();
    this.ports.update();
    const outer = this.readbackDue;
    this.readbackDue = false;
    this.update(1 / 30);
    this.readbackDue = outer;
  }

  /** Finish every depot's job at once (tests). */
  finishDepotJobs() {
    for (const d of this.depots) if (d.job) d.job.progress = 1;
    this.updateDepots(0);
  }

  /** A vehicle of `design` with its hull's middle at `at`, belonging to depot `depotId` (-1: none). */
  private spawnVehicle(at: Vec, depotId: number, design: VehicleDesign, name?: string) {
    const geom = vehicleGeom(design), stats = vehicleStats(design, this.bucketSize);
    const { x, y } = at;
    const chassisGroups = groups(G_VEHICLE, G_TERRAIN | G_DEBRIS);
    const body = this.physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y).setCcdEnabled(true).setAngularDamping(1.5));
    // The design's whole mass (fittings and all), shared between the hull and the wheels (see
    // VEHICLE.wheelShare), so a heavier design is harder for its engine to haul uphill.
    // The long chassis's axles sit on carriers that slide on the hull (see VEHICLE.suspension),
    // whose mass comes out of the hull's.
    const mass = stats.mass * VEHICLE.massScale, sprung = design.length === 'long', wheelMass = mass * VEHICLE.wheelShare;
    const carrierMass = sprung ? wheelMass * VEHICLE.suspension.carrier : 0;
    const hullMass = mass * (1 - VEHICLE.wheelShare * geom.wheelXs.length) - carrierMass * geom.wheelXs.length;
    this.physics.createCollider(RAPIER.ColliderDesc.cuboid(geom.hw, geom.hh).setDensity(hullMass / (4 * geom.hw * geom.hh)).setFriction(0.05).setCollisionGroups(chassisGroups), body);
    // Each wheel's mass is set rather than its density, so it keeps it as it changes size in a turn.
    const wheelRs = wheelRadii(geom, 1);
    const wheels: RAPIER.RigidBody[] = [], motors: RAPIER.RevoluteImpulseJoint[] = [];
    const carriers: (RAPIER.RigidBody | null)[] = [], mounts: (RAPIER.PrismaticImpulseJoint | null)[] = [];
    geom.wheelXs.forEach((wx, n) => {
      const ay = axleY(geom, wheelRs[n]);
      const wheel = this.physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x + wx, y + ay).setCcdEnabled(true));
      this.physics.createCollider(RAPIER.ColliderDesc.ball(wheelRs[n]).setMass(wheelMass).setFriction(1.6).setRestitution(0).setCollisionGroups(chassisGroups), wheel);
      let joint: RAPIER.RevoluteImpulseJoint;
      if (sprung) {
        // Hull → carrier: a slide along the hull's up axis, `travel` either way, sprung by its motor (updateSuspension).
        const carrier = this.physics.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x + wx, y + ay)
          .setAdditionalMassProperties(carrierMass, { x: 0, y: 0 }, wheelMass * wheelRs[n] ** 2));
        const slide = RAPIER.JointData.prismatic({ x: wx, y: ay }, { x: 0, y: 0 }, { x: 0, y: 1 });
        slide.limitsEnabled = true;
        slide.limits = [-VEHICLE.suspension.travel, VEHICLE.suspension.travel];
        const mount = this.physics.createImpulseJoint(slide, body, carrier, true) as RAPIER.PrismaticImpulseJoint;
        mount.configureMotorModel(RAPIER.MotorModel.ForceBased);
        joint = this.physics.createImpulseJoint(RAPIER.JointData.revolute({ x: 0, y: 0 }, { x: 0, y: 0 }), carrier, wheel, true) as RAPIER.RevoluteImpulseJoint;
        carriers.push(carrier);
        mounts.push(mount);
      } else {
        joint = this.physics.createImpulseJoint(RAPIER.JointData.revolute({ x: wx, y: ay }, { x: 0, y: 0 }), body, wheel, true) as RAPIER.RevoluteImpulseJoint;
        carriers.push(null);
        mounts.push(null);
      }
      wheels.push(wheel);
      motors.push(joint);
    });
    const v: Vehicle = {
      id: nextId++, name: name ?? this.nextVehicleName, depotId, design: { ...design }, geom, stats, motorCap: geom.wheelXs.map(() => -1), loadMass: 0, axles: [...geom.wheelXs], wheelRs,
      body, wheels, motors, carriers, mounts, springMass: geom.wheelXs.map(() => -1), facing: 1, turn: null, turnStyle: turnStyleFor(design), drillAngle: 0, levelling: false, pickup: false, bore: null, drilling: false, bucket: {}, braceAt: 0, crawl: Infinity, slipping: false, upset: 0, unloading: false, fullWarned: false, removed: false,
      water: 0, hose: { down: false, len: 0, port: null, idle: 0 }, age: 0,
      winch: { aim: false, anchor: null, len: 0, strain: 0 }, stuck: { samples: [], offered: false, since: null }, ghost: 0, auto: idleAuto(), lane: 0, yielding: null, riding: -1e9, parked: null, brake: 1,
    };
    this.vehiclesBuilt++;
    this.vehicles.push(v);
    this.entityVersion++;
    return v;
  }
  private vehiclesBuilt = 0;

  /** Cells a vehicle's bin holds: its bin's share of the researched bucket size. */
  bucketCap(v: Vehicle) { return vehicleStats(v.design, this.bucketSize).holds; }

  /**
   * The drone bay key (G) on the vehicle being driven: call the nearest drone to land on it, or if
   * one already calls it home, send that one back to a free pad at a base.
   */
  callDrone() {
    const v = this.driving;
    if (!v) return;
    if (!v.design.droneBay) return this.warn(`${v.name} has no drone bay. Build one with a bay at its depot.`, 'hints');
    const crew = this.bayDrone(v);
    if (crew) {
      const pad = this.freeBasePad();
      if (!pad) return this.warn(`Every landing pad at the bases is taken: ${crew.name} stays aboard ${v.name}.`, 'hints');
      this.movePad(crew, pad);
      return this.info(`${crew.name} leaves ${v.name}'s bay and flies home.`, 'drones');
    }
    const p = v.body.translation();
    const free = this.bots.filter((b) => !b.dead && !this.padVehicle(b.pad))
      .sort((a, b) => dist(a.body.translation(), p) - dist(b.body.translation(), p));
    if (!free.length) return this.warn('No drone to call: every drone already rides a vehicle.', 'hints');
    this.movePad(free[0], bayPad(v));
    this.info(`${free[0].name} is coming to land on ${v.name}.`, 'drones');
  }

  /** A base landing pad no drone calls home, if any. */
  private freeBasePad() {
    const used = new Set(this.bots.filter((b) => !b.dead).map((b) => b.pad));
    return this.pads.find((pad) => !used.has(pad) && !pad.startsWith('vehicle'));
  }

  /** Give a drone a new home pad: one sitting on its old pad takes off for the new one. */
  private movePad(bot: Bot, pad: string) {
    bot.pad = pad;
    if (bot.state === 'docked') { bot.path = []; this.goDepot(bot); }
  }

  /**
   * A vehicle carrying a drone has gone: the drone flies to a free pad at a base, or with none
   * free it's packed away for parts, its cargo into the stockpiles.
   */
  private rehome(bot: Bot, why: string) {
    const pad = this.freeBasePad();
    if (pad) {
      if (bot.state === 'docked') bot.state = 'idle';
      bot.pad = pad;
      this.goDepot(bot);
      return this.info(`${why}: ${bot.name} flies home to a pad at a base.`, 'drones');
    }
    for (const [res, n] of Object.entries(bot.cargo) as [Resource, number][]) this.resources[res] += n;
    bot.dead = true;
    this.releaseClaim(bot);
    this.physics.removeRigidBody(bot.body);
    this.bubbles = this.bubbles.filter((b) => b.bot !== bot);
    for (const [res, n] of Object.entries(COST.bot) as [Resource, number][]) this.resources[res] += n;
    this.info(`${why}, and ${bot.name} had no free pad to fly home to: packed away for parts (+${COST.bot.plates} plates).`, 'drones');
  }

  /**
   * A bay drone's cargo into its vehicle's bin, as much as fits, as the rock it came from (ore as
   * ore, scrap as junk), so the bin unloads to the same stockpiles. Returns what's left over.
   */
  private cargoToBin(bot: Bot, v: Vehicle) {
    let room = this.bucketCap(v) - bucketTotal(v);
    for (const [res, n] of Object.entries(bot.cargo) as [Resource, number][]) {
      const mat = CARGO_MATERIAL[res];
      if (!mat || !n) continue;
      const take = Math.max(0, Math.min(n, room));
      room -= take;
      if (take > 0) v.bucket[mat] = (v.bucket[mat] ?? 0) + take;
      if (n - take <= 1e-6) delete bot.cargo[res]; else bot.cargo[res] = n - take;
    }
    return cargoTotal(bot);
  }

  /** The vehicle under a world position, if any. */
  vehicleAt(x: number, y: number) {
    return this.vehicles.find((v) => dist(v.body.translation(), { x, y }) < 0.55);
  }

  /**
   * The long chassis's rear axles on their springs (VEHICLE.suspension), the front one locked:
   * which is which follows `side` through a turn, the way the bigger rear tyres do (wheelRadii).
   * Each spring is as stiff as the weight on its axle needs for the same natural frequency, so it
   * sags the same (g/ω²) whatever's in the bin, and its rest point is set that far down, so the
   * hull rides at the height a rigid axle would hold it.
   */
  private updateSuspension(v: Vehicle) {
    if (!v.mounts.some(Boolean)) return;
    const cfg = VEHICLE.suspension, w = 2 * Math.PI * cfg.freq, n = v.axles.length;
    // The weight on each axle: the hull's (with its share of the load) spread over the axles so
    // that they hold it level about its centre of mass, varying linearly along it. Three axles
    // on one rigid hull could share it many ways; this is the even one, and it follows the
    // middle axle as it crosses over in a turn. Re-tuned in steps as the bin fills, like the mass.
    const M = v.body.mass(), xc = v.body.localCom().x;
    const sx = v.axles.reduce((a, x) => a + x, 0), sxx = v.axles.reduce((a, x) => a + x * x, 0), det = n * sxx - sx * sx;
    const b = det > 1e-9 ? M * (n * xc - sx) / det : 0, a0 = (M - b * sx) / n;
    v.mounts.forEach((j, k) => {
      if (!j) return;
      const m = Math.max(0.1 * M / n, a0 + b * v.axles[k]);
      if (Math.abs(m - v.springMass[k]) < 1e-4) return;
      v.springMass[k] = m;
      j.configureMotorPosition(-9.81 / (w * w), m * w * w, 2 * cfg.damping * m * w);
    });
  }

  /** Every rigid body a vehicle is made of: hull, axle carriers and wheels. Move them together. */
  vehicleBodies(v: Vehicle): RAPIER.RigidBody[] {
    return [v.body, ...v.carriers.filter((c): c is RAPIER.RigidBody => !!c), ...v.wheels];
  }

  private removeVehicle(v: Vehicle) {
    v.removed = true;
    if (v.hose.port) { this.ports.close(v.hose.port); v.hose.port = null; }
    const crew = this.bayDrone(v);
    for (const b of this.vehicleBodies(v)) this.physics.removeRigidBody(b);
    this.vehicles = this.vehicles.filter((o) => o !== v);
    if (this.driving === v) this.driving = null;
    if (crew) this.rehome(crew, `${v.name} is gone`);
    this.entityVersion++;
  }

  /** Scrap a vehicle: its full cost comes back, and whatever was in its bucket spills out. */
  scrapVehicle(v: Vehicle) {
    const p = v.body.translation();
    this.removeVehicle(v);
    for (const [res, n] of Object.entries(v.stats.cost) as [Resource, number][]) this.resources[res] += n;
    const spilled = this.spill(p.x, p.y, v.bucket, 0);
    if (v.water > 0.01) this.releaseWater(p.x, p.y + 0.1, v.water);
    this.gpu?.burst(p.x, p.y, 60, ParticleKind.Spark, 3, 0.3);
    this.info(`${v.name} scrapped (+${costText(v.stats.cost)})${spilled ? `; ${spilled} cells of rock spilled from the bucket` : ''}${v.water > 0.01 ? `; ${Math.round(v.water * BOILER.litres)} litres of water poured out` : ''}.`);
  }

  /** Tip the bucket out behind the vehicle being driven (once the Tipping bin is researched). */
  dumpBucket() {
    const v = this.driving;
    if (!v) return;
    if (!this.researched.has('tipper')) return this.warn(`${v.name}'s bin only empties at its depot. Research the Tipping bin to tip it out anywhere.`, 'hints');
    // Behind it: past the short chassis's bucket, or the long one's tail.
    const p = v.body.translation(), back = Math.max(0.7, v.geom.hw + 0.15);
    const n = this.spill(p.x - v.facing * back, p.y, v.bucket, -v.facing);
    if (!n) return this.warn('The bucket is empty.', 'hints');
    v.bucket = {};
    v.fullWarned = false;
    v.pickup = false;
    this.gpu?.burst(p.x - v.facing * back, p.y, 30, Mat.Dirt, 1.2, 0.2);
  }

  /**
   * Ask for (or call off) a pickup: drones come to the vehicle being driven and carry its bucket
   * home a load at a time. They only go to a vehicle within a base's range.
   */
  requestPickup() {
    const v = this.driving;
    if (!v) return;
    if (v.pickup) { v.pickup = false; return this.info(`Pickup for ${v.name} called off.`); }
    if (bucketTotal(v) < 0.5) return this.warn('The bucket is empty.', 'hints');
    const p = v.body.translation();
    if (!this.inDigRange(p.x, p.y)) return this.warn(`${v.name} is out of drone range: pickups only reach ${metres(DIG_RADIUS).toFixed(0)}m from a base.`, 'hints');
    v.pickup = true;
    this.info(`${v.name} requested a pickup. Drones will come and empty its bucket.`);
  }

  /** Where drones hover to load from a vehicle: over its bucket. */
  bucketPos(v: Vehicle) {
    return this.chassisPoint(v, -v.facing * v.geom.bucketX, v.geom.bucketY + 0.36);
  }

  /** A point in a vehicle's hull frame (x forward-right, y up), in world space. */
  private chassisPoint(v: Vehicle, lx: number, ly: number) {
    const p = v.body.translation(), a = v.body.rotation();
    return { x: p.x + lx * Math.cos(a) - ly * Math.sin(a), y: p.y + lx * Math.sin(a) + ly * Math.cos(a) };
  }

  /**
   * Which way a vehicle's axles are set out, from 1 (drill to the right) to -1: part-way through a
   * turn, the long chassis's middle axle is crossing over, eased in and out over the middle of it.
   */
  axleSide(v: Vehicle) {
    if (!v.turn) return v.facing;
    const p = Math.min(1, Math.max(0, (v.turn.t / turnTime(v) - 0.15) / 0.7)), e = p * p * (3 - 2 * p);
    return -v.turn.to + 2 * v.turn.to * e;
  }

  /** Swing the driven vehicle's drill back to level (C). */
  levelDrill() {
    const v = this.driving;
    if (v && v.design.drill !== 'none') v.levelling = true;
  }

  /** Turn the vehicle being driven around (Q), so the drill points the other way. */
  turnVehicle() {
    if (this.driving) this.startTurn(this.driving);
  }

  private startTurn(v: Vehicle) {
    if (!v.turn) v.turn = { t: 0, to: v.facing === 1 ? -1 : 1 };
  }

  /**
   * The turn demo's autopilot (see Vehicle.demo): drive at a walking pace to the end it's facing,
   * wait, then head back, which turns it round first.
   */
  private demoInput(v: Vehicle, dt: number) {
    const d = v.demo!, idle = { throttle: 0, tilt: 0, drill: false };
    if (v.turn) return idle;
    if (d.wait > 0) {
      d.wait -= dt;
      if (d.wait <= 0) this.startTurn(v);
      return idle;
    }
    const x = v.body.translation().x, end = v.facing === 1 ? d.x1 : d.x0;
    if ((x - end) * v.facing >= 0) { d.wait = 0.8; return idle; }
    return { throttle: v.facing * 0.4, tilt: 0, drill: false };
  }

  /**
   * Pour loose rock onto the ground around x: cell by cell into the lowest nearby column, so it
   * piles up. `side` limits it to one side of x (-1 left, 1 right) or 0 for both. Ore stays ore,
   * other rock lands as rubble. Returns the cells placed (fractions of a cell are lost).
   */
  private spill(x: number, y: number, contents: Record<number, number>, side: number) {
    const t = this.terrain;
    const cells: number[] = [];
    for (const [m, n] of Object.entries(contents)) for (let c = 0; c < Math.round(n); c++) cells.push(Number(m));
    const ci = toCell(x), cj = toCell(y);
    const floorOf = (i: number) => {
      let j = cj;
      for (let n = 0; n < 8 && j < H - 1 && !t.isClear(i, j); n++) j++;
      if (!t.isClear(i, j)) return -1;
      while (j > 0 && t.isClear(i, j - 1)) j--;
      return j;
    };
    let i0 = W, j0 = H, i1 = 0, j1 = 0, placed = 0;
    for (const m of cells) {
      let best = -1, bestJ = 0, bestScore = Infinity;
      for (let d = 0; d <= 5; d++) {
        for (const i of d === 0 ? [ci] : side ? [ci + side * d] : [ci - d, ci + d]) {
          const j = floorOf(i);
          // Not a column a strut stands in (rock can't settle into its cells): try the next.
          if (j < 0 || t.strut[cellIndex(i, j)] || t.girder[cellIndex(i, j)]) continue;
          // Low spots first, but not far from where it's poured.
          const score = j + d * 0.7;
          if (score < bestScore) { bestScore = score; best = i; bestJ = j; }
        }
      }
      if (best < 0 || !t.stamp(best, bestJ, KEEPS_MATERIAL.has(m) ? m : Mat.Rubble)) break;
      i0 = Math.min(i0, best); j0 = Math.min(j0, bestJ); i1 = Math.max(i1, best); j1 = Math.max(j1, bestJ);
      placed++;
    }
    if (placed) t.markDirty(i0, j0, i1, j1);
    return placed;
  }

  /** The drill arm's angle on the hull: the aim, less the hull's tilt, as far as the arm swings. */
  armAngle(v: Vehicle) {
    const a = Math.atan2(Math.sin(v.body.rotation()), Math.cos(v.body.rotation()));
    return Math.max(-ARM_SWING, Math.min(ARM_SWING, v.drillAngle - v.facing * a));
  }

  /** Where the drill bit is, in world space. */
  drillTip(v: Vehicle) {
    const arm = this.armAngle(v);
    const g = v.geom;
    return this.chassisPoint(v, v.facing * (g.pivotX + Math.cos(arm) * g.drillLen), g.pivotY + Math.sin(arm) * g.drillLen);
  }

  /**
   * The bore's floor line (see Vehicle.bore) and how far along it the front wheel is. The line is
   * laid from the ground under the front wheel when drilling starts, and again when the aim or
   * direction changes or the vehicle has left it; otherwise it stays where it is, so the floor the
   * wheels drive onto is the floor the drill cut, at the slope it was aimed.
   */
  private boreLine(v: Vehicle, lay = true) {
    const wheel = v.wheels[v.facing === 1 ? v.wheels.length - 1 : 0].translation();
    // The light drill lays its floor right at the wheels' ground: any higher, and every time the
    // line is laid afresh (the aim nudged, a reverse) a level bore steps up a little.
    const ground = { x: wheel.x + v.facing * v.geom.wheelR * 0.7, y: wheel.y - v.geom.wheelR + v.stats.boreFloor };
    const dx = v.facing * Math.cos(v.drillAngle), dy = Math.sin(v.drillAngle);
    let b = v.bore;
    const along = (q: Vec) => (q.x - b!.x) * dx + (q.y - b!.y) * dy;
    const off = () => Math.abs((ground.x - b!.x) * dy - (ground.y - b!.y) * dx);
    if (!b || !b.cut || b.aim !== v.drillAngle || b.facing !== v.facing || off() > 0.2 || along(ground) < -0.5) {
      // Start it at the rock face if there's one just ahead: laid from under the wheel, a ramp
      // meets a face the vehicle stopped short of partway up, leaving a step at its foot taller
      // than the wheel can climb. (Close enough that `off` stays under its limit.)
      let x = ground.x;
      for (let d = 0; d <= 0.4; d += CELL / 4) {
        const k = cellIndex(toCell(ground.x + v.facing * d), toCell(ground.y + 0.06));
        if (this.terrain.density[k] > ISO) { x = ground.x + v.facing * d; break; }
      }
      // Re-aimed, it carries on from the floor it cut, where the wheel is still on it: laid again
      // from the wheel each frame of the swing, the floor steps by however much the wheel bounced
      // (and the heavy drill's by its `boreFloor` too), so levelling the aim or nudging it leaves
      // a ledge. Not when the wheel has left the line: jammed at the foot of a face, a heavy
      // vehicle held to a line it has sunk under can't climb back onto it.
      const p = v.bore?.cut && v.bore.facing === v.facing && v.bore.aim !== v.drillAngle ? v.bore : null;
      const onPrev = (px: number) => p!.y + (px - p!.x) * v.facing * Math.tan(p!.aim);
      const y = p && Math.abs(ground.y - onPrev(ground.x)) < CELL * 0.6 ? onPrev(x) : ground.y;
      b = { x, y, aim: v.drillAngle, facing: v.facing, cut: false };
      if (lay) v.bore = b;
    }
    return { b, dx, dy, s0: along(ground), at: (x: number) => b.y + ((x - b.x) / dx) * dy };
  }

  /**
   * What the drill cuts (see BORE), as circles: `stack`, piled above the floor line ahead of the
   * front wheel, and `bit`, round the drill bit itself, plus the floor line from `from` to `to`
   * along it. With `lay` false a line that would be laid afresh isn't kept (the hitbox display).
   */
  boreShape(v: Vehicle, lay = true) {
    const line = this.boreLine(v, lay), { b, dx, dy, s0 } = line;
    const height = v.stats.bore + BORE.up * Math.max(0, v.drillAngle / DRILL_AIM);
    // From just behind the front wheel, but never back past where the line starts: behind that
    // (when it starts at a face ahead) it runs on into the floor the vehicle is standing on.
    const from = Math.max(0, s0 - 0.1), to = s0 + BORE.reach;
    const stack: { x: number; y: number; r: number }[] = [], bit: { x: number; y: number; r: number }[] = [];
    for (let s = from; s <= to + 1e-6; s += BORE.r * 0.8) {
      // The lowest circles sit at cell-centre height over the floor line, so the row of cells just
      // above it is cut cleanly.
      for (let h = CELL / 2; h <= height - BORE.r + 1e-6; h += BORE.r * 1.25) stack.push({ x: b.x + dx * s, y: b.y + dy * s + h, r: BORE.r });
    }
    // The bit's own volume, floor line or not: aimed up from a hull that's pitched or still level,
    // the bit can dip below the ramp it is starting. The clearance tapers with the cone: kept as
    // fat as its base all the way along, it gouges the ramp just ahead of the front wheel into a
    // lip the wheel can't climb.
    const g = v.geom, arm = this.armAngle(v), base = 0.08, len = g.drillLen - base;
    for (let s = base; s <= g.drillLen + 1e-6; s += 0.06) {
      const q = this.chassisPoint(v, v.facing * (g.pivotX + Math.cos(arm) * s), g.pivotY + Math.sin(arm) * s);
      bit.push({ x: q.x, y: q.y, r: BORE.bit * (1 - (s - base) / len) + BORE.margin });
    }
    return { ...line, from, to, stack, bit };
  }

  /**
   * Cut the bore (see boreShape) into `got`: the stacked circles, which leave the cells under the
   * floor line alone, the bit's, then the cells the line passes through shaved to just the density
   * that puts the rock's surface on the line. Cut cell by cell alone, a ramp is a staircase whose
   * corners are steeper than the wheels can climb.
   */
  private cutBore(v: Vehicle, amount: number, got: Yield, room: () => boolean) {
    const t = this.terrain, { b, dx, at, from, to, stack, bit } = this.boreShape(v);
    // Only cells wholly above the floor line: ones it passes through are shaved below instead. Cut
    // whole, a cell whose centre is just over the line leaves a step the wheels can catch on.
    const above = (k: number) => cellCenter((k / W) | 0) > at(cellCenter(k % W)) + CELL / 2 && room();
    for (const c of stack) t.carve(c.x, c.y, c.r, amount, got, above);
    for (const c of bit) t.carve(c.x, c.y, c.r, amount, got, room);
    const xa = b.x + dx * from, xb = b.x + dx * to;
    const i0 = toCell(Math.min(xa, xb)), i1 = toCell(Math.max(xa, xb));
    let j0 = H, j1 = 0;
    for (let i = i0; i <= i1; i++) {
      const line = at(cellCenter(i));
      for (let j = toCell(line - CELL); j <= toCell(line + CELL); j++) {
        if (!room()) break;
        if (t.lowerTo(i, j, Math.max(0, Math.min(1, 0.5 + (line - cellCenter(j)) / CELL)), amount, got) > 0) { j0 = Math.min(j0, j); j1 = Math.max(j1, j); }
      }
    }
    if (j0 <= j1) t.markDirty(i0, j0, i1, j1);
    if (Object.values(got).some((n) => n > 0)) b.cut = true;
  }

  /**
   * The strut-laying arm (Vehicles research): any ceiling round the drill now past AUTO_STRUT of
   * its safe span gets a strut, in the column nearest its middle that isn't ahead of the hull's
   * middle, where the bore is about to cut (and would take the strut's ceiling plate with it).
   */
  private braceBore(v: Vehicle) {
    const t = this.terrain, tip = this.drillTip(v), p = v.body.translation();
    const region = { i0: toCell(tip.x - 3), i1: toCell(tip.x + 3), j0: toCell(tip.y - 1.5), j1: toCell(tip.y + 2.5) };
    const back = p.x, front = tip.x + v.facing * (BORE.reach + BORE.r);
    const lo = Math.min(back, front), hi = Math.max(back, front);
    // Only ceilings over the drill (ones it is digging), and only columns near it: a long ceiling
    // reaching into the area from elsewhere isn't this vehicle's to brace.
    const near = (i: number) => Math.abs(cellCenter(i) - tip.x) <= 3;
    for (const c of ceilings(t, region)) {
      if (!c.whole || c.span / c.maxSpan <= AUTO_STRUT || !c.cols.some((i) => Math.abs(cellCenter(i) - tip.x) <= 1)) continue;
      const mid = (c.cols[0] + c.cols[c.cols.length - 1]) / 2;
      const cols = c.cols.filter((i) => near(i) && (cellCenter(i) < lo || cellCenter(i) > hi)).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
      for (const i of cols) {
        const x = cellCenter(i), y = cellCenter(c.rowOf.get(i)! - 1);
        const site = this.strutSite(x, y);
        if (site.error) {
          if (this.canAfford(this.strutCost)) continue;
          if (this.time >= this.braceWarnAt) { this.braceWarnAt = this.time + 30; this.warn(`${v.name}'s strut arm is out of scrap: a ceiling it dug is near its limit.`, 'strut'); }
          return;
        }
        this.placeStrut(x, y);
        this.gpu?.burst(x, (site.j0 + site.j1 + 1) * CELL / 2, 24, ParticleKind.Spark, 2, 0.2);
        break;
      }
    }
  }
  private braceWarnAt = 0;

  /**
   * Drive, drill and unload. The driven vehicle's wheels follow the throttle (the others brake);
   * the drill cuts any rock but bedrock into the bucket until it's full; near its depot the
   * bucket empties into the stockpiles. A vehicle on its back rights itself after a moment.
   */
  private updateVehicles(dt: number) {
    for (const v of [...this.vehicles]) {
      if (v === this.driving && v.auto.running) v.auto.driven = true;
      // Pulled over and then taken over by the player, or done giving way: back out into the lane.
      if (v === this.driving) v.yielding = null;
      if (!v.yielding && v.lane > 0) v.lane = Math.max(0, v.lane - dt * VEHICLE.pass.speed);
      const input = v === this.driving ? this.drive : v.demo ? this.demoInput(v, dt) : v.yielding ? this.yieldInput(v, dt)
        : v.auto.running ? this.autoInput(v, dt) : { throttle: 0, tilt: 0, drill: false };
      // Driving the other way reverses; only a turn (Q) points the drill the other way, and it holds
      // still while it turns.
      if (v.turn) {
        v.turn.t += dt;
        if (v.turn.t >= turnTime(v) / 2 && v.facing !== v.turn.to) v.facing = v.turn.to;
        if (v.turn.t >= turnTime(v)) v.turn = null;
      }
      const throttle = v.turn ? 0 : input.throttle;
      // The parking brake eases on once the throttle is off: slowly with a driver aboard (player or
      // program), so it rolls to a stop, quickly with nobody at the wheel; fully on in a turn.
      const piloted = v === this.driving || v.auto.running || !!v.yielding || !!v.demo;
      if (throttle) v.brake = 0;
      else if (v.turn) v.brake = 1;
      else v.brake = Math.min(1, v.brake + dt / (piloted ? VEHICLE.parking.piloted : VEHICLE.parking.exited));
      const brake = VEHICLE.parking.coast + (VEHICLE.brake - VEHICLE.parking.coast) * v.brake ** 3;
      // Traction cut: pitched up past anything a cut ramp needs and still driving uphill (into a
      // face it isn't cutting, say, once the bucket's full), the wheels let go rather than climb
      // the wall, until it has settled back to a ramp's pitch.
      const pitch = Math.atan2(Math.sin(v.body.rotation()), Math.cos(v.body.rotation()));
      const uphill = throttle * pitch > 0;
      if (uphill && Math.abs(pitch) > VEHICLE.grip) v.slipping = true;
      else if (!uphill || Math.abs(pitch) < DRILL_AIM) v.slipping = false;
      const rearing = v.slipping;
      // Wheels spin clockwise (negative) to roll right.
      // The motor pushes in proportion to how far the wheel is off its target speed, so a crawl
      // stiffens it to keep the same pull from a standstill: enough to climb a ramp slowly. Under
      // power it pushes no harder than the engine's torque, so a heavy load can stall it on a steep
      // climb; the brakes have no such limit. The axles are locked together, so the torque goes to
      // the wheels doing the work: those held back from their target speed by the load share it,
      // and a wheel spinning free on a bump (a long hull rocks between its axles) takes none of it
      // from them. With none held back, it's shared by all. A free wheel keeps a twentieth of the
      // torque to hold its speed, taken out of the working wheels' share: it's still on the ground,
      // slipping, so whatever it gets pushes too, and the engine mustn't pull more than its torque
      // in total. (When it did, one wheel working pulled 10% harder than three, and a climb near
      // the limit went one way or the other on how the hull happened to rock.) `speed` is for a wheel of the standard
      // radius: a bigger one turns slower to keep pace, and gets more torque for the same push at
      // the ground, so the climb figures (vehicleStats) hold whatever its tyres.
      const want = Math.abs(throttle) * VEHICLE.wheelSpeed, speed = Math.sign(throttle) * Math.min(want, v.crawl);
      const spin = v.body.angvel(), size = v.wheelRs.map((r) => r / v.geom.wheelR);
      const working = v.wheels.map((w, n) => Math.abs(-speed / size[n] - (w.angvel() - spin)) > Math.max(0.3, 0.15 * Math.abs(speed / size[n])));
      const pulling = working.filter(Boolean).length || v.wheels.length, idle = 0.05 * v.stats.torque;
      const share = (v.stats.torque - idle * (v.wheels.length - pulling)) / pulling;
      v.motors.forEach((m, n) => {
        const force = !throttle ? 1e6 : (working[n] || pulling === v.wheels.length ? share : idle) * size[n];
        if (force !== v.motorCap[n]) { v.motorCap[n] = force; m.setMotorMaxForce(force); }
        // With no throttle the brakes are on hard: a velocity motor only damps, so a soft one lets a
        // parked vehicle creep downhill under its own weight.
        if (rearing) m.configureMotorVelocity(0, 0);
        else m.configureMotorVelocity(-speed / size[n], throttle ? (30 * want) / Math.abs(speed) : brake);
      });
      // The long chassis's middle axle slides across as it turns round, its wheel rolling along
      // the ground at the pace its joint moves rather than being dragged; and bigger rear tyres
      // (a heavy-duty frame's) swap ends with it, each axle raised or lowered so its foot stays put.
      const side = this.axleSide(v), axles = axleOffsets(v.geom, side), radii = wheelRadii(v.geom, side);
      axles.forEach((x, n) => {
        const r = radii[n];
        if (Math.abs(x - v.axles[n]) < 1e-5 && Math.abs(r - v.wheelRs[n]) < 1e-5) return;
        if (r !== v.wheelRs[n]) v.wheels[n].collider(0).setRadius(r);
        (v.mounts[n] ?? v.motors[n]).setAnchor1({ x, y: axleY(v.geom, r) });
        v.motors[n].configureMotorVelocity(-(x - v.axles[n]) / dt / r, 40);
        v.axles[n] = x;
        v.wheelRs[n] = r;
        v.wheels[n].wakeUp();
      });
      this.updateSuspension(v);
      if (throttle) for (const w of v.wheels) w.wakeUp();
      // Parked (no throttle) and all but still: held where it came to rest. Even hard brakes let
      // a vehicle creep down a slope through the joints' give, so each frame's slip is undone;
      // anything faster (falling, shoved, a slip of more than a few centimetres) lets it go.
      const lv = v.body.linvel(), at = v.body.translation();
      if (!throttle && v.brake >= 1 && !v.turn && !v.winch.anchor && this.time - v.riding > 0.5 && Math.hypot(lv.x, lv.y) < 0.05) {
        if (!v.parked) v.parked = { x: at.x, y: at.y };
        const dx = v.parked.x - at.x, dy = v.parked.y - at.y;
        if (Math.hypot(dx, dy) > 0.05) v.parked = { x: at.x, y: at.y };
        else if (dx || dy) for (const b of this.vehicleBodies(v)) { const q = b.translation(); b.setTranslation({ x: q.x + dx, y: q.y + dy }, false); }
      } else v.parked = null;
      // With the winch hooked on, W/S wind its cable instead of aiming the drill.
      if (!v.winch.anchor) {
        // Levelling swings it at the aiming speed and stops exactly on level: aimed by eye it's
        // always a little off, and the floor it cuts then climbs or sinks along the tunnel.
        if (input.tilt) v.levelling = false;
        const turn = v.levelling ? -Math.sign(v.drillAngle) * Math.min(Math.abs(v.drillAngle), dt * 1.2) : input.tilt * dt * 1.2;
        v.drillAngle = Math.max(-DRILL_AIM, Math.min(DRILL_AIM, v.drillAngle + turn));
        if (v.drillAngle === 0) v.levelling = false;
      }
      const p = v.body.translation();
      if (p.y < -2) { this.removeVehicle(v); continue; }

      const load = bucketTotal(v), cap = this.bucketCap(v);
      // What's in the bin weighs on it, shared like the rest of its mass, re-massed every 4 cells.
      const extra = (Math.round(load / 4) * 4 * VEHICLE.loadPerCell + Math.round(v.water / 2) * 2 * VEHICLE.waterPerCell) * VEHICLE.massScale;
      if (extra !== v.loadMass) {
        v.loadMass = extra;
        v.body.setAdditionalMass(extra * (1 - VEHICLE.wheelShare * v.wheels.length), true);
        for (const w of v.wheels) w.setAdditionalMass(extra * VEHICLE.wheelShare, true);
      }
      v.age += dt;
      if (v.design.cargo === 'tank') this.updateHose(v, dt);
      if (v.winch.anchor) this.updateWinch(v, input, dt);
      if (v === this.driving) this.checkStuck(v, input);
      else if (v.auto.running && !v.yielding && this.stuckNow(v, input)) { v.stuck.samples = []; v.auto.stuck = true; }
      v.drilling = input.drill && !v.turn && load < cap && v.design.drill !== 'none';
      if (input.drill && load >= cap && v.design.drill !== 'none') {
        // The drill is a toggle: a full bucket switches it off.
        if (v === this.driving) this.drive.drill = false;
        if (!v.fullWarned) {
          v.fullWarned = true;
          this.warn(`${v.name}'s bucket is full. Drive it back to its depot to unload${this.researched.has('tipper') ? ', or tip it out (E)' : ''}.`, 'hints');
        }
      }
      v.crawl = Infinity;
      if (v.drilling) {
        const tip = this.drillTip(v), t = this.terrain;
        const k = cellIndex(Math.max(0, Math.min(W - 1, toCell(tip.x))), Math.max(0, Math.min(H - 1, toCell(tip.y))));
        // A heavy drill is slowed less by hard rock: cutting takes hardness^hardExp as long.
        const hard = Math.max(0.4, t.density[k] > ISO ? t.hardness(k) : 1) ** v.stats.hardExp;
        const rate = VEHICLE.drillRate * this.drillBoost * v.stats.drillRate;
        if (Number.isFinite(hard)) {
          const got: Yield = {};
          const room = () => this.directDeposit || bucketTotal(v) + Object.values(got).reduce((s, n) => s + n, 0) < cap;
          this.cutBore(v, (dt * rate) / hard, got, room);
          let cut = 0;
          let hardest = 0;
          for (const [m, n] of Object.entries(got)) {
            if (this.directDeposit) this.stockRock(Number(m), n); else v.bucket[Number(m)] = (v.bucket[Number(m)] ?? 0) + n;
            cut += n;
            if (n > 1e-4) hardest = Math.max(hardest, MATERIALS[Number(m)].hardness);
          }
          // Cutting a face, advance about three cells per cell's worth of cutting in the hardest
          // rock: the bore reaches well ahead of the wheel, so that keeps it on the cut floor.
          if (cut > 1e-3) v.crawl = (3 * CELL * rate) / Math.max(0.4, hardest) ** v.stats.hardExp / v.geom.wheelR;
          if (cut > 0 && Math.random() < dt * 20) {
            this.gpu?.burst(tip.x, tip.y, 5, t.material[k] || Mat.Dirt, 2, 0.12);
            if (hard > 1.4) this.gpu?.burst(tip.x, tip.y, 3, ParticleKind.Spark, 3, 0.06);
          }
          if (cut > 0) this.shake = Math.max(this.shake, 0.08);
        }
      }

      if (v.drilling && this.researched.has('autostrut') && this.time >= v.braceAt) {
        v.braceAt = this.time + 0.5;
        this.braceBore(v);
      }

      // Unload at the depot.
      const depot = this.depots.find((d) => d.id === v.depotId);
      v.unloading = !!depot && load > 0 && dist(p, { x: depot.x, y: depot.y + DEPOT.deck + 0.3 }) < 1.4;
      // A tank empties into the main boiler, at the main base's depot.
      if (depot && v.water > 0 && !v.hose.down && depot.baseId === 'main' && dist(p, { x: depot.x, y: depot.y + DEPOT.deck + 0.3 }) < 1.4) {
        const took = this.fillBoilerWith(Math.min(v.water, VEHICLE.unloadWater * dt));
        v.water -= took;
        this.waterHauled += took;
        if (v.water < 1e-3) { v.water = 0; this.info(`${v.name} emptied its tank into the boiler.`); }
        else if (took === 0 && !v.fullWarned) { v.fullWarned = true; this.info(`The boiler is full; ${v.name} still has ${Math.round(v.water * BOILER.litres)} litres aboard.`); }
      }
      if (v.unloading) {
        let room = dt * 12;
        for (const [m, n] of Object.entries(v.bucket)) {
          const take = Math.min(n, room);
          room -= take;
          this.stockRock(Number(m), take);
          if (n - take <= 1e-6) delete v.bucket[Number(m)]; else v.bucket[Number(m)] = n - take;
          if (room <= 0) break;
        }
        if (!bucketTotal(v)) { v.bucket = {}; v.fullWarned = false; v.pickup = false; this.info(`${v.name} unloaded at the depot.`); }
      }

      // A gyro keeps it from rearing over when it climbs or pushes against a wall; if it does end
      // up on its back or side anyway, it hops and flips itself upright after a moment.
      const a = Math.atan2(Math.sin(v.body.rotation()), Math.cos(v.body.rotation()));
      if (Math.abs(a) > DRILL_AIM + 0.1 && Math.abs(a) < 1.8) v.body.setAngvel(v.body.angvel() * (1 - Math.min(1, dt * 6)) - Math.sign(a) * (Math.abs(a) - DRILL_AIM - 0.1) * 160 * dt, true);
      v.upset = Math.abs(a) > 1.4 ? v.upset + dt : 0;
      if (v.upset > 1) {
        v.upset = 0;
        v.body.applyImpulse({ x: 0, y: (v.body.mass() + v.wheels.reduce((m, w) => m + w.mass(), 0)) * 3 }, true);
        v.body.setAngvel(-Math.sign(a) * 7, true);
      }
    }
  }

  /**
   * The Furnace upgrade: the smelter unfolds left of the stockpile racks (see WINGS), hung off the
   * wall like the base, so it needs no floor of its own. One per base; if it's lost, it can be
   * deployed again.
   */
  deployFurnace() {
    if (this.intro.phase !== 'done') return;
    if (this.smelters.length) return this.warn('The furnace is already out.', 'hints');
    if (!this.pay(COST.smelter)) return this.warn('Deploying the furnace takes 8 scrap.', 'hints');
    const d = this.layout.depot, x = d.x + WINGS.furnace;
    this.smelters.push({ id: nextId++, x, y: d.y, hp: 100, smeltTimer: 0, hotUntil: 0, crafting: false, recipe: 0, since: this.time });
    this.occupy(x - 0.45, d.y, x + 0.45, d.y + 0.95, 1);
    this.gpu?.burst(x + 0.4, d.y + 0.6, 12, ParticleKind.Steam, 0.8, 0.25);
    this.entityVersion++;
    this.info('Furnace deployed. Ore in, plates out.', undefined, 'elated');
    this.emote(this.randomBot(), 'quarryMustGrow');
  }

  /**
   * The Depot upgrade: the vehicle depot unfolds from the base's right side (see WINGS), ramped
   * down to the ground at each end, its left ramp running in front of the base.
   */
  deployDepot() {
    if (this.intro.phase !== 'done') return;
    if (this.depots.some((o) => o.baseId === 'main')) return this.warn('The vehicle depot is already out.', 'hints');
    const d = this.layout.depot;
    const site = this.depotSite(d.x + WINGS.depot, d.y + 0.1, true);
    if (site.error) return this.warn(`The depot can't unfold there: ${site.error.charAt(0).toLowerCase()}${site.error.slice(1)}`, 'hints');
    this.placeDepot(site.x, site.y + 0.1, true);
    if (this.depots.some((o) => o.wing)) this.gpu?.burst(site.x - 0.6, site.y + 0.6, 12, ParticleKind.Steam, 0.8, 0.3);
  }

  /**
   * Whether the base's depot could unfold now, cost aside: the start cavern stops short of its
   * site, which the tutorial has the player level first (see worldgen).
   */
  get depotSiteClear() {
    if (this.depots.some((o) => o.wing)) return true;
    const d = this.layout.depot;
    return !this.depotSite(d.x + WINGS.depot, d.y + 0.1, true, true).error;
  }

  /** Dig out the depot's site at once, as levelling it would (the face demo, and tests). */
  digDepotSite() {
    const d = this.layout.depot, t = this.terrain, j0 = toCell(d.y), cells: number[] = [];
    for (let j = j0; j < j0 + 7; j++) for (let i = toCell(d.x + 1.9); i <= toCell(d.x + 5.8); i++) {
      const k = cellIndex(i, j);
      if (t.density[k] > 0 && t.material[k] !== Mat.Bedrock) cells.push(k);
    }
    t.clearCells(cells);
  }

  buildBot() {
    if (this.intro.phase !== 'done') return;
    if (this.bots.filter((b) => !b.dead).length >= this.droneCapacity) return this.warn('Every landing pad is taken: the base keeps one drone. Build an outpost, or a vehicle with a drone bay.', 'hints');
    if (!this.pay(COST.bot)) return this.warn('A new drone needs 3 plates.', 'hints');
    const bot = this.spawnBot(true);
    this.emote(bot, 'strikeTheEarth');
  }

  // ---------------------------------------------------------------- entities

  /** Assemble a drone on the first free landing pad. */
  private spawnBot(announce: boolean) {
    const used = new Set(this.bots.filter((b) => !b.dead).map((b) => b.pad));
    const pad = this.pads.find((p) => !used.has(p)) ?? 'main:0';
    const { x, y } = this.padPos(pad);
    // Rotors cancel gravity; only impulses (falling rock) knock drones around.
    const body = this.physics.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y).lockRotations().setLinearDamping(0.6).setCcdEnabled(true).setGravityScale(0),
    );
    this.physics.createCollider(
      RAPIER.ColliderDesc.ball(BOT_RADIUS).setFriction(0.3).setRestitution(0.1).setCollisionGroups(groups(G_BOT, G_TERRAIN | G_DEBRIS)),
      body,
    );
    const bot: Bot = {
      id: nextId++, name: BOT_NAMES[this.bots.length % BOT_NAMES.length] + (this.bots.length >= BOT_NAMES.length ? ' II' : ''),
      pad, battery: 100, lowBattery: false, body, hp: 100, heat: 0, cargo: {}, state: 'docked', target: -1, pickup: -1, path: [], replanAt: 0,
      stuck: 0, progressPos: { x, y }, progressAt: this.time, stateTimer: 0, emoteAt: {}, blacklist: new Map(),
      drillPoint: null, drillFx: 0, facing: 1, dead: false,
    };
    this.bots.push(bot);
    this.entityVersion++;
    if (announce) this.info(`${bot.name} has been deployed.`, 'drones');
    return bot;
  }

  private destroyBot(bot: Bot, cause: string) {
    if (bot.dead) return;
    bot.dead = true;
    const p = bot.body.translation();
    this.physics.removeRigidBody(bot.body);
    this.releaseClaim(bot);
    this.gpu?.burst(p.x, p.y, 120, ParticleKind.Spark, 4, 0.2);
    this.resources.scrap += 1;
    this.warn(`${bot.name} ${cause}. Reclassified as scrap (+1).`, 'drones');
    this.bubbles = this.bubbles.filter((b) => b.bot !== bot);
    this.entityVersion++;
    this.onLoss();
  }

  private onLoss() {
    const recentOre = this.oreDeliveries.filter((t) => this.time - t < 30).length;
    if (recentOre > 0) this.emote(this.randomBot(), 'losingIsOptimal');
  }

  // ---------------------------------------------------------------- main update

  update(dt: number) {
    dt = Math.min(dt, 1 / 30);
    this.time += dt;
    this.frames++;
    this.shake = Math.max(0, this.shake - dt * 2);

    if (this.intro.phase !== 'done' && !this.introHeld) this.updateIntro(dt);
    this.updateBots(dt);
    this.updateRamps(dt);
    this.updateTraffic();
    this.updateVehicles(dt);
    this.physics.timestep = dt;
    this.physics.step();
    this.updateDebris(dt);
    this.updatePower(dt);
    this.updatePumps(dt);
    this.updateDepots(dt);
    this.updateDepotSides();
    this.updateRecovery(dt);
    this.updatePours(dt);
    this.updateSmelters(dt);
    this.updateVoice();
    this.updateFaceDemo();
    this.updateEvents();
    this.updatePendingCollapses(dt);
    this.updateReachability();
    if (this.time >= this.chunkAt) {
      this.chunkAt = this.time + 0.25;
      this.chunks.update(this.wantedChunks(), this.time);
    }
    if (this.time >= this.revealAt) {
      this.revealAt = this.time + 0.2;
      for (const b of this.bots) if (!b.dead) { const p = b.body.translation(); this.reveal(p.x, p.y, 3.5); }
      const d = this.layout.depot;
      if (this.intro.phase === 'done') this.reveal(d.x, d.y + 1, 9);
      else this.reveal(d.x, d.y + this.intro.offset + 0.5, 3.5);
      for (const b of this.bases) if (b.kind === 'outpost') this.reveal(b.x, b.y + 1, 7);
      for (const v of this.vehicles) { const p = v.body.translation(); this.reveal(p.x, p.y, 3.5); }
    }
    this.updateStressMap();
    this.updateStruts();
    // Girder ends are re-fitted as the rock changes, and every half second for struts and
    // girders built or scrapped beside them.
    if (this.girdersVersion !== this.terrain.version || this.time >= this.girderEndsAt) {
      if (this.girdersVersion !== this.terrain.version) this.updateGirders();
      this.girdersVersion = this.terrain.version;
      this.girderEndsAt = this.time + 0.5;
      for (const g of this.girders) if (this.terrain.isLoadedCell(g.i0, g.j)) this.fitGirderEnds(g);
    }
    this.updateTutorial();
    if (this.strutConfirm) {
      this.strutConfirm.strutIds = this.strutConfirm.strutIds.filter((id) => this.struts.some((s) => s.id === id && s.atRisk));
      if (!this.strutConfirm.strutIds.length) this.strutConfirm = null;
    }

    if (this.terrain.structuralDirty && this.time >= this.structuralAt) {
      this.structuralAt = this.time + 0.15;
      const region = this.terrain.structuralDirty;
      this.terrain.structuralDirty = null;
      this.checkCollapses(region);
    }
    if (this.terrain.dirtyChunks.size) this.rebuildColliders();
    if (this.terrain.serviceRects.length) this.cutServices();
    this.lines.update();

    for (const b of this.bubbles) {
      b.ttl -= dt;
      if (b.bot && !b.bot.dead) { const p = b.bot.body.translation(); b.x = p.x; b.y = p.y; }
    }
    this.bubbles = this.bubbles.filter((b) => b.ttl > 0);

    if (this.gpu) {
      if (this.time >= this.emitterAt) { this.emitterAt = this.time + 0.25; this.gpu.setEmitters(this.emitters()); }
      this.gpu.update(dt);
      if (this.time >= this.readbackAt) {
        this.readbackAt = this.time + 0.5;
        if (this.readbackDue === null) void this.gpu.readback(); else this.readbackDue = true;
      }
      this.ports.update();
    }
  }

  /** GPU emitters: world features in loaded chunks (nearest the view first). World generation places none for now. */
  private emitters(): EmitterDef[] {
    const v = this.view;
    const list = this.layout.emitters
      .filter((e) => this.terrain.isLoadedCell(Math.floor(e.x), Math.floor(e.y)))
      .sort((a, b) => Math.hypot(a.x * CELL - v.x, a.y * CELL - v.y) - Math.hypot(b.x * CELL - v.x, b.y * CELL - v.y))
      .slice(0, MAX_EMITTERS - 1);
    return list;
  }

  // ---------------------------------------------------------------- terrain colliders

  private rebuildColliders() {
    for (const key of this.terrain.dirtyChunks) {
      for (const c of this.chunkColliders.get(key) ?? []) this.physics.removeCollider(c, false);
      if (!this.terrain.loaded[key]) { this.chunkColliders.delete(key); continue; }
      const ci = key % CW, cj = Math.floor(key / CW);
      const colliders = chunkPolylines(this.terrain, ci, cj).map((line) =>
        this.physics.createCollider(
          RAPIER.ColliderDesc.polyline(new Float32Array(line)).setFriction(0.6).setCollisionGroups(groups(G_TERRAIN, G_BOT | G_DEBRIS | G_VEHICLE)),
          this.terrainBody,
        ),
      );
      this.chunkColliders.set(key, colliders);
    }
    this.terrain.dirtyChunks.clear();
  }

  // ---------------------------------------------------------------- structural integrity

  private checkCollapses(region: { i0: number; j0: number; i1: number; j1: number }) {
    this.queueCollapses(findCollapses(this.terrain, region));
  }

  /**
   * New unsupported islands start cracking rather than falling at once, giving the player
   * COLLAPSE_DELAY seconds to brace them. Islands that grow out of an existing warning join it
   * and keep its deadline. Crumbs too small to matter fall straight away.
   */
  private queueCollapses(islands: number[][]) {
    const owner = new Map<number, PendingCollapse>();
    for (const p of this.pendingCollapses) for (const k of p.cells) owner.set(k, p);
    const taken = new Set<number>();
    for (const island of islands) {
      const fresh = island.filter((k) => !owner.has(k) && !taken.has(k));
      fresh.forEach((k) => taken.add(k));
      if (!fresh.length) continue;
      const joined = island.map((k) => owner.get(k)).find((p) => p !== undefined);
      if (joined) {
        joined.cells.push(...fresh);
        this.setCracking(fresh, joined.start);
        continue;
      }
      if (fresh.length < MIN_WARNED_COLLAPSE) { this.detach(fresh); continue; }
      const p: PendingCollapse = { id: nextId++, cells: fresh, start: this.time, due: this.time + COLLAPSE_DELAY, x: 0, y: 0 };
      this.centre(p);
      this.pendingCollapses.push(p);
      this.setCracking(fresh, p.start);
      // Cracking rock is never hidden: lift the fog around it.
      this.reveal(p.x, p.y, 2.5);
      creak(1);
      if (this.alerts.caveIn) alarm();
      this.warn(`Cave-in warning! ${fresh.length} cells of rock are cracking. Brace them with struts within ${COLLAPSE_DELAY}s.`, 'caveIn');
    }
  }

  /** Record (or with start = null, clear) the crack start time the terrain shader animates from. */
  private setCracking(cells: number[], start: number | null) {
    const marks = this.terrain.digMark;
    const stamp = start === null ? 0 : (Math.round(start * 10) + 1) << CRACK_SHIFT;
    for (const k of cells) marks[k] = (marks[k] & ((1 << CRACK_SHIFT) - 1)) | stamp;
    this.terrain.touchCells(cells);
  }

  private centre(p: PendingCollapse) {
    p.x = p.cells.reduce((s, k) => s + cellCenter(k % W), 0) / p.cells.length;
    p.y = p.cells.reduce((s, k) => s + cellCenter((k / W) | 0), 0) / p.cells.length;
  }

  /**
   * Cracking rock sheds dust and creaks. A few times a second the structure is re-evaluated:
   * cells that are now supported (a strut went in, or the drones dug them out) stop cracking,
   * and whatever is still unsupported at the deadline falls.
   */
  private updatePendingCollapses(dt: number) {
    const pending = this.pendingCollapses;
    if (!pending.length) return;
    const t = this.terrain;
    for (const p of pending) {
      const urgency = (this.time - p.start) / COLLAPSE_DELAY;
      if (Math.random() < dt * (3 + urgency * 12)) {
        const k = p.cells[Math.floor(Math.random() * p.cells.length)];
        this.gpu?.burst(cellCenter(k % W), cellCenter((k / W) | 0) - CELL * 0.5, 3 + urgency * 6, t.material[k], 0.4, 0.1);
      }
      if (Math.random() < dt * (0.3 + urgency)) creak(0.4 + urgency);
    }
    if (this.time < this.pendingCheckAt && !pending.some((p) => p.due <= this.time)) return;
    this.pendingCheckAt = this.time + 0.4;

    let i0 = W, j0 = H, i1 = 0, j1 = 0;
    for (const p of pending) for (const k of p.cells) {
      const i = k % W, j = (k / W) | 0;
      i0 = Math.min(i0, i); j0 = Math.min(j0, j); i1 = Math.max(i1, i); j1 = Math.max(j1, j);
    }
    const islands = findCollapses(t, { i0, j0, i1, j1 });
    const unsupported = new Set(islands.flat());
    for (const p of [...pending]) {
      const still = p.cells.filter((k) => t.density[k] > 0.5 && unsupported.has(k));
      const keep = new Set(still);
      const safe = p.cells.filter((k) => !keep.has(k));
      if (safe.length) this.setCracking(safe, null);
      p.cells = still;
      if (still.length < 4) {
        this.pendingCollapses = this.pendingCollapses.filter((o) => o !== p);
        this.setCracking(still, null);
        this.info('The cracking has stopped. The rock is holding.', 'caveIn');
      } else if (this.time >= p.due) {
        this.pendingCollapses = this.pendingCollapses.filter((o) => o !== p);
        this.collapse(still);
      } else {
        this.centre(p);
      }
    }
    this.queueCollapses(islands);
  }

  private collapse(cells: number[]) {
    const c = this.detach(cells);
    rumble(Math.min(3, cells.length / 40));
    this.shake = Math.min(1.2, 0.2 + cells.length / 150);
    this.warn(`Cave-in! ${cells.length} cells of unsupported rock came loose.`, 'caveIn');
    this.caveIns.push({ time: this.time, x: c.x, y: c.y, checked: false, botIds: this.bots.filter((b) => !b.dead && dist(b.body.translation(), c) < 6).map((b) => b.id) });
  }

  /** Remove cells from the grid and turn them into a falling rigidbody (or dust if tiny). */
  private detach(cells: number[]): Vec {
    const t = this.terrain;
    let sx = 0, sy = 0;
    const items = cells.map((k) => {
      const x = cellCenter(k % W), y = cellCenter((k / W) | 0);
      sx += x; sy += y;
      return { x, y, mat: t.material[k] };
    });
    const c = { x: sx / cells.length, y: sy / cells.length };
    for (const k of cells) { this.marked.delete(k); this.claims.delete(k); }
    t.clearCells(cells);
    if (cells.length < 4) {
      this.gpu?.burst(c.x, c.y, cells.length * 12, items[0].mat, 1.5, 0.2);
      return c;
    }
    const body = this.physics.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(c.x, c.y).setCcdEnabled(true).setAngularDamping(0.4)
        .setAngvel((Math.random() - 0.5) * 0.6),
    );
    // Big islands use 2x2 blocks to keep the collider count reasonable.
    const block = cells.length > 160 ? 2 : 1;
    const blocks = new Map<string, Vec>();
    for (const it of items) {
      const bx = Math.floor(it.x / (CELL * block)), by = Math.floor(it.y / (CELL * block));
      blocks.set(`${bx},${by}`, { x: (bx + 0.5) * CELL * block, y: (by + 0.5) * CELL * block });
    }
    const half = (CELL * block) / 2 * 0.96;
    for (const p of blocks.values()) {
      this.physics.createCollider(
        RAPIER.ColliderDesc.cuboid(half, half).setTranslation(p.x - c.x, p.y - c.y).setDensity(2.5).setFriction(0.7)
          .setCollisionGroups(groups(G_DEBRIS, G_TERRAIN | G_BOT | G_DEBRIS | G_VEHICLE)),
        body,
      );
    }
    this.debris.push({ id: nextId++, body, cells: items.map((it) => ({ x: it.x - c.x, y: it.y - c.y, mat: it.mat })), restTime: 0, prevSpeed: 0, age: 0, removed: false });
    this.entityVersion++;
    return c;
  }

  private updateDebris(dt: number) {
    for (const d of [...this.debris]) {
      d.age += dt;
      const v = d.body.linvel();
      const speed = Math.hypot(v.x, v.y);
      const p = d.body.translation();
      if (d.prevSpeed > 2.5 && d.prevSpeed - speed > 2) this.impact(d, d.prevSpeed);
      if (!this.debris.includes(d)) continue;
      d.prevSpeed = speed;
      if (p.y < -2) { this.removeDebris(d); continue; }
      // Resting (or just jittering in place on a slope) rubble merges back into the terrain.
      if (speed < 0.3 && Math.abs(d.body.angvel()) < 0.4) d.restTime += dt; else d.restTime = 0;
      if (d.restTime > 0.8 || d.age > 12) this.settle(d);
    }
  }

  private impact(d: Debris, speed: number) {
    const p = d.body.translation();
    const n = d.cells.length;
    const radius = Math.sqrt(n) * CELL * 0.6;
    const mat = dominantMaterial(d);
    this.gpu?.burst(p.x, p.y - radius * 0.5, Math.min(260, n * 4), mat, speed * 0.5, radius);
    rumble(Math.min(2, n / 60));
    this.shake = Math.min(1.2, this.shake + n / 300);
    const energy = speed * Math.sqrt(n);
    // Falling rock tears out any pipe or wire where it lands.
    const t = this.terrain, ci = toCell(p.x), cj = toCell(p.y), rc = Math.ceil(radius / CELL);
    const hit = new Set<number>();
    this.lines.update();
    for (let j = cj - rc; j <= cj + rc; j++) for (let i = ci - rc; i <= ci + rc; i++) if (t.inBounds(i, j) && this.lines.byCell.has(cellIndex(i, j))) hit.add(cellIndex(i, j));
    if (hit.size && this.lines.cut(hit)) this.servicesCut(p);
    for (const b of this.bots) {
      if (b.dead) continue;
      const bp = b.body.translation();
      if (dist(bp, p) < radius + 0.5 && bp.y < p.y + radius * 0.5) {
        b.hp -= energy * 4;
        if (b.hp <= 0) this.destroyBot(b, 'was flattened by falling rock');
      }
    }
    for (const s of [...this.smelters]) {
      if (dist({ x: s.x, y: s.y + 0.6 }, p) < radius + 0.8) {
        s.hp -= energy * 3;
        if (s.hp <= 0) this.destroySmelter(s, 'was crushed by a cave-in');
      }
    }
    if (n < 10) this.removeDebris(d, true);
  }

  private removeDebris(d: Debris, shatter = false) {
    if (shatter) {
      const p = d.body.translation();
      this.gpu?.burst(p.x, p.y, d.cells.length * 10, dominantMaterial(d), 2, 0.3);
    }
    d.removed = true;
    this.physics.removeRigidBody(d.body);
    this.debris = this.debris.filter((o) => o !== d);
    this.entityVersion++;
  }

  /** A resting chunk merges back into the terrain as loose rubble (ore stays ore). */
  private settle(d: Debris) {
    const p = d.body.translation();
    const a = d.body.rotation();
    const cos = Math.cos(a), sin = Math.sin(a);
    const botCells = new Set(this.bots.filter((b) => !b.dead).map((b) => {
      const bp = b.body.translation();
      return cellIndex(toCell(bp.x), toCell(bp.y));
    }));
    // Loose rubble piles up: stamp lowest cells first and let each one drop onto support,
    // so settling never leaves a fresh overhang that would immediately collapse again.
    const targets = d.cells.map((c) => ({
      i: toCell(p.x + c.x * cos - c.y * sin), j: toCell(p.y + c.x * sin + c.y * cos),
      mat: KEEPS_MATERIAL.has(c.mat) ? c.mat : Mat.Rubble,
    })).sort((a, b) => a.j - b.j);
    let i0 = W, j0 = H, i1 = 0, j1 = 0;
    for (const c of targets) {
      let j = c.j;
      while (j < H - 1 && !this.terrain.isClear(c.i, j)) j++;
      while (j > 0 && this.terrain.isClear(c.i, j - 1)) j--;
      if (botCells.has(cellIndex(c.i, j)) || !this.terrain.stamp(c.i, j, c.mat)) continue;
      i0 = Math.min(i0, c.i); j0 = Math.min(j0, j); i1 = Math.max(i1, c.i); j1 = Math.max(j1, j);
    }
    if (i0 <= i1) this.terrain.markDirty(i0, j0, i1, j1);
    this.removeDebris(d);
  }

  // ---------------------------------------------------------------- machines

  private updateSmelters(dt: number) {
    for (const s of [...this.smelters]) {
      // Start a batch of whichever ore is most plentiful, then cook it for its recipe's time.
      if (!s.crafting) {
        const r = this.nextRecipe();
        if (r >= 0 && this.pay(RECIPES[r].input)) { s.crafting = true; s.smeltTimer = 0; s.recipe = r; }
      }
      if (s.crafting) {
        const recipe = RECIPES[s.recipe];
        s.smeltTimer += dt * this.smeltBoost * this.boiler.ratio;
        s.hotUntil = this.time + 1.5;
        if (s.smeltTimer >= recipe.time) {
          s.crafting = false;
          s.smeltTimer = 0;
          for (const [res, n] of Object.entries(recipe.output) as [Resource, number][]) this.resources[res] += n;
          this.platesMade += recipe.output.plates ?? 0;
          this.gpu?.burst(s.x + 0.3, s.y + 0.25, 10, ParticleKind.Spark, 1.2, 0.05);
        }
      }
      const e = this.env(s.x, s.y + 0.3);
      if (e.magma > 0.3) { s.hp -= dt * 30; if (s.hp <= 0) this.destroySmelter(s, 'melted into a puddle'); }
    }
    if (!this.quotaAnnounced && this.platesMade >= QUOTA) {
      this.quotaAnnounced = true;
      this.info('QUOTA MET. Management is mildly pleased. Please continue indefinitely.', undefined, 'elated');
      this.emote(this.randomBot(), 'cogAndStone');
    }
  }

  /** The recipe a free smelter would start next: the one whose ore is most plentiful (-1 if none). */
  nextRecipe() {
    let best = -1, most = 0;
    RECIPES.forEach((r, n) => {
      const [res, need] = Object.entries(r.input)[0] as [Resource, number];
      if (this.resources[res] >= need && this.resources[res] > most) { most = this.resources[res]; best = n; }
    });
    return best;
  }

  private destroySmelter(s: Smelter, cause: string) {
    if (!this.smelters.includes(s)) return;
    this.smelters = this.smelters.filter((o) => o !== s);
    this.occupy(s.x - 0.45, s.y, s.x + 0.45, s.y + 0.95, 0);
    // A girder butted against it has lost that end.
    this.girdersVersion = -1;
    this.gpu?.burst(s.x, s.y + 0.5, 200, ParticleKind.Spark, 5, 0.4);
    this.entityVersion++;
    this.warn(`Smelter ${cause}.`);
    this.onLoss();
  }

  // ---------------------------------------------------------------- emergent events

  private updateEvents() {
    for (const ev of this.caveIns) {
      if (ev.checked || this.time - ev.time < 3) continue;
      ev.checked = true;
      const survivors = this.bots.filter((b) => ev.botIds.includes(b.id) && !b.dead);
      if (survivors.length > 0 && survivors.length === ev.botIds.length) this.emote(survivors[0], 'cogAndStone');
    }
    this.caveIns = this.caveIns.filter((e) => this.time - e.time < 15);
  }

  // ---------------------------------------------------------------- dig access

  private exposed(i: number, j: number) {
    const t = this.terrain;
    return t.isOpen(i - 1, j) || t.isOpen(i + 1, j) || t.isOpen(i, j - 1) || t.isOpen(i, j + 1);
  }

  /**
   * Flags which dig orders the drones can work on. A designated cell is directly reachable when
   * it borders open space and some path node connected to the base is within laser range of it.
   * Designated rock joined to a reachable cell through other designated rock counts too, since
   * the drones will tunnel their way to it.
   */
  private updateReachability() {
    if (this.time < this.reachAt) return;
    this.reachAt = this.time + 0.5;
    const t = this.terrain, marks = t.digMark, d = this.layout.depot;
    floodNodes(t, d.x, d.y + 0.6, this.access);
    for (const b of this.bases) if (b.kind === 'outpost') floodNodes(t, b.x, b.y + OUTPOST.height + 0.5, this.access, false);
    // Titanium only counts once the lasers can cut it.
    const live = (k: number) => (marks[k] & DIG_BIT) !== 0 && t.density[k] > ISO && (t.material[k] !== Mat.Titanium || this.canCutTitanium);
    const reached = new Set<number>();
    const queue: number[] = [];
    for (const k of this.marked) {
      if (!live(k)) continue;
      const i = k % W, j = (k / W) | 0;
      if (this.exposed(i, j) && nearFlooded(this.access, cellCenter(i), cellCenter(j), DIG_APPROACH)) { reached.add(k); queue.push(k); }
    }
    for (let q = 0; q < queue.length; q++) {
      const k = queue[q], i = k % W;
      for (const n of [i > 0 ? k - 1 : -1, i < W - 1 ? k + 1 : -1, k - W, k + W]) {
        if (n >= 0 && n < marks.length && !reached.has(n) && live(n)) { reached.add(n); queue.push(n); }
      }
    }
    const changed: number[] = [];
    for (const k of this.marked) {
      const want = reached.has(k) ? REACH_BIT : 0;
      if ((marks[k] & REACH_BIT) !== want) { marks[k] = (marks[k] & ~REACH_BIT) | want; changed.push(k); }
    }
    t.touchCells(changed);
  }

  // ---------------------------------------------------------------- drones

  private updateBots(dt: number) {
    if (this.intro.phase !== 'done') {
      // Riding down on their pads.
      for (const bot of this.bots) {
        const slot = this.slotOf(bot);
        bot.body.setTranslation({ x: slot.x, y: slot.y + this.intro.offset }, true);
        bot.body.setLinvel({ x: 0, y: 0 }, true);
      }
      return;
    }
    for (const bot of this.bots) {
      if (bot.dead) continue;
      const p = bot.body.translation();
      const e = this.env(p.x, p.y);

      // Bots don't breathe, but magma still melts them.
      bot.heat = Math.max(0, bot.heat + (e.magma > 0.25 || e.temp > 500 ? 45 : -15) * dt);
      if (bot.heat > 100) { this.destroyBot(bot, 'melted'); continue; }
      if ((e.o2 < 0.08 || e.toxic > 0.3) && Math.random() < dt * 0.4) {
        if (Math.random() < 0.4) this.emote(bot, 'oxygenNotIncluded', 40);
      }

      // Battery: drains in the air (more with the laser on), charges on the pad. Low drones drop
      // what they're doing and fly home; they won't launch again until they're well charged.
      if (bot.state === 'docked') {
        // The main base's pads charge on the boiler's power; outposts' and vehicles' charge freely.
        const power = bot.pad.startsWith('main:') ? this.boiler.ratio : 1;
        bot.battery = Math.min(100, bot.battery + BATTERY.charge * power * dt);
        if (bot.battery >= BATTERY.launch) bot.lowBattery = false;
      } else {
        bot.battery = Math.max(0, bot.battery - ((BATTERY.fly + (bot.state === 'digging' ? BATTERY.laser : 0)) / this.batteryBoost) * dt);
        if (bot.battery < BATTERY.low && !bot.lowBattery) {
          bot.lowBattery = true;
          this.info(`${bot.name} is low on battery and heading home to recharge.`, 'drones');
          if (bot.state !== 'toDepot') this.goDepot(bot);
        }
      }

      bot.stateTimer -= dt;
      bot.drillPoint = null;
      switch (bot.state) {
        case 'salute':
          this.steer(bot, null, dt);
          if (bot.stateTimer <= 0) bot.state = 'idle';
          continue;
        case 'docked': this.botDocked(bot, dt); break;
        case 'idle': this.botIdle(bot); break;
        case 'toDig':
        case 'toDepot': this.botTravel(bot, dt); break;
        case 'toVehicle': this.botToVehicle(bot, dt); break;
        case 'loading': this.botLoading(bot, dt); break;
        case 'digging': this.botDig(bot, dt); break;
      }
      if (bot.state === 'idle' || bot.state === 'digging') this.steer(bot, null, dt);

      // Carl's alcove: a solemn salute for the obsolete predecessor.
      const carl = this.layout.carl;
      if (this.time > this.carlCooldown && dist(p, carl) < 1.8 && Math.random() < dt * 0.6) {
        this.carlCooldown = this.time + 50;
        bot.state = 'salute';
        bot.stateTimer = 2.2;
        this.emote(bot, 'forCarl');
      }

      // A drone that has made no headway for a while gives up on its job (see unstick).
      if (this.time - bot.progressAt > 2) {
        const moving = bot.state === 'toDig' || bot.state === 'toDepot' || bot.state === 'toVehicle';
        bot.stuck = moving && dist(p, bot.progressPos) < 0.25 ? bot.stuck + 2 : 0;
        bot.progressPos = { x: p.x, y: p.y };
        bot.progressAt = this.time;
        if (bot.stuck >= 6) this.unstick(bot);
      }
    }
  }

  private slotOf(bot: Bot) { return this.padPos(bot.pad); }

  /** Sitting on the pad, rotors idle. Launch straight up when there is reachable work. */
  private botDocked(bot: Bot, dt: number) {
    const slot = this.slotOf(bot), ride = this.padVehicle(bot.pad);
    if (ride) {
      // On a vehicle's bay it rides along, settling onto the deck, and empties into the bin; with
      // the bin full it holds what's left and waits aboard until there's room.
      const p = bot.body.translation(), k = Math.min(1, dt * 12), rv = ride.body.linvel();
      bot.body.setTranslation({ x: p.x + (slot.x - p.x) * k, y: p.y + (slot.y - p.y) * k }, true);
      bot.body.setLinvel(rv, true);
      if (cargoTotal(bot) > 0.05 && this.cargoToBin(bot, ride) > 0.05) return;
    } else this.steer(bot, slot, dt, true);
    if (this.time < bot.replanAt || bot.lowBattery) return;
    bot.replanAt = this.time + 0.6 + Math.random() * 0.4;
    if (this.findWork(bot)) {
      bot.path.unshift({ x: slot.x, y: slot.y + 0.45 });
      this.gpu?.burst(slot.x, slot.y - 0.05, 14, ParticleKind.Steam, 0.8, 0.12);
    }
  }

  /** Airborne with nothing claimed: take the next job, or fly home. */
  private botIdle(bot: Bot) {
    const load = cargoTotal(bot);
    if (load >= this.cargoCap || bot.lowBattery) return this.goDepot(bot);
    if (this.time < bot.replanAt) return;
    bot.replanAt = this.time + 0.6 + Math.random() * 0.4;
    if (!this.findWork(bot)) this.goDepot(bot);
  }

  /** Pick up a load from a vehicle that asked, else claim one of the nearest exposed designated cells and plan a route to it. */
  private findWork(bot: Bot) {
    if (cargoTotal(bot) < 0.5 && this.findPickup(bot)) return true;
    const p = bot.body.translation();
    for (const k of this.exposedTargets(p, bot).slice(0, 4)) {
      const tx = cellCenter(k % W), ty = cellCenter((k / W) | 0);
      if (dist(p, { x: tx, y: ty }) <= DRILL_REACH && this.laserClear(p, k)) { this.startDig(bot, k); return true; }
      const a = this.approachPoint(k, p);
      const path = findRoute(this.terrain, p.x, p.y, a.x, a.y, DIG_APPROACH, 40000);
      if (path) {
        this.claim(bot, k);
        // The route ends near the open cell beside the target; fly into it, where the laser
        // always has a clear view of the target.
        bot.path = [...path, a];
        bot.state = 'toDig';
        return true;
      }
      bot.blacklist.set(k, this.time + 12);
    }
    return false;
  }

  /**
   * A vehicle that asked for a pickup, is within range of a base, and has more in its bucket than
   * the drones already on their way will take: plan a route to it.
   */
  private findPickup(bot: Bot) {
    // A bay drone's load goes into its own vehicle's bin, so fetching from a bin gets nowhere.
    if (this.padVehicle(bot.pad)) return false;
    const p = bot.body.translation();
    for (const v of this.vehicles) {
      const vp = v.body.translation();
      if (!v.pickup || !this.inDigRange(vp.x, vp.y)) continue;
      const coming = this.bots.filter((b) => !b.dead && b.pickup === v.id).length;
      if (coming * PICKUP_CELLS >= bucketTotal(v)) continue;
      const q = this.bucketPos(v);
      const path = this.route(p.x, p.y, q.x, q.y, 0.45);
      if (!path) continue;
      this.releaseClaim(bot);
      bot.pickup = v.id;
      bot.path = path;
      bot.state = 'toVehicle';
      bot.replanAt = this.time + 1;
      return true;
    }
    return false;
  }

  /** The vehicle a drone is fetching from, if the pickup is still on. */
  private pickupFor(bot: Bot) {
    const v = this.vehicles.find((o) => o.id === bot.pickup);
    if (!v || !v.pickup || bucketTotal(v) < 0.05) return null;
    const vp = v.body.translation();
    return this.inDigRange(vp.x, vp.y) ? v : null;
  }

  /** Fly to a vehicle's bucket (it may be moving, so keep re-planning), then load. */
  private botToVehicle(bot: Bot, dt: number) {
    const v = this.pickupFor(bot);
    if (!v) { this.releaseClaim(bot); bot.state = 'idle'; return; }
    const p = bot.body.translation(), q = this.bucketPos(v);
    if (dist(p, q) < 0.35) { bot.state = 'loading'; bot.stateTimer = 1.2; bot.path = []; return; }
    if (this.time >= bot.replanAt) {
      bot.replanAt = this.time + 1;
      const path = this.route(p.x, p.y, q.x, q.y, 0.45);
      if (path) bot.path = path;
    }
    while (bot.path.length && dist(p, bot.path[0]) < 0.3) bot.path.shift();
    this.steer(bot, bot.path[0] ?? q, dt, !bot.path.length);
  }

  /** Hover over the bucket while it's tipped in, then take a load home. */
  private botLoading(bot: Bot, dt: number) {
    const v = this.pickupFor(bot);
    if (!v) { this.releaseClaim(bot); bot.state = 'idle'; return; }
    const q = this.bucketPos(v);
    this.steer(bot, q, dt, true);
    if (Math.random() < dt * 10) this.gpu?.burst(q.x, q.y - 0.15, 2, Number(Object.keys(v.bucket)[0]) || Mat.Dirt, 0.6, 0.06);
    if (bot.stateTimer > 0) return;
    let room = PICKUP_CELLS;
    for (const [m, n] of Object.entries(v.bucket)) {
      const take = Math.min(n, room);
      room -= take;
      for (const [res, per] of Object.entries(MATERIALS[Number(m)].yields) as [Resource, number][]) bot.cargo[res] = (bot.cargo[res] ?? 0) + per * take;
      if (n - take <= 1e-6) delete v.bucket[Number(m)]; else v.bucket[Number(m)] = n - take;
      if (room <= 0) break;
    }
    v.fullWarned = false;
    if (bucketTotal(v) < 0.05) { v.bucket = {}; v.pickup = false; this.info(`${v.name}'s bucket is empty: pickup done.`); }
    this.goDepot(bot);
  }

  private exposedTargets(p: Vec, bot: Bot) {
    const t = this.terrain;
    const out: { k: number; d: number }[] = [];
    for (const k of this.marked) {
      if (!t.isLoadedCell(k % W, (k / W) | 0)) continue;
      if (!(t.digMark[k] & DIG_BIT) || t.density[k] <= ISO) { this.marked.delete(k); continue; }
      const owner = this.claims.get(k);
      if (owner !== undefined && owner !== bot.id) continue;
      if (!(t.digMark[k] & REACH_BIT) || (bot.blacklist.get(k) ?? 0) > this.time || this.heldForStrut(k)) continue;
      if (t.material[k] === Mat.Titanium && !this.canCutTitanium) continue;
      const i = k % W, j = (k / W) | 0;
      if (!this.exposed(i, j)) continue;
      out.push({ k, d: Math.hypot(cellCenter(i) - p.x, cellCenter(j) - p.y) });
    }
    return out.sort((a, b) => a.d - b.d).map((o) => o.k);
  }

  /**
   * Whether a drone at p can see cell k: the beam must stay in open space (judged against the
   * smoothed rock surface, so grazing a corner doesn't count) until it reaches the cell. Lasers
   * never cut through rock that isn't ordered dug.
   */
  private laserClear(p: Vec, k: number) {
    const tx = cellCenter(k % W), ty = cellCenter((k / W) | 0);
    const steps = Math.ceil(dist(p, { x: tx, y: ty }) / (CELL * 0.25));
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const x = p.x + (tx - p.x) * f, y = p.y + (ty - p.y) * f;
      if (Math.hypot(x - tx, y - ty) <= CELL * 0.75) return true;
      if (this.terrain.sample(x, y) > ISO + 0.2) return false;
    }
    return true;
  }

  /** The open cell beside dig target k nearest to `from`, where a drone can see k to cut it. */
  private approachPoint(k: number, from: Vec): Vec {
    const i = k % W, j = (k / W) | 0;
    let best: Vec | null = null, bestD = Infinity;
    for (const [di, dj] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
      if (!this.terrain.isOpen(i + di, j + dj)) continue;
      const q = { x: cellCenter(i + di), y: cellCenter(j + dj) };
      const d = dist(q, from);
      if (d < bestD) { bestD = d; best = q; }
    }
    return best ?? { x: cellCenter(i), y: cellCenter(j) };
  }

  private claim(bot: Bot, k: number) {
    this.releaseClaim(bot);
    bot.target = k;
    this.claims.set(k, bot.id);
  }

  /** Drop whatever job the drone holds: its dig target and any pickup. */
  private releaseClaim(bot: Bot) {
    if (bot.target >= 0 && this.claims.get(bot.target) === bot.id) this.claims.delete(bot.target);
    bot.target = -1;
    bot.pickup = -1;
  }

  private startDig(bot: Bot, k: number) {
    this.claim(bot, k);
    bot.state = 'digging';
    bot.path = [];
  }

  /** Fly back to this drone's landing pad, where it unloads and docks. */
  private goDepot(bot: Bot) {
    const p = bot.body.translation();
    const slot = this.slotOf(bot);
    this.releaseClaim(bot);
    const path = findRoute(this.terrain, p.x, p.y, slot.x, slot.y, 0.6, 40000);
    if (path) { bot.path = [...path, slot]; bot.state = 'toDepot'; } else { bot.state = 'idle'; bot.replanAt = this.time + 2; }
  }

  private botTravel(bot: Bot, dt: number) {
    const p = bot.body.translation();
    if (bot.state === 'toDig') {
      const k = bot.target;
      if (k < 0 || this.terrain.density[k] <= ISO) { this.releaseClaim(bot); bot.state = 'idle'; return; }
      const target = { x: cellCenter(k % W), y: cellCenter((k / W) | 0) };
      if (dist(p, target) <= DRILL_REACH && this.laserClear(p, k)) return this.startDig(bot, k);
    }
    // Replan periodically: the terrain changes under everyone's feet.
    if (this.time >= bot.replanAt) {
      bot.replanAt = this.time + 3;
      const slot = this.slotOf(bot);
      const goal = bot.state === 'toDig'
        ? { ...this.approachPoint(bot.target, p), r: DIG_APPROACH }
        : { ...slot, r: 0.6 };
      const path = findRoute(this.terrain, p.x, p.y, goal.x, goal.y, goal.r, 40000);
      if (path) bot.path = [...path, bot.state === 'toDepot' ? slot : goal];
    }
    // Flying home to a vehicle's bay, the last leg follows the vehicle about.
    if (bot.state === 'toDepot' && bot.path.length && this.padVehicle(bot.pad)) bot.path[bot.path.length - 1] = this.slotOf(bot);
    while (bot.path.length && dist(p, bot.path[0]) < 0.3) bot.path.shift();
    if (!bot.path.length) {
      if (bot.state === 'toDepot') this.unload(bot);
      else bot.state = 'idle';
      this.steer(bot, null, dt);
      return;
    }
    this.steer(bot, bot.path[0], dt, bot.path.length === 1);
  }

  private botDig(bot: Bot, dt: number) {
    const t = this.terrain;
    const p = bot.body.translation();
    let k = bot.target;
    if (k < 0 || t.density[k] <= ISO) {
      // Continue on the next designated cell within reach, if any.
      const next = this.exposedTargets(p, bot).find((n) => dist(p, { x: cellCenter(n % W), y: cellCenter((n / W) | 0) }) <= DRILL_REACH && this.laserClear(p, n));
      this.releaseClaim(bot);
      if (next === undefined || cargoTotal(bot) >= this.cargoCap) { bot.state = 'idle'; return; }
      this.claim(bot, next);
      k = next;
    }
    // Rock (or the drone itself, knocked about) can come between the laser and its target:
    // go back to approaching it rather than cutting through.
    if (!this.laserClear(p, k)) {
      bot.state = 'idle';
      bot.replanAt = this.time;
      return;
    }
    const x = cellCenter(k % W), y = cellCenter((k / W) | 0);
    bot.facing = x >= p.x ? 1 : -1;
    bot.drillPoint = { x, y };
    const hardness = t.hardness(k);
    // The laser's soft edge only ever touches rock that is ordered dug.
    const target = k;
    const yields: Yield = t.carve(x, y, 0.3, (dt * DRILL_RATE * this.laserBoost) / hardness, {}, (c) => c === target || (t.digMark[c] & DIG_BIT) !== 0);
    for (const [m, amount] of Object.entries(yields)) {
      if (this.directDeposit) { this.stockRock(Number(m), amount); continue; }
      const def = MATERIALS[Number(m)];
      for (const [res, per] of Object.entries(def.yields) as [Resource, number][]) bot.cargo[res] = (bot.cargo[res] ?? 0) + per * amount;
    }
    if (y < this.deepestY - 4) {
      this.deepestY = y;
      this.info(`New excavation depth: ${metres(this.layout.surfaceRow * CELL - y).toFixed(0)}m below the surface.`, 'hints');
      this.emote(bot, 'quarryMustGrow', 30);
    }
    bot.drillFx -= dt;
    if (bot.drillFx <= 0 && this.gpu) {
      bot.drillFx = 0.08;
      const m = t.material[k];
      this.gpu.burst(x, y, 4, m === Mat.Air ? Mat.Dirt : m, 2, 0.08);
      if (hardness > 1.4) this.gpu.burst(x, y, 2, ParticleKind.Spark, 3.5, 0.05);
    }
    if (cargoTotal(bot) >= this.cargoCap && t.density[k] <= ISO + 0.2) this.goDepot(bot);
  }

  private unload(bot: Bot) {
    const ride = this.padVehicle(bot.pad);
    if (ride) {
      // Into the vehicle's bin, not the stockpiles: it unloads them at its depot (see botDocked).
      this.cargoToBin(bot, ride);
      bot.state = 'docked';
      bot.replanAt = this.time + 0.5;
      return;
    }
    const ore = Math.floor(((bot.cargo.ore ?? 0) + (bot.cargo.ironOre ?? 0) + (bot.cargo.tiOre ?? 0)) * 10) / 10;
    for (const [res, n] of Object.entries(bot.cargo) as [Resource, number][]) this.resources[res] += n;
    this.oreDelivered += bot.cargo.ore ?? 0;
    if (ore >= 1) this.oreDeliveries.push(this.time);
    this.oreDeliveries = this.oreDeliveries.filter((t) => this.time - t < 60);
    if (ore >= 3 && this.time > this.cogCooldown) { this.cogCooldown = this.time + 25; this.emote(bot, 'cogAndStone'); }
    bot.cargo = {};
    bot.state = 'docked';
    bot.replanAt = this.time + 0.5;
  }

  /**
   * A drone stuck on its way for a while gives up: it drops the job (and won't take that one again
   * for 20s) and goes back to looking for work, which replans its route.
   */
  private unstick(bot: Bot) {
    bot.stuck = 0;
    if (bot.target >= 0) bot.blacklist.set(bot.target, this.time + 20);
    this.releaseClaim(bot);
    bot.path = [];
    bot.state = 'idle';
  }

  /** Rotor controller: chase a waypoint, or hover in place when target is null. */
  private steer(bot: Bot, target: Vec | null, dt: number, arrive = false) {
    const body = bot.body;
    const p = body.translation();
    const v = body.linvel();
    let desired = { x: 0, y: 0 };
    if (target) {
      const dx = target.x - p.x, dy = target.y - p.y;
      const d = Math.hypot(dx, dy) || 1;
      // A flat battery leaves just enough to limp home.
      const top = (bot.battery > 0 ? BOT_SPEED : BOT_SPEED * 0.35) * this.speedBoost;
      const speed = arrive ? Math.min(top, d * 3) : top;
      desired = { x: (dx / d) * speed, y: (dy / d) * speed };
      if (Math.abs(dx) > 0.05) bot.facing = Math.sign(dx);
    }
    const k = Math.min(1, dt * 7);
    body.setLinvel({ x: v.x + (desired.x - v.x) * k, y: v.y + (desired.y - v.y) * k }, true);
  }
}

/** A cost in words, e.g. "8 copper plates, 2 iron bars". */
function costText(cost: Cost) {
  const names: Record<string, string> = { plates: 'copper plates', ironBars: 'iron bars', tiBars: 'titanium bars', scrap: 'scrap', ore: 'copper ore', ironOre: 'iron ore', tiOre: 'titanium ore' };
  return Object.entries(cost).filter(([, n]) => n).map(([r, n]) => `${n} ${names[r] ?? r}`).join(', ');
}

function dist(a: Vec, b: Vec) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dominantMaterial(d: Debris) {
  const counts = new Map<number, number>();
  for (const c of d.cells) counts.set(c.mat, (counts.get(c.mat) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}
