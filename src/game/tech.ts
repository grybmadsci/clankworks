import type { Resource } from '../config';

export type Cost = Partial<Record<Resource, number>>;

/** A smelter recipe: what one batch takes, what it makes, and how long it cooks. */
export interface Recipe { id: string; name: string; input: Cost; output: Cost; time: number }

export const RECIPES: Recipe[] = [
  { id: 'copper', name: 'Copper plates', input: { ore: 1 }, output: { plates: 1 }, time: 2.5 },
  { id: 'iron', name: 'Iron bars', input: { ironOre: 1 }, output: { ironBars: 1 }, time: 4 },
  { id: 'titanium', name: 'Titanium bars', input: { tiOre: 1 }, output: { tiBars: 1 }, time: 6 },
];

/**
 * One research project. The tree is a set of concentric rings, one per phase of the game, and each
 * ring is sealed off by a barrier with one project on it, the gate (`gate`), the project closest to
 * what that phase is for: researching it opens every project in the next ring. So a project needs
 * the ones in `requires` and the gate of the ring inside its own (see techNeeds); a gate needs the
 * gate before it. `ring` is the ring it's in (a gate is on the barrier round ring - 1), `track` the
 * inner or outer circle within its ring, and `angle` where it sits round the tree, in degrees
 * clockwise from the top. `condition` is a threshold the game must have reached first.
 */
export interface Tech {
  id: string; branch: string; name: string; effect: string; cost: Cost; requires?: string[];
  ring: number; track?: 0 | 1; angle: number; gate?: boolean; condition?: TechCondition;
}
export type TechCondition = 'waterSupplied';
/** What each threshold says when it's unmet, and met. */
export const CONDITIONS: Record<TechCondition, string> = { waterSupplied: 'A steady water supply to the boiler' };

/** The rings: the phase each covers. The last is what's still to come. */
export const RINGS = [
  { name: 'Getting started' },
  { name: 'Water' },
  { name: 'Expansion' },
  { name: 'Uncharted' },
];

/**
 * The tech tree. The first ring is copper-plate projects for the start; the water tank, the way to
 * the boiler's water, is its gate. The second has the vehicle parts the design panel starts
 * without (see PART_TECH) and the first iron-bar projects; its gate is field outposts, which waits
 * for a steady water supply. The third has titanium and the late vehicle parts.
 */
