// World dimensions and material table shared by the CPU simulation and the GPU kernels.

/** Cells across / up. The world is a vertical slice, taller than it is wide. */
export const W = 512;
export const H = 768;
export const CELLS = W * H;
/**
 * How much bigger every model (and everything sized to one: its physics, the base's layout, the
 * rock's spans) is than it was first built against the terrain. World units are the models'
 * units: a cell is 0.25m of terrain as drawn, but 0.25 / MODEL_SCALE world units, so the models
 * stand MODEL_SCALE times as tall against the rock. The camera sits that much closer, and the
 * terrain's shading reads its position scaled back up (see `TERRAIN_UV`), so the terrain looks the
 * same as before; readouts in metres measure the terrain (see `metres`).
 */
export const MODEL_SCALE = 1.2;
/** World units per cell. */
export const CELL = 0.25 / MODEL_SCALE;
/** World units to the terrain's metres (a cell is a quarter metre), for readouts. */
export const metres = (worldUnits: number) => worldUnits * MODEL_SCALE;
/** Cell counts sized to the models (around the base, a vehicle's bay): MODEL_SCALE as many. */
export const modelCells = (cells: number) => Math.round(cells * MODEL_SCALE);
/** Terrain shaders' noise reads world positions times this, so its features keep their size in cells. */
export const TERRAIN_UV = MODEL_SCALE;
/** Depth of the playable diorama slice (world units, along -Z). */
export const DEPTH = 2;
/**
 * The bay along the back wall where the buildings hang and the drones fly. Buildings are modelled
 * in bay coordinates (as if the slice were BAY deep) and pushed back by BAY_Z, which leaves a lane
 * in front of them, from the cutaway face back to BAY_Z, for the vehicles to drive along.
 */
export const BAY = 1.25;
export const BAY_Z = BAY - DEPTH;
/** World depths: where drones fly and machines stand, and the middle of the vehicles' lane. */
export const Z_ACTORS = BAY_Z - BAY * 0.45;
export const Z_LANE = -0.4;
/**
 * Streaming chunk size in cells. Chunks are generated, simulated, meshed, given colliders, saved
 * and reloaded as units; only chunks near the camera, the base and the drones are active.
 */
export const CHUNK = 32;
export const CHUNK_CELLS = CHUNK * CHUNK;
/** Chunks across / up. */
export const CW = W / CHUNK;
export const CH = H / CHUNK;
/** GPU slots for active chunks (each has its own slice of the terrain vertex buffer). */
export const MAX_ACTIVE = 128;
/** Rows at the top of the map that are open sky. */
export const SKY_ROWS = 10;

export const ISO = 0.5;

/**
 * Per-cell flags shared with the GPU (Terrain.digMark):
 * - bit 0: dig designation; bit 1: drones can currently get at it; bit 2: explored (fog of war)
 * - bits 3-7: structural stress, 0 (sound) to STRESS_MAX (at its limit)
 * - bits CRACK_SHIFT and up: 1 + the game time (tenths of a second) when the cell began
 *   cracking ahead of a cave-in, or 0 when it is sound
 */
export const DIG_BIT = 1;
export const REACH_BIT = 2;
export const EXPLORED_BIT = 4;
export const STRESS_SHIFT = 3;
export const STRESS_MAX = 31;
export const STRESS_MASK = STRESS_MAX << STRESS_SHIFT;
export const CRACK_SHIFT = 8;
/** Seconds between unsupported rock starting to crack and it falling. */
export const COLLAPSE_DELAY = 15;
/** Stress (fraction of a ceiling's safe span) at which the player gets a structural warning. */
export const STRESS_WARN = 0.8;

export const enum Mat {
  Air = 0,
  Dirt = 1,
  Granite = 2,
  Copper = 3,
  Ice = 4,
  Bedrock = 5,
  Rubble = 6,
  Junk = 7,
  Iron = 8,
  Titanium = 9,
}
export const MAT_COUNT = 10;

/** Stockpiled resources: three ores, what the smelter makes of them, and scrap. */
export type Resource = 'ore' | 'ironOre' | 'tiOre' | 'plates' | 'ironBars' | 'tiBars' | 'scrap';

export interface MaterialDef {
  name: string;
  /** Seconds of drilling per unit of density at the standard drill rate. */
  hardness: number;
  /** Max horizontal span (cells) a ceiling of this material can hold without support: scaled with
   * the models (see MODEL_SCALE), as the struts and the base's cavern are. */
  maxSpan: number;
  /** Resource yield per unit of density removed. */
  yields: Partial<Record<Resource, number>>;
}

export const MATERIALS: MaterialDef[] = [
  { name: 'air', hardness: 0, maxSpan: 999, yields: {} },
  { name: 'soft dirt', hardness: 0.6, maxSpan: modelCells(9), yields: { scrap: 0.02 } },
  { name: 'granite', hardness: 4.4, maxSpan: modelCells(26), yields: { scrap: 0.08 } },
  { name: 'copper ore', hardness: 3.0, maxSpan: modelCells(16), yields: { ore: 1 } },
  { name: 'ice', hardness: 1.0, maxSpan: modelCells(12), yields: {} },
  { name: 'bedrock', hardness: Infinity, maxSpan: 999, yields: {} },
  { name: 'rubble', hardness: 0.4, maxSpan: modelCells(4), yields: { scrap: 0.05 } },
  { name: 'fossilized junk', hardness: 0.9, maxSpan: modelCells(10), yields: { scrap: 1 } },
  { name: 'iron ore', hardness: 4.0, maxSpan: modelCells(20), yields: { ironOre: 1 } },
  { name: 'titanium ore', hardness: 7.0, maxSpan: modelCells(30), yields: { tiOre: 1 } },
];

/** Service-line bits (Terrain.service): a fluid pipe and an electrical wire can share a cell. */
export const SERVICE = { pipe: 1, wire: 2 } as const;
export type ServiceKind = keyof typeof SERVICE;
/**
 * Where the service lines run in the depth (world z): wires pinned flat to the rock of the back
 * wall, pipes on brackets just in front of them, both behind the struts (Z_STRUT) and the drones.
 */
export const Z_WIRE = -1.9;
export const Z_PIPE = -1.76;

/** Emitter types understood by the GPU fluid/thermal kernels. */
export const enum Emit {
  Oxygen = 0,
  Toxic = 1,
  Water = 2,
  Magma = 3,
  Heat = 4,
}
export const MAX_EMITTERS = 16;
/**
 * Fluid ports (pump intakes, vehicle hoses, later fissures): sources and sinks the player builds.
 * Each has a GPU slot whose flow the fluid step counts; slot 0 means none.
 */
export const MAX_PORTS = 256;
/** Fixed-point scale of the ports' GPU flow counters: one full cell of fluid. */
export const PORT_SCALE = 1 << 20;
/** GPU fluid steps per second of game time (see GpuSim's fixed-rate stepping). */
export const FLUID_STEPS_PER_SECOND = 120;
export const MAX_PARTICLES = 16384;
export const MAX_BURSTS = 32;

export const cellIndex = (i: number, j: number) => j * W + i;
export const chunkId = (ci: number, cj: number) => cj * CW + ci;
export const toCell = (v: number) => Math.floor(v / CELL);
export const cellCenter = (i: number) => (i + 0.5) * CELL;
