// What the HUD shares with the game: tools, costs, alert kinds, the tutorial and the material key.
// Kept apart from Game.ts (only types come from there) so the page's main thread can use them
// without loading the simulation, which runs in a worker (see src/worker).
import { MODEL_SCALE } from '../config';
import type { Game } from './Game';

/** Brush radii (world units) of the Dig and Level tools, and of Cancel: 0.7m and 0.9m of terrain. */
export const BRUSH = { dig: 0.7 / MODEL_SCALE, cancel: 0.9 / MODEL_SCALE };

export type Tool = 'select' | 'info' | 'dig' | 'level' | 'cancel' | 'strut' | 'girder' | 'outpost' | 'scrap' | 'pipe' | 'wire' | 'pump' | 'beacon' | 'ramp';
export type Overlay = 0 | 1 | 2 | 3 | 4;
export const COST = {
  strut: { scrap: 2 },
  /** The Furnace upgrade: the smelter unfolding left of the stockpile racks. */
  smelter: { scrap: 8 },
  bot: { plates: 3 },
} as const;
/** Copper plates per metre of pipe and of wire (see game/services.ts, which prices a run). */
export const LINE_COST = { pipe: 1, wire: 0.5 } as const;

/**
 * Alert categories the player can switch off in Settings. Switching one off silences its log
 * messages and sounds (and, for cave-ins, the alert banner); the game itself carries on the same.
 */
export const ALERTS = {
  caveIn: 'Cave-in warnings and collapses',
  structural: 'Near-collapse ceiling warnings',
  strut: 'Strut warnings',
  drones: 'Drone status (battery, losses, new drones)',
  chatter: 'Crew chatter (emotes)',
  hints: 'Invalid actions and hints',
} as const;
export type AlertKind = keyof typeof ALERTS;

/** Tutorial progress the checklist items look at. */
export interface TutorialState {
  step: number;
  skipped: boolean;
  /** Which of the current step's items have been ticked (they stay ticked). */
  checked: boolean[];
  /** The camera view when the step began, for the pan/zoom items. */
  view0: { x: number; y: number; halfH: number } | null;
  /** Things the player has done that the game doesn't otherwise keep, e.g. 'saw:base'. */
  flags: Set<string>;
  /** When every item was ticked; the step advances a moment later. */
  doneAt: number | null;
}

/** One checklist item: ticked by the game when `done` first holds, with optional live progress. */
export interface TutorialItem {
  label: string;
  done: (g: Game, t: TutorialState) => boolean;
  progress?: (g: Game) => string;
}

/**
 * One tutorial step. Tour steps point at a UI area (`focus`) and can be skipped; objectives are
 * marked `objective` and must be completed (no pointer lines, no skipping).
 */
export interface TutorialStep {
  title: string;
  text: string;
  /** CSS selector of the UI area to highlight. */
  focus?: string;
  objective?: boolean;
  items: TutorialItem[];
}