export const TECHS: Tech[] = [
  // Drones: lasers at the root; rotors and cells branch off it, and the titanium rotors need both.
  { id: 'laser1', branch: 'Drones', name: 'Focused lasers', effect: 'Drones mine 50% faster', cost: { plates: 8 }, ring: 0, track: 0, angle: 245 },
  { id: 'rotor1', branch: 'Drones', name: 'Tuned rotors', effect: 'Drones fly 25% faster', cost: { plates: 6 }, requires: ['laser1'], ring: 0, track: 1, angle: 228 },
  { id: 'cell1', branch: 'Drones', name: 'Bigger cells', effect: 'Drone batteries last 50% longer', cost: { plates: 6 }, requires: ['laser1'], ring: 0, track: 1, angle: 264 },
  { id: 'laser2', branch: 'Drones', name: 'Arc lasers', effect: 'Drones mine twice as fast, and can cut titanium ore', cost: { ironBars: 6 }, requires: ['laser1'], ring: 1, track: 0, angle: 246 },
  { id: 'cargo', branch: 'Drones', name: 'Cargo pods', effect: 'Drones carry 50% more per trip (9)', cost: { plates: 6, ironBars: 2 }, requires: ['rotor1'], ring: 1, track: 0, angle: 224 },
  { id: 'cell2', branch: 'Drones', name: 'Iron-core cells', effect: 'Drone batteries last twice as long', cost: { ironBars: 5 }, requires: ['cell1'], ring: 1, track: 0, angle: 268 },
  { id: 'rotor2', branch: 'Drones', name: 'Titanium rotors', effect: 'Drones fly 50% faster', cost: { tiBars: 4 }, requires: ['rotor1', 'cell2'], ring: 2, track: 0, angle: 246 },
  // The base: the furnace's bellows, and outposts. (It keeps one drone: more come with outposts and drone bays.)
  { id: 'bellows', branch: 'Base', name: 'Steam bellows', effect: 'The furnace works 50% faster', cost: { plates: 6 }, ring: 0, track: 0, angle: 22 },
  { id: 'outposts', branch: 'Base', name: 'Field outposts', effect: 'Satellite bases with landing pads and their own dig range, built with the Outpost tool', cost: { plates: 6, ironBars: 4 }, ring: 2, angle: 22, gate: true, condition: 'waterSupplied' },
  // Engineering: girders, and cheaper struts.
  { id: 'girder1', branch: 'Engineering', name: 'Riveted girders', effect: 'Girders span up to 6m', cost: { plates: 8 }, ring: 0, track: 0, angle: 318 },
  { id: 'pressed', branch: 'Engineering', name: 'Pressed struts', effect: 'Struts take 1 scrap instead of 2', cost: { plates: 6 }, requires: ['girder1'], ring: 0, track: 1, angle: 336 },
  { id: 'girder2', branch: 'Engineering', name: 'Lattice girders', effect: 'Girders span up to 8m', cost: { ironBars: 6 }, requires: ['girder1'], ring: 1, track: 0, angle: 318 },
  // Vehicles: the water tank is the first gate, so it's clear hauling water is the way on. Then the
  // parts the design panel starts without (see PART_TECH), bigger buckets, faster drills, and later
  // tipping a load out on the spot, the drone bay and the strut arm.
  { id: 'tank', branch: 'Vehicles', name: 'Water tank', effect: 'Vehicles can carry a water tank in place of the bin, filled through a hose and emptied at the depot into the boiler. A vehicle with a tank carries no drill', cost: { plates: 4 }, ring: 1, angle: 108, gate: true },
  { id: 'longChassis', branch: 'Vehicles', name: 'Long wheelbase', effect: 'A three-axle chassis with more deck room', cost: { plates: 8 }, ring: 1, track: 0, angle: 70 },
  { id: 'bucket1', branch: 'Vehicles', name: 'Deep bucket', effect: 'Vehicle buckets hold twice as much (80 cells)', cost: { plates: 8 }, ring: 1, track: 0, angle: 88 },
  { id: 'drill1', branch: 'Vehicles', name: 'Hardened bit', effect: 'Vehicles drill 50% faster', cost: { ironBars: 4 }, ring: 1, track: 0, angle: 128 },
  { id: 'heavyFrame', branch: 'Vehicles', name: 'Heavy-duty frame', effect: 'A riveted iron frame rated for 3.5 t of fittings, on bigger rear tyres', cost: { ironBars: 4 }, ring: 1, track: 0, angle: 146 },
  { id: 'heavyEngine', branch: 'Vehicles', name: 'Heavy engine', effect: 'A bigger boiler with twin stacks and a flywheel: more than twice the torque', cost: { ironBars: 4 }, ring: 1, track: 0, angle: 164 },
  { id: 'largeBin', branch: 'Vehicles', name: 'Large bin', effect: 'A deep hopper for the long wheelbase, holding 75% more', cost: { plates: 6 }, requires: ['longChassis'], ring: 1, track: 1, angle: 62 },
  { id: 'programming', branch: 'Vehicles', name: 'Circuit programming', effect: 'Vehicles can be programmed on a breadboard to run simple loops on their own (mining, hauling), between beacons set out with the Beacon tool (N)', cost: { plates: 6, ironBars: 2 }, ring: 1, track: 1, angle: 100 },
  { id: 'heavyDrill', branch: 'Vehicles', name: 'Heavy drill', effect: 'A tricone that cuts 75% faster, is slowed less by hard rock, and bores tall enough for an outpost', cost: { ironBars: 6 }, requires: ['drill1', 'heavyFrame'], ring: 1, track: 1, angle: 137 },
  { id: 'tipper', branch: 'Vehicles', name: 'Tipping bin', effect: 'Vehicles can tip their bin out on the spot (E), not only at the depot', cost: { ironBars: 4 }, requires: ['largeBin'], ring: 2, track: 0, angle: 58 },
  { id: 'bucket2', branch: 'Vehicles', name: 'Riveted hopper', effect: 'Vehicle buckets double again (160 cells)', cost: { ironBars: 6 }, requires: ['bucket1'], ring: 2, track: 0, angle: 88 },
  { id: 'drill2', branch: 'Vehicles', name: 'Titanium tricone', effect: 'Vehicles drill twice as fast', cost: { tiBars: 4 }, requires: ['drill1'], ring: 2, track: 0, angle: 128 },
  { id: 'droneBay', branch: 'Vehicles', name: 'Drone bay', effect: 'A landing deck on a vehicle\'s roof for one drone, which rides along and drops what it mines into the bin', cost: { plates: 6, ironBars: 4 }, requires: ['longChassis', 'heavyEngine'], ring: 2, track: 0, angle: 158 },
  { id: 'autostrut', branch: 'Vehicles', name: 'Strut-laying arm', effect: 'Vehicles brace a ceiling they dig past 90% of its safe span with a strut', cost: { ironBars: 8 }, requires: ['bucket2', 'pressed'], ring: 2, track: 1, angle: 74 },
];

/** The gate on the barrier round ring `r` (the one that opens ring r + 1), if there is one. */
export const gateOf = (r: number) => TECHS.find((t) => t.gate && t.ring === r + 1);

/**
 * Everything a project needs researched first: its own requirements, and the gate that opens its
 * ring (for a gate, the gate before it).
 */
export function techNeeds(t: Tech): string[] {
  const gate = gateOf(techRing(t) - 1);
  return [...(gate ? [gate.id] : []), ...(t.requires ?? [])];
}

/** The ring a project is reached from: its own, or for a gate, the one inside its barrier. */
export const techRing = (t: Tech) => (t.gate ? t.ring - 1 : t.ring);

