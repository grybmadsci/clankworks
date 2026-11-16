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
 * One research project. It can be started once every project in `requires` is done. `col` is its
 * column in the tree panel; its row is its tier, one below its deepest prerequisite.
 */
export interface Tech { id: string; branch: string; name: string; effect: string; cost: Cost; requires?: string[]; col: number }

/**
 * The tech tree: four trunks (drones, the base, engineering, vehicles), each rooted in a copper-
 * plate project and branching into ones that need metal from further afield, so research pulls
 * the player outward. A few capstones need projects from two branches.
 */
export const TECHS: Tech[] = [
  // Drones: lasers at the root; rotors and cells branch off it, and the titanium rotors need both.
  { id: 'laser1', branch: 'Drones', name: 'Focused lasers', effect: 'Drones mine 50% faster', cost: { plates: 8 }, col: 1 },
  { id: 'laser2', branch: 'Drones', name: 'Arc lasers', effect: 'Drones mine twice as fast, and can cut titanium ore', cost: { ironBars: 6 }, requires: ['laser1'], col: 0 },
  { id: 'rotor1', branch: 'Drones', name: 'Tuned rotors', effect: 'Drones fly 25% faster', cost: { plates: 6 }, requires: ['laser1'], col: 1 },
  { id: 'cell1', branch: 'Drones', name: 'Bigger cells', effect: 'Drone batteries last 50% longer', cost: { plates: 6 }, requires: ['laser1'], col: 2 },
  { id: 'cargo', branch: 'Drones', name: 'Cargo pods', effect: 'Drones carry 50% more per trip (9)', cost: { plates: 6, ironBars: 2 }, requires: ['rotor1'], col: 0 },
  { id: 'cell2', branch: 'Drones', name: 'Iron-core cells', effect: 'Drone batteries last twice as long', cost: { ironBars: 5 }, requires: ['cell1'], col: 2 },
  { id: 'rotor2', branch: 'Drones', name: 'Titanium rotors', effect: 'Drones fly 50% faster', cost: { tiBars: 4 }, requires: ['rotor1', 'cell2'], col: 1 },
  // The base: landing pads, and the smelter's bellows.
  { id: 'pads3', branch: 'Base', name: 'Third landing pad', effect: '+1 drone capacity at the base (3)', cost: { plates: 6 }, col: 3.5 },
  { id: 'pads4', branch: 'Base', name: 'Fourth landing pad', effect: '+1 drone capacity at the base (4)', cost: { ironBars: 5 }, requires: ['pads3'], col: 3 },
  { id: 'bellows', branch: 'Base', name: 'Steam bellows', effect: 'Smelters work 50% faster', cost: { plates: 6 }, requires: ['pads3'], col: 4 },
  // Engineering: girders, and cheaper struts.
  { id: 'girder1', branch: 'Engineering', name: 'Riveted girders', effect: 'Girders span up to 6m', cost: { plates: 8 }, col: 5.5 },
  { id: 'girder2', branch: 'Engineering', name: 'Lattice girders', effect: 'Girders span up to 8m', cost: { ironBars: 6 }, requires: ['girder1'], col: 5 },
  { id: 'pressed', branch: 'Engineering', name: 'Pressed struts', effect: 'Struts take 1 scrap instead of 2', cost: { plates: 6 }, requires: ['girder1'], col: 6 },
  // Vehicles: the bucket and the drill, and a strut arm that needs the pressed struts.
  { id: 'bucket1', branch: 'Vehicles', name: 'Deep bucket', effect: 'Vehicle buckets hold twice as much (80 cells)', cost: { plates: 8 }, col: 7.5 },
  { id: 'bucket2', branch: 'Vehicles', name: 'Riveted hopper', effect: 'Vehicle buckets double again (160 cells)', cost: { ironBars: 6 }, requires: ['bucket1'], col: 7 },
  { id: 'drill1', branch: 'Vehicles', name: 'Hardened bit', effect: 'Vehicles drill 50% faster', cost: { ironBars: 4 }, requires: ['bucket1'], col: 8 },
  { id: 'autostrut', branch: 'Vehicles', name: 'Strut-laying arm', effect: 'Vehicles brace a ceiling they dig past 90% of its safe span with a strut', cost: { ironBars: 8 }, requires: ['bucket2', 'pressed'], col: 7 },
  { id: 'drill2', branch: 'Vehicles', name: 'Titanium tricone', effect: 'Vehicles drill twice as fast', cost: { tiBars: 4 }, requires: ['drill1'], col: 8 },
];

/** A project's tier in the tree: 0 for a root, else one below its deepest prerequisite. */
export function techTier(t: Tech): number {
  return t.requires?.length ? 1 + Math.max(...t.requires.map((id) => techTier(TECHS.find((o) => o.id === id)!))) : 0;
}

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
};

/**
 * A vehicle depot: one per base, building one mining vehicle at a time. Its floor is a platform
 * `deck` high, standing on a foundation down to the lowest ground under it (which may vary by
 * `reach`). Each end gets a ramp to the ground there, if there is some within `climb` up or down:
 * at least `rampMin` long where there's room, at most `ramp`, as gentle as `slope` (rise over
 * run) if it can be and never steeper than `steepest`. Otherwise that end is fenced, `fence` high.
 */
export const DEPOT = {
  cost: { scrap: 6, plates: 4 } as Cost, width: 1.5, height: 1.1, deck: 0.15, reach: 0.75, fence: 0.3,
  ramp: 2.5, rampMin: 0.75, climb: 1.5, slope: 0.6, steepest: 1.1,
};

/** The wheeled mining vehicle: a drill on the front, a bucket on the back. */
export const VEHICLE = {
  cost: { plates: 8 } as Cost,
  /** What the bucket holds, in cells of rock: before research, then with each Vehicles bucket project. */
  bucket: [40, 80, 160],
  /** Drilling speed (density per second at hardness 1). */
  drillRate: 4,
  /** Top wheel speed (rad/s). */
  wheelSpeed: 14,
};
