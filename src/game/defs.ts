// What the HUD shares with the game: tools, costs, alert kinds, the tutorial and the material key.
// Kept apart from Game.ts (only types come from there) so the page's main thread can use them
// without loading the simulation, which runs in a worker (see src/worker).
import type { Game } from './Game';

/** Brush radii (m) of the Dig and Level tools, and of Cancel. */
export const BRUSH = { dig: 0.7, cancel: 0.9 };

export type Tool = 'select' | 'info' | 'dig' | 'level' | 'cancel' | 'strut' | 'girder' | 'outpost' | 'scrap';
export type Overlay = 0 | 1 | 2 | 3 | 4;
export const COST = {
  strut: { scrap: 2 },
  /** The Furnace upgrade: the smelter unfolding from the base's left side. */
  smelter: { scrap: 8 },
  bot: { plates: 3 },
} as const;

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
    title: 'Welcome to Clankworks',
    text: 'Your base has dug in. Drones mine whatever rock you mark, and the base turns what they bring back into something useful. Take a quick look around first.',
    items: [
      { label: 'Pan the camera: drag with the right mouse button, or use WASD', done: (g, t) => !!t.view0 && Math.hypot(g.view.x - t.view0.x, g.view.y - t.view0.y) > 2 },
      { label: 'Zoom: scroll the mouse wheel', done: (g, t) => !!t.view0 && Math.abs(g.view.halfH / t.view0.halfH - 1) > 0.15 },
    ],
  },
  {
    title: 'Stockpiles',
    focus: '.topbar',
    text: 'Ore, scrap, plates and your drone count. The pallets on the racks left of the base fill up to match. The quota on the right is the long-term goal: 30 copper plates.',
    items: [{ label: 'Hover the inventory bar at the top of the screen', done: (_, t) => t.flags.has('hover:topbar') }],
  },
  {
    title: 'Orders and buildings',
    focus: '.tools',
    text: 'Orders tell drones what to do: Dig, Cancel, Scrap. Buildings cost resources: struts hold up ceilings, girders make floors. The Furnace and the Depot are upgrades that unfold from the base itself. Hover any button for details.',
    items: [
      { label: 'Pick the Dig tool (1)', done: (g) => g.tool === 'dig' },
      { label: 'Pick a building: Strut (3) or Girder (6)', done: (g) => g.tool === 'strut' || g.tool === 'girder' },
      { label: 'Go back to the Select cursor (right-click)', done: (g, t) => t.checked[0] && t.checked[1] && g.tool === 'select' },
    ],
  },
  {
    title: 'Layers',
    focus: '.layers',
    text: 'Switch how the world is drawn: heat, oxygen, structural stress, or the Material layer, which colour-codes rock so ore is easy to spot.',
    items: [
      { label: 'Show the Material layer', done: (g) => g.overlay === 4 },
      { label: 'Click a material in its key to hide or show it', done: (g) => g.materialMask !== 0b1111111110 },
      { label: 'Back to the Normal view', done: (g, t) => t.checked[0] && g.overlay === 0 },
    ],
  },
  {
    title: 'Mine some ore',
    objective: true,
    text: 'Copper ore is the rusty rock to the right of the base (the Material layer shows it in orange). Pick Dig and paint over it; your drone will mine it and bring it home.',
    items: [
      { label: 'Order a dig on copper ore', done: (_, t) => t.flags.has('order:copper') },
      { label: 'Deliver 5 ore', done: (g) => g.oreDelivered >= 5, progress: (g) => `${Math.min(5, g.oreDelivered).toFixed(1)} / 5` },
    ],
  },
  {
    title: 'Smelt plates',
    objective: true,
    text: 'Press Furnace (4) to deploy the furnace from the base\'s left side (it costs scrap). It turns each ore into a copper plate.',
    items: [
      { label: 'Deploy the furnace', done: (g) => g.smelters.length > 0 },
      { label: 'Make 3 plates', done: (g) => g.platesMade >= 3, progress: (g) => `${Math.min(3, g.platesMade)} / 3` },
    ],
  },
  {
    title: 'Deploy the depot',
    objective: true,
    text: 'The vehicle depot unfolds from the base\'s right side for 6 scrap and 4 plates. Press Depot (7), then click it to design a mining vehicle.',
    items: [
      { label: 'Have 4 plates', done: (g) => g.resources.plates >= 4, progress: (g) => `${Math.min(4, Math.floor(g.resources.plates))} / 4` },
      { label: 'Deploy the vehicle depot', done: (g) => g.depots.some((d) => d.wing) },
    ],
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
 * anything in a while.
 */
export type Mood = 'neutral' | 'happy' | 'elated' | 'puzzled' | 'worried' | 'alarmed' | 'sleepy';

/**
 * The displays the base's face (kaomoji acting out each mood) can be shown on: C cycles them,
 * ?face=n picks one. All but the first are wider than tall, to fit the longer faces.
 */
export const FACE_DISPLAYS = [
  { name: 'Porthole scope', blurb: 'A round green phosphor oscilloscope behind a riveted brass porthole.' },
  { name: 'Widescreen scope', blurb: 'A wide green phosphor tube in a long riveted iron box, knobs either side.' },
  { name: 'Fluorescent tube', blurb: 'A long glass vacuum-fluorescent tube on brass saddles, glowing cyan through its fine grid.' },
  { name: 'Amber marquee', blurb: 'A strip of amber dot-matrix bulbs in a riveted frame, chaser lights round the rim.' },
  { name: 'Amber terminal', blurb: 'A wide amber monochrome screen in a bakelite cabinet, with scanlines and a power lamp.' },
] as const;