/** An outpost: a satellite base with two landing pads and its own dig range. */
export const OUTPOST = {
  cost: { plates: 10, ironBars: 8 } as Cost,
  /** Closest an outpost may be to any other base (world units). */
  minDistance: 20,
  /** Footprint, in world units: it needs this much flat floor. */
  width: 2,
  height: 0.85,
  pads: 2,
};

/** A girder: a horizontal steel beam through the whole depth of the slice, one cell thick. */
export const GIRDER = {
  /** Copper plates per metre (rounded up). */
  platesPerMetre: 1,
  /** Longest span (m) before research, then with each Girders project. */
  maxLength: [4, 6, 8],
  /**
   * How deep it runs from the cutaway face (world units): in front of the struts (Z_STRUT, -1.44),
   * so a girder can cross a strut's column and a strut can brace through a girder's row.
   */
  depth: 1.3,
};

/**
 * A ramp: a girder on a hinge at one end, set on the floor, that swings fully up or down until it
 * meets rock (or `maxAngle`). Lowered off a ledge onto the floor below, or raised out of the way,
 * it lets a vehicle choose between two paths one above the other. Priced as a girder of its
 * length plus `hinge` plates; it swings at `speed` (rad/s). Steeper than `steep`, a loaded
 * vehicle may not make it up (vehicleStats' climb figures are for a 26° ramp). It won't come down on a
 * vehicle: one counts as reaching `clearance` over its hull (boiler, stacks).
 */
export const RAMP = { hinge: 2, maxAngle: (75 * Math.PI) / 180, speed: 0.8, steep: (26 * Math.PI) / 180, thick: 0.08, clearance: 0.42 };

/**
 * A ramp's concrete anchor, poured round its hinge when it's set on rock: its top flush with the
 * floor for `flat` behind the hinge, then easing down into the floor over `taper`, `deep` down into
 * the rock, its face set back `batter` at the foot. It fills the bevel the terrain's mesh cuts at a
 * ledge's edge, so a wheel rolls from floor to deck without a dip. Outline in world units relative
 * to the hinge, for a ramp running to +x (mirror x for one running left): shared by the collider and
 * the model.
 */
export const RAMP_ANCHOR = { flat: 0.24, taper: 0.22, sink: 0.035, deep: 0.24, batter: 0.03 };
export function rampAnchorOutline(dir: 1 | -1): [number, number][] {
  const { flat, taper, sink, deep, batter } = RAMP_ANCHOR;
  return ([[-(flat + taper), -sink], [-flat, 0], [0, 0], [-batter, -deep], [-(flat + taper), -deep]] as [number, number][])
    .map(([x, y]) => [x * dir, y]);
}

/**
 * A vehicle depot: one per base, building one mining vehicle at a time, `width` wide so the long
 * chassis fits on it bin to drill tip even with both ends fenced. Its floor is a platform
 * `deck` high, standing on a foundation down to the lowest ground under it (which may vary by
 * `reach`). Each end gets a ramp to the ground there, if there is some within `climb` up or down:
 * at least `rampMin` long where there's room, at most `ramp`, as gentle as `slope` (rise over
 * run) if it can be and never steeper than `steepest`. Otherwise that end is fenced, `fence` high.
 * A ramp is a truss `rampDepth` deep under its deck, like a player's ramp, open beneath.
 */
export const DEPOT = {
  cost: { scrap: 6, plates: 4 } as Cost, width: 2, height: 1.1, deck: 0.15, reach: 0.75, fence: 0.3,
  ramp: 2.5, rampMin: 0.75, climb: 1.5, slope: 0.6, steepest: 1.1, rampDepth: 0.12,
};

/**
 * The main boiler: its quantum core boils water into steam that drives the base's machinery.
 * Water is counted in full cells of the fluid field (125 litres each: `BOILER.litres`). It holds
 * `capacity` and starts with `start`; making power boils water off at `waterPerKJ`, so the more
 * the base draws, the faster it runs dry. Dry, it falls back to `trickle` kW from the core alone.
 */
/** A beacon: a marker post on the floor that vehicle programs drive to (see program.ts). */
export const BEACON = { cost: { plates: 1 } as Cost };

export const BOILER = {
  capacity: 60, start: 60, maxOutput: 40, trickle: 5, waterPerKJ: 1 / 600, litres: 125,
  /** Shares of capacity under which the boiler's alarm goes up (Game.boilerAlarm): low, then dry. */
  low: 0.1, dry: 0.01,
};

/**
 * What each machine draws from the boiler while it works (kW). Short of power, every machine runs
 * at the same fraction of its speed: the supply over the demand.
 */
export const POWER_DRAW = { lamps: 2, pad: 8, furnace: 15, research: 10, depot: 20, pump: 10 };