export const TUTORIAL: TutorialStep[] = [
  {
    title: 'Hello there',
    text: 'Hello! I\'m K.O.I., the Knowledge Operations Interface for this boiler house. And you\'re... the one wired into the quantum core. Nobody told me more than that. Let\'s have a look around first.',
    items: [
      { label: 'Pan the camera: drag with the right mouse button, or use WASD', done: (g, t) => !!t.view0 && Math.hypot(g.view.x - t.view0.x, g.view.y - t.view0.y) > 2 },
      { label: 'Zoom: scroll the mouse wheel', done: (g, t) => !!t.view0 && Math.abs(g.view.halfH / t.view0.halfH - 1) > 0.15 },
    ],
  },
  {
    title: 'Stockpiles',
    focus: '.topbar',
    text: 'Up top: our stock of ore, scrap, plates and drones (the pallets on the racks beside me fill up to match), and on the right, the boiler\'s water and power, and Management\'s quota: 30 copper plates.',
    items: [{ label: 'Hover the inventory bar at the top of the screen', done: (_, t) => t.flags.has('hover:topbar') }],
  },
  {
    title: 'Orders and buildings',
    focus: '.tools',
    text: 'Down here are your orders and buildings. Dig marks rock for our drone, struts hold up ceilings, girders make floors, and the furnace and depot unfold from me. Hover any button for details.',
    items: [
      { label: 'Pick the Dig tool (1)', done: (g) => g.tool === 'dig' },
      { label: 'Pick a building: Strut (3) or Girder (6)', done: (g) => g.tool === 'strut' || g.tool === 'girder' },
      { label: 'Go back to the Select cursor (right-click)', done: (g, t) => t.checked[0] && t.checked[1] && g.tool === 'select' },
    ],
  },
  {
    title: 'Layers',
    focus: '.layers',
    text: 'These layers show the world differently: heat, air, structural stress, and materials, which colour-codes the rock so ore is easy to spot.',
    items: [
      { label: 'Show the Material layer', done: (g) => g.overlay === 4 },
      { label: 'Click a material in its key to hide or show it', done: (g) => g.materialMask !== 0b1111111110 },
      { label: 'Back to the Normal view', done: (g, t) => t.checked[0] && g.overlay === 0 },
    ],
  },
  {
    title: 'Clear a site for the depot',
    objective: true,
    text: 'We\'ll want a vehicle depot on my right, but the rock\'s in the way. Pick Level (L) and paint over it, starting from the floor: our drone digs out everything above where you start, so the ground comes out flat. About 5m out from my side will do. There\'s copper in there too, the rusty rock, and it all comes home as ore.',
    items: [
      { label: 'Pick the Level tool (L)', done: (g) => g.tool === 'level' },
      { label: 'Level the ground right of the base for the depot', done: (g) => g.depotSiteClear },
      { label: 'Deliver 5 ore', done: (g) => g.oreDelivered >= 5, progress: (g) => `${Math.min(5, g.oreDelivered).toFixed(1)} / 5` },
    ],
  },
  {
    title: 'Smelt plates',
    objective: true,
    text: 'Now the furnace: press Furnace (4) and it unfolds left of the racks, for a little scrap. It turns each ore into a copper plate. Three, please!',
    items: [
      { label: 'Deploy the furnace', done: (g) => g.smelters.length > 0 },
      { label: 'Make 3 plates', done: (g) => g.platesMade >= 3, progress: (g) => `${Math.min(3, g.platesMade)} / 3` },
    ],
  },
  {
    title: 'Deploy the depot',
    objective: true,
    text: 'We\'ll need wheels. Save up 4 plates and press Depot (7): it unfolds from my right side onto the ground you levelled, for 6 scrap and 4 plates. Click it to design a mining vehicle.',
    items: [
      { label: 'Have 4 plates', done: (g) => g.resources.plates >= 4, progress: (g) => `${Math.min(4, Math.floor(g.resources.plates))} / 4` },
      { label: 'Deploy the vehicle depot', done: (g) => g.depots.some((d) => d.wing) },
    ],
  },
  // The water arc: find water, haul it home by hand, then pump and pipe it (see design.md).
  {
    title: 'Find water',
    objective: true,
    text: 'The boiler is drinking its reserve, and once it\'s dry the core alone can barely keep the lights on. We need water! My scans indicate there\'s some in this direction, go take a look! Build a vehicle and go exploring: water shows up blue.',
    items: [
      { label: 'Build a vehicle at the depot', done: (g) => g.vehicles.some((v) => v.depotId >= 0) },
      { label: 'Find water', done: (g) => g.foundWater },
    ],
  },
  {
    title: 'A water tank',
    objective: true,
    text: 'Found it! Now to carry it home. Research the Water tank (R), then park the vehicle on the depot and refit it with a tank. A tank vehicle has no drill, so cut your way to the water first.',
    items: [
      { label: 'Research the Water tank', done: (g) => g.researched.has('tank') },
      { label: 'Refit a vehicle with the tank', done: (g) => g.vehicles.some((v) => v.design.cargo === 'tank') },
    ],
  },
  {
    title: 'Haul water',
    objective: true,
    text: 'Back the tank up to the water and lower its hose (Space). Then bring it home: parked on the depot, it empties into the boiler. Every trip buys us time.',
    items: [
      { label: 'Haul 1,000 litres to the boiler', done: (g) => g.waterHauled >= 8, progress: (g) => `${Math.round(Math.min(8, g.waterHauled) * 125).toLocaleString()} / 1,000 L` },
    ],
  },
  {
    title: 'Pump and pipe',
    objective: true,
    text: 'Hauling by hand won\'t last. Hang a pump (0) over the water, run a pipe (8) from it to me, and a wire (9) from me to it for power. Then it fills the boiler by itself.',
    items: [
      { label: 'Hang a pump over the water', done: (g) => g.pumps.length > 0 },
      { label: 'Pipe and wire it to the base', done: (g) => g.pumps.some((p) => !['unpowered', 'no pipe', 'not to the boiler'].includes(p.status)) },
      { label: 'Pump 500 litres into the boiler', done: (g) => g.waterSupplied, progress: (g) => `${Math.round(Math.min(4, g.waterPumped) * 125)} / 500 L` },
    ],
  },
  {
    title: 'More copper',
    objective: true,
    text: 'Water on tap: lovely! But the copper by the depot won\'t last. My scans show a richer seam well below us, so take a vehicle down and find it. It\'s a long way down and a steep climb back, so you may need ramps (K) to get there and home again.',
    items: [{ label: 'Find copper below the base', done: (g) => g.foundCopper }],
  },
];

/** High-contrast pastels for the material layer, by material id (also used by the HUD key). */
export const MATERIAL_KEY = [
  { id: 1, name: 'Dirt', color: '#f2d79a' },
  { id: 2, name: 'Granite', color: '#9db8ff' },
  { id: 3, name: 'Copper ore', color: '#ff9a6b' },
  { id: 4, name: 'Ice', color: '#a6f2ff' },
  { id: 5, name: 'Bedrock', color: '#c9c9d6' },
  { id: 6, name: 'Rubble', color: '#e2a8ff' },
  { id: 7, name: 'Junk', color: '#b4f59a' },
  { id: 8, name: 'Iron ore', color: '#ff7a8a' },
  { id: 9, name: 'Titanium ore', color: '#f5f2a0' },
];

/**
 * How the base feels about what it's saying, which its face shows: 'sleepy' when it hasn't said
 * anything in a while, 'concerned' between lines while the boiler is dry.
 */
export type Mood = 'neutral' | 'happy' | 'elated' | 'puzzled' | 'worried' | 'concerned' | 'alarmed' | 'sleepy';