/**
 * A pump: hung on the back wall over water, its intake pipe dropping straight down (up to `reach`,
 * world units) into it. Wired to the base for power, it pushes `rate` full cells of water a second
 * into the pipe it stands on, and can lift it `lift` (world units: about 4m of terrain) up that
 * pipe's run; a pipe that climbs higher needs more pumps along it, whose lifts add up. A pipe
 * carries at most `pipeFlow` cells a second, however many pumps feed it.
 */
export const PUMP = { cost: { plates: 4 } as Cost, reach: 1.25, rate: 1.5, lift: 3.4, pipeFlow: 3 };

/** How long a research project takes at full power (s): longer for the metals from further afield. */
export function researchTime(t: Tech) {
  return t.cost.tiBars ? 90 : t.cost.ironBars ? 60 : 30;
}

/** The wheeled mining vehicle: a drill on the front, a bucket on the back. */
export const VEHICLE = {
  /** What the default design costs (see vehicleStats). */
  cost: { plates: 8 } as Cost,
  /** What the small bin holds, in cells of rock: before research, then with each Vehicles bucket project. */
  bucket: [40, 80, 160],
  /** Drilling speed (density per second at hardness 1). */
  drillRate: 4,
  /** Top wheel speed (rad/s). */
  wheelSpeed: 14,
  /**
   * Physics mass per tonne of the whole vehicle, and each wheel's share of it (the hull carries the
   * rest). The wheels keep their share however heavy it gets: on wheels too light for the hull,
   * the joints go soft and it stalls at the foot of a ramp whatever the engine.
   */
  massScale: 0.3085,
  wheelShare: 0.15,
  /**
   * The long chassis's rear axles ride on springs (the front one stays rigid): each axle slides
   * up and down `travel` either way on a spring-damper. Its stiffness follows the weight the axle
   * carries (`freq`, Hz, and `damping`, of critical, stay the same), so it sags the same however
   * full the bin, and that sag is preloaded out: it rides at the same height loaded or empty.
   * `carrier` is the axle's own mass, as a share of its wheel's.
   */
  suspension: { travel: 0.035, freq: 3, damping: 0.6, carrier: 0.3 },
  /** Tonnes a cell of rock in the bin weighs, so a full bin is harder to haul uphill. */
  loadPerCell: 0.015,
  /** Full cells of water the tank holds, and what each weighs (t): a full tank weighs about what a full small bin does. */
  tank: 24,
  waterPerCell: 0.025,
  /**
   * The tank's hose (world units): how far down it reaches from its reel, how fast it pays out,
   * and how fast it fills the tank (full cells a second) with its nozzle under water.
   */
  hose: { reach: 1.25, speed: 1.6, fill: 2 },
  /** How fast a tank empties into the boiler at the depot (full cells a second). */
  unloadWater: 4,
  /** How long a depot takes to build a vehicle, and to refit one, at full power (s). */
  buildTime: 5,
  refitTime: 4,
  /** How long a new vehicle takes to phase in from its hologram (s). */
  phaseIn: 1,
  /**
   * The winch every vehicle carries (world units): its cable's reach, how fast it winds, and how
   * hard it pulls, as a multiple of the vehicle's weight (more than the engine can). An anchor in
   * soft ground tears out after pulling hard for `tearAfter` seconds.
   */
  winch: { reach: 5, wind: 0.7, pull: 2.5, tearAfter: 1.2 },
  /**
   * When a driven vehicle counts as stuck: the throttle held for more than `held` seconds of any
   * `window`, while it moved less than `moved` (world units; half a metre of terrain).
   */
  stuck: { window: 5, held: 4, moved: 0.42 },
  /**
   * The parking brake: the wheel motors' damping with the throttle off, eased from `coast` up to
   * `brake` (hard enough to hold on a steep ramp) over `piloted` seconds while someone's driving
   * (the player or a program), so letting off the throttle rolls to a stop, or `exited` seconds
   * with nobody at the wheel.
   */
  brake: 5000,
  parking: { coast: 3, piloted: 1.5, exited: 0.35 },
  /**
   * Passing (Game.updateTraffic): two vehicles closing head on within `range` of each other, one
   * pulls `offset` toward the back wall at `speed` (lane widths a second) and waits; where a
   * building stands on that side, it first backs up (no further than `backUp`) to a clear stretch.
   */
  pass: { range: 3, offset: 0.45, speed: 1.4, backUp: 8, sameLevel: 0.8 },
  /** How long recovering a vehicle to its depot takes, as its stages play out (s): to it, fading and dumping, back. */
  recover: { to: 1.2, fade: 1.4, back: 1.4 },
  /** Steepest pitch (radians) the wheels keep their grip at while driving uphill (see updateVehicles). */
  grip: 0.6,
};

/**
 * A vehicle as drawn up at a depot (see the design panel in the HUD): a chassis short or long and
 * light or heavy duty, its cargo (a bin for solids, or a water tank), a drill (or none), an engine
 * and, if wanted, a bay one drone can land on. A drill needs a bin to keep its spoil.
 */
export interface VehicleDesign {
  length: 'short' | 'long';
  frame: 'light' | 'heavy';
  cargo: 'small' | 'large' | 'tank';
  drill: 'none' | 'light' | 'heavy';
  engine: 'light' | 'heavy';
  droneBay: boolean;
}
export const DEFAULT_DESIGN: VehicleDesign = { length: 'short', frame: 'light', cargo: 'small', drill: 'light', engine: 'light', droneBay: false };
/** Whether a design's cargo is a bin (for solids) rather than a tank. */
export const hasBin = (d: VehicleDesign) => d.cargo !== 'tank';

/**
 * One fitting a design can choose. `mass` is in tonnes; a fitting's mass counts against the
 * frame's payload rating and `deck` against the chassis's deck space. The chassis's own figures:
 * `payload` (frame) and `deckSpace` (length).
 */
export interface VehiclePart {
  name: string;
  blurb: string;
  cost: Cost;
  mass: number;
  deck?: number;
  payload?: number;
  deckSpace?: number;
  /**
   * Chassis: how much of the engine's torque it gets up a climb. Measured on a cut ramp: a long
   * hull rocks between its axles over the bumps, its weight on one wheel at a time.
   */
  pull?: number;
  /** Engines: total torque at the wheels (physics units: the wheel motors' combined force cap). */
  torque?: number;
  /** Drills: speed against the light drill, and how hardness slows it (cut time goes as hardness^hardExp). */
  rate?: number;
  hardExp?: number;
  /** Drills: how tall a bore it cuts aimed level or down (see BORE in Game.ts), and how far over
   * the ground under the front wheel it lays the bore's floor. */
  bore?: number;
  floor?: number;
  /** Bins: what it holds against the small bin. */
  holds?: number;
}

/**
 * The research that unlocks each part the design panel doesn't start with. It starts with the
 * short chassis, light frame, small bin, light drill (or none) and light engine; the panel hides
 * the rest until they're researched, so the modular system is learned a part at a time.
 */
export const PART_TECH: { [S in keyof VehicleDesign]?: Partial<Record<string, string>> } = {
  length: { long: 'longChassis' },
  frame: { heavy: 'heavyFrame' },
  cargo: { large: 'largeBin', tank: 'tank' },
  drill: { heavy: 'heavyDrill' },
  engine: { heavy: 'heavyEngine' },
  droneBay: { true: 'droneBay' },
};
/** The research a part needs, if any. */
export const partTech = <S extends keyof VehicleDesign>(slot: S, value: VehicleDesign[S]) => PART_TECH[slot]?.[String(value)];
/** The parts of a design not yet researched, as project ids. */
export function lockedParts(d: VehicleDesign, researched: { has(id: string): boolean } | string[]) {
  const has = (id: string) => (Array.isArray(researched) ? researched.includes(id) : researched.has(id));
  return (Object.keys(d) as (keyof VehicleDesign)[]).map((s) => partTech(s, d[s])).filter((id): id is string => !!id && !has(id));
}

/** Every fitting, by slot and choice. The default design adds up to VEHICLE.cost. */
export const VEHICLE_PARTS = {
  length: {
    short: { name: 'Short wheelbase', blurb: 'Two axles. Nimble and cheap, with deck room for a small bin and a drone bay; too short for the large bin.', cost: { plates: 3 }, mass: 0.8, deckSpace: 2, pull: 1 },
    long: { name: 'Long wheelbase', blurb: 'Three axles, a double one at the rear with the bin over it, and deck room for a large bin and a drone bay. It rocks between its axles on a bumpy climb, so it pulls about 15% less up one.', cost: { plates: 5 }, mass: 1.1, deckSpace: 3, pull: 0.85 },
  },
  frame: {
    light: { name: 'Light duty', blurb: 'A welded copper truss, rated for 2 t of fittings.', cost: {}, mass: 0, payload: 2 },
    heavy: { name: 'Heavy duty', blurb: 'Riveted iron I-beams, rated for 3.5 t of fittings, on bigger rear tyres. Heavier, so it presses its wheels down harder.', cost: { ironBars: 2 }, mass: 0.5, payload: 3.5 },
  },
  cargo: {
    small: { name: 'Small bin', blurb: 'A dump tub: holds the base load (more with research).', cost: { plates: 1 }, mass: 0.3, deck: 1, holds: 1 },
    large: { name: 'Large bin', blurb: 'A deep hopper holding 75% more. Full, it is a lot of rock to haul uphill.', cost: { plates: 3 }, mass: 0.6, deck: 2, holds: 1.75 },
    tank: { name: 'Water tank', blurb: 'A riveted tank with a hose it lowers into water to fill up (Space). It empties at the depot into the boiler. No bin, so no drill.', cost: { plates: 2 }, mass: 0.35, deck: 1, holds: 0 },
  },
  drill: {
    none: { name: 'No drill', blurb: 'Nothing on the front: a hauler. Lighter, and cheaper.', cost: {}, mass: 0, rate: 0, hardExp: 1, bore: 0, floor: 0 },
    light: { name: 'Light drill', blurb: 'A single studded cone on a boom. Its bore is just tall enough for the vehicle.', cost: { plates: 2 }, mass: 0.4, rate: 1, hardExp: 1, bore: 0.9, floor: 0 },
    heavy: { name: 'Heavy drill', blurb: 'A bigger tricone with twin field coils: cuts 75% faster, hard rock slows it less, and its bore is tall enough for an outpost.', cost: { plates: 2, ironBars: 3 }, mass: 0.8, rate: 1.75, hardExp: 0.75, bore: 1.2, floor: 0.02 },
  },
  engine: {
    light: { name: 'Light engine', blurb: 'A single boiler. Enough torque to climb a cut ramp with a modest load.', cost: { plates: 2 }, mass: 0.5, torque: 1 },
    heavy: { name: 'Heavy engine', blurb: 'A bigger boiler, twin stacks and a flywheel: more than twice the torque, for heavy loads up steep ramps.', cost: { plates: 2, ironBars: 2 }, mass: 0.9, torque: 2.2 },
  },
  droneBay: {
    false: { name: 'No bay', blurb: 'Nothing on the roof.', cost: {}, mass: 0, deck: 0 },
    true: { name: 'Drone bay', blurb: 'A landing deck on the roof for one drone. It charges there, rides along, and drops what it mines into the bin.', cost: { plates: 3 }, mass: 0.3, deck: 1 },
  },
} satisfies Record<keyof VehicleDesign, Record<string, VehiclePart>>;

/** The parts a design is made of, slot by slot. */
export function designParts(d: VehicleDesign): Record<keyof VehicleDesign, VehiclePart> {
  return {
    length: VEHICLE_PARTS.length[d.length], frame: VEHICLE_PARTS.frame[d.frame], cargo: VEHICLE_PARTS.cargo[d.cargo],
    drill: VEHICLE_PARTS.drill[d.drill], engine: VEHICLE_PARTS.engine[d.engine], droneBay: VEHICLE_PARTS.droneBay[d.droneBay ? 'true' : 'false'],
  };
}

/** A vehicle's build in a line, e.g. "Long heavy-duty chassis · large bin · heavy drill · light engine · drone bay". */
export function designSummary(d: VehicleDesign) {
  const p = designParts(d);
  return [`${d.length === 'long' ? 'Long' : 'Short'} ${d.frame}-duty chassis`, p.cargo.name, p.drill.name, p.engine.name, ...(d.droneBay ? ['drone bay'] : [])]
    .map((t, n) => (n ? t.toLowerCase() : t)).join(' · ');
}

/**
 * How a vehicle turns round (see Vehicle.turn), as tried side by side in the turn demo level
 * ('turns'). Some move the drill and bin across a hull that stays put; the `whole` ones turn the
 * whole vehicle about, so the hull's fittings end up mirrored as well. `time` is in seconds.
 */
export type TurnStyle = 'swing' | 'over' | 'turret' | 'retract' | 'turntable' | 'hop' | 'uturn';
export const TURN_STYLES: Record<TurnStyle, { name: string; blurb: string; time: number; whole: boolean }> = {
  swing: { name: 'Swing', blurb: 'Drill and bin tuck in and swing past each other', time: 1.1, whole: false },
  over: { name: 'Over the top', blurb: 'Drill arcs over the roof, the bin over behind it', time: 1.8, whole: false },
  turret: { name: 'Turret', blurb: 'Drill and bin turn round together on a turntable', time: 1.5, whole: false },
  retract: { name: 'Retract', blurb: 'Drill and bin draw into the hull and out the other end', time: 1.4, whole: false },
  turntable: { name: 'Jack and spin', blurb: 'A jack lifts it and it spins round', time: 2.4, whole: true },
  hop: { name: 'Hop', blurb: 'It crouches, jumps and turns in the air', time: 1.2, whole: true },
  uturn: { name: 'Lane U-turn', blurb: 'It swings out into the lane and back the other way', time: 2.2, whole: true },
};
/** How a vehicle of design `d` turns round: the short light one hops, anything heavier is jacked up and spun. */
export const turnStyleFor = (d: VehicleDesign): TurnStyle => (d.length === 'short' && d.frame === 'light' ? 'hop' : 'turntable');

/**
 * What refitting a vehicle costs: for each resource, what the new design needs over the old one
 * (`pay`), and what comes back where it needs less (`back`).
 */
export function refitCost(from: Cost, to: Cost) {
  const pay: Cost = {}, back: Cost = {};
  for (const r of new Set([...Object.keys(from), ...Object.keys(to)]) as Set<Resource>) {
    const d = (to[r] ?? 0) - (from[r] ?? 0);
    if (d > 0) pay[r] = d;
    else if (d < 0) back[r] = -d;
  }
  return { pay, back };
}

/** Every design there is: each slot's choices, in VEHICLE_PARTS order, the first slot varying slowest. */
export function allDesigns(): VehicleDesign[] {
  const out: VehicleDesign[] = [];
  for (const length of ['short', 'long'] as const) for (const frame of ['light', 'heavy'] as const)
    for (const cargo of ['small', 'large', 'tank'] as const) for (const drill of ['none', 'light', 'heavy'] as const)
      for (const engine of ['light', 'heavy'] as const) for (const droneBay of [false, true]) out.push({ length, frame, cargo, drill, engine, droneBay });
  return out;
}
/** The designs the design panel would build (see vehicleStats' errors), in allDesigns' order. */
export const buildableDesigns = () => allDesigns().filter((d) => !vehicleStats(d, 1).errors.length);

/** Bays on each tier of the vehicle showroom's gallery. */
export const SHOWROOM_BAYS = 16;
/**
 * The showroom's tiers, lowest first: each chassis's buildable designs in turn, over as many tiers
 * of `SHOWROOM_BAYS` as it takes, each with its chassis for a tag.
 */
export function showroomRows() {
  const rows: { title: string; designs: VehicleDesign[] }[] = [];
  for (const length of ['short', 'long'] as const) for (const frame of ['light', 'heavy'] as const) {
    const ds = buildableDesigns().filter((d) => d.length === length && d.frame === frame);
    for (let n = 0; n < ds.length; n += SHOWROOM_BAYS) rows.push({ title: `${length} wheelbase · ${frame} duty`, designs: ds.slice(n, n + SHOWROOM_BAYS) });
  }
  return rows;
}

/**
 * Vehicle geometry (world units, hull frame, x toward the drill when facing right): hull half-size,
 * wheel offsets (left to right, facing right) and radius, drill pivot and length, where the bucket
 * sits, and the drone bay's deck. The deck is centred, so it stays put whichever way the vehicle
 * faces (a whole-vehicle turn draws the hull mirrored). The long chassis has a front axle under the
 * drill and a double axle at the rear: its middle axle sits just ahead of the rear one, and crosses
 * to the other side when it turns around (see axleOffsets), so the pair is always at the back.
 *
 * The boiler and stacks are set out from the front of the hull (`foreX` is how far forward of the
 * short chassis's places they move), so every design looks the same from the drill back along the
 * boiler, whose front end is at the body's; `coreX` is where the quantum core's window is in the boiler's side, and `flywheelX` where the
 * heavy engine's flywheel turns on the frame, between the front wheel and the next; `panelX` is where
 * the circuit panel stands, behind the boiler. The short chassis's bucket hangs off its back; the long one's rides on its frame over the
 * rear axles (`binOnDeck`). A heavy-duty frame runs on bigger rear tyres (`rearR`; see wheelRadii).
 */
export interface VehicleGeom {
  hw: number; hh: number; wheelXs: number[]; wheelY: number; wheelR: number; rearR: number;
  pivotX: number; pivotY: number; drillLen: number; bucketX: number; bucketY: number; binOnDeck: boolean; bayX: number; bayY: number;
  foreX: number; boilerX: number; coreX: number; flywheelX: number; panelX: number; stacks: number[];
}
/** Where the core's window is along each boiler, from its middle (before the heavy one's 1.2 scale). */
export const BOILER_CORE = { light: -0.09, heavy: -0.035 };
export function vehicleGeom(d: VehicleDesign): VehicleGeom {
  const long = d.length === 'long', hw = long ? 0.6 : 0.4, foreX = hw - 0.4, heavyEngine = d.engine === 'heavy';
  // Stacks: one, or two with the heavy engine, standing on the boiler's front end, where a drone
  // bay's deck (over the hull's middle) leaves them clear, so they're in the same place on every design.
  const stacks = [0.19, 0.275].map((x) => x + foreX);
  // The boiler's front end is at the body's (the heavy one is longer, so its middle is further back).
  const boilerX = (heavyEngine ? 0.089 : 0.125) + foreX;
  // The circuit panel stands on the body between its back (short of the long chassis's bin) and the
  // boiler's, clear of its end cap.
  const panelX = ((long ? -0.13 : -(hw - 0.14)) + boilerX - (heavyEngine ? 0.216 : 0.175) - 0.01) / 2;
  return {
    hw, hh: 0.09, wheelXs: long ? [-0.45, -0.11, 0.45] : [-0.252, 0.252], wheelY: -0.12, wheelR: 0.14, rearR: d.frame === 'heavy' ? 0.17 : 0.14,
    pivotX: hw + 0.02, pivotY: 0.12, drillLen: 0.42,
    bucketX: long ? 0.32 : hw + 0.06 + (d.cargo === 'large' ? 0.06 : 0), bucketY: long ? 0.03 : 0.02, binOnDeck: long,
    bayX: 0, bayY: 0.34, foreX, boilerX,
    coreX: boilerX + (heavyEngine ? BOILER_CORE.heavy * 1.2 : BOILER_CORE.light), flywheelX: 0.02 + foreX, panelX, stacks: stacks.slice(0, heavyEngine ? 2 : 1),
  };
}

/**
 * Where each axle is, for a vehicle part-way between facing right (`side` 1) and left (-1): the
 * end axles stay put, the middle one (the long chassis's) mirrors across with the drill.
 */
export function axleOffsets(g: VehicleGeom, side: number) {
  return g.wheelXs.map((x, n) => (n === 0 || n === g.wheelXs.length - 1 ? x : x * side));
}

/**
 * Each wheel's radius, for a vehicle part-way between facing right (`side` 1) and left (-1): the
 * rear ones are `rearR`, the front one `wheelR`. The long chassis's middle wheel is always at the
 * back; the end ones grow or shrink through a turn as they swap ends. Their axles are set so every
 * wheel's foot is level (see axleY).
 */
export function wheelRadii(g: VehicleGeom, side: number) {
  return g.wheelXs.map((x, n) => {
    const rear = n > 0 && n < g.wheelXs.length - 1 ? 1 : (1 - Math.sign(x) * side) / 2;
    return g.wheelR + (g.rearR - g.wheelR) * rear;
  });
}
/** How high a wheel of radius `r` has its axle, so it stands on the same line as the others. */
export const axleY = (g: VehicleGeom, r: number) => g.wheelY - g.wheelR + r;

/** A design's figures, as the design panel shows them and the game drives them. */
export interface VehicleStats {
  cost: Cost;
  /** Tonnes, empty. */
  mass: number;
  /** Fittings' tonnes against the frame's rating, and deck slots used against the chassis's. */
  payload: { used: number; max: number };
  deck: { used: number; max: number };
  torque: number;
  /** Cells the bin holds, with the bucket research done (`bucketBase` is the small bin's size); 0 with a tank. */
  holds: number;
  /** Full cells of water the tank holds; 0 with a bin. */
  tank: number;
  drillRate: number;
  hardExp: number;
  /** How tall a bore the drill cuts, aimed level or down, and its floor's height over the ground. */
  bore: number;
  boreFloor: number;
  /** Steepest climb (degrees) empty and with a full bin: the engine's pull, or where the wheels lose grip. */
  climb: { empty: number; full: number };
  wheels: number;
  /** What's wrong with it, if anything: it can't be built until these are fixed. */
  errors: string[];
  /** The errors again, each with the parts it's between, for the design panel to mark. */
  faults: { text: string; slots: (keyof VehicleDesign)[] }[];
}
export function vehicleStats(d: VehicleDesign, bucketBase: number): VehicleStats {
  const parts = designParts(d), list = Object.values(parts);
  const cost: Cost = {};
  for (const p of list) for (const [r, n] of Object.entries(p.cost)) cost[r as Resource] = (cost[r as Resource] ?? 0) + (n ?? 0);
  const fittings = parts.cargo.mass + parts.drill.mass + parts.engine.mass + parts.droneBay.mass;
  const mass = parts.length.mass * (d.frame === 'heavy' ? 1.6 : 1) + fittings;
  const payload = { used: fittings, max: parts.frame.payload! };
  const deck = { used: parts.cargo.deck! + parts.droneBay.deck!, max: parts.length.deckSpace! };
  const holds = Math.round(bucketBase * parts.cargo.holds!), tank = d.cargo === 'tank' ? VEHICLE.tank : 0;
  const g = vehicleGeom(d), torque = parts.engine.torque!;
  // The wheels' pull against the weight along the slope.
  const climbAt = (tonnes: number) => {
    const s = (torque * parts.length.pull!) / g.wheelR / (tonnes * VEHICLE.massScale * 9.81);
    return (Math.min(VEHICLE.grip, s >= 1 ? Math.PI / 2 : Math.asin(s)) * 180) / Math.PI;
  };
  const faults: VehicleStats['faults'] = [];
  if (payload.used > payload.max + 1e-6) faults.push({ text: `Overloaded: the ${parts.frame.name.toLowerCase()} frame is rated for ${payload.max} t of fittings, these come to ${payload.used.toFixed(1)} t.`, slots: ['frame'] });
  if (d.length === 'short' && d.cargo === 'large') faults.push({ text: 'Too short: the large bin needs the long wheelbase, which carries it over its rear axles.', slots: ['length', 'cargo'] });
  if (d.cargo === 'tank' && d.drill !== 'none') faults.push({ text: 'Nowhere for the spoil: a drill needs a bin to keep what it cuts. Fit a bin, or take the drill off.', slots: ['cargo', 'drill'] });
  if (deck.used > deck.max) faults.push({ text: `No room: the ${parts.length.name.toLowerCase()} has ${deck.max} deck slots, the bin and bay need ${deck.used}.`, slots: ['length', 'cargo', 'droneBay'] });
  const errors = faults.map((f) => f.text);
  return {
    cost, mass, payload, deck, torque, holds, tank, drillRate: parts.drill.rate!, hardExp: parts.drill.hardExp!, bore: parts.drill.bore!, boreFloor: parts.drill.floor!,
    climb: { empty: climbAt(mass), full: climbAt(mass + holds * VEHICLE.loadPerCell + tank * VEHICLE.waterPerCell) }, wheels: g.wheelXs.length, errors, faults,
  };
}

