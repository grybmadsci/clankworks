/**
 * Vehicle programs: what the HUD's breadboard edits and Game runs (see Game.updatePrograms). A
 * program is a little state machine. Each chip on the board is a state that does one thing (drive
 * to a beacon, dig toward one, unload at the depot, ...) and raises signals on its output pins
 * when something happens (arrived, the bin's full, ...). A jumper wire from a pin to a chip says
 * which state comes next. The interrupt rail along the top raises its own signals (stuck, cargo
 * full) whatever state is running, and wires from it jump to a handler, which can hand back to the
 * interrupted state with a Resume chip. Plain data, shared by the page and the worker.
 */

export type ChipKind = 'drive' | 'dig' | 'unload' | 'fill' | 'wait' | 'halt' | 'resume';
/** What a chip's pins (and the interrupt rail's) signal. */
export type Signal = 'arrived' | 'full' | 'empty' | 'dry' | 'timer' | 'stuck';

/**
 * A chip on the board: what it does, its setting (where to drive: a beacon's id, or `home` to its
 * depot; seconds; which way to dig, 1 right or -1 left, and at what aim, -1 down, 0 level or 1
 * up), and where it's plugged in.
 */
export interface Chip { id: number; kind: ChipKind; beacon?: number; home?: boolean; secs?: number; dir?: 1 | -1; aim?: -1 | 0 | 1; col: number; row: number }
/** A jumper wire from a chip's pin (or the interrupt rail's, chip 0) to the chip that runs next. */
export interface Jumper { from: number; pin: Signal; to: number }
export interface Program { chips: Chip[]; wires: Jumper[]; start: number | null }

export const EMPTY_PROGRAM: Program = { chips: [], wires: [], start: null };
/** The interrupt rail, as the chip id its wires come from. */
export const RAIL = 0;
/** The board: columns and rows of chip sockets. */
export const BOARD = { cols: 4, rows: 3 };

/**
 * The parts tray: each chip's name, what it does, its pins, and its setting. `needs` is what the
 * vehicle must carry for it to work: a drill, a bin or a tank.
 */
export const CHIPS: Record<ChipKind, { name: string; blurb: string; pins: Signal[]; setting?: 'beacon' | 'secs' | 'dig'; needs?: 'drill' | 'tank' }> = {
  drive: { name: 'Drive to', blurb: 'Drive along the floor to a beacon, or home onto its depot, forward or in reverse', pins: ['arrived'], setting: 'beacon' },
  dig: { name: 'Dig ahead', blurb: 'Face one way and drive on with the drill running, level or on a slope, until the bin fills', pins: ['full'], setting: 'dig', needs: 'drill' },
  unload: { name: 'Unload', blurb: 'On its depot: wait while the bin or tank empties', pins: ['empty'] },
  fill: { name: 'Fill tank', blurb: 'Lower the hose and fill the tank, until it is full or the hose runs dry', pins: ['full', 'dry'], needs: 'tank' },
  wait: { name: 'Wait', blurb: 'Hold still for a while', pins: ['timer'], setting: 'secs' },
  halt: { name: 'Halt', blurb: 'Stop the program, and have K.O.I. say so', pins: [] },
  resume: { name: 'Resume', blurb: 'Go back to whatever the interrupt broke off', pins: [] },
};
/** The interrupt rail's pins: raised whatever chip is running. */
export const RAIL_PINS: Signal[] = ['stuck', 'full'];
export const SIGNAL_NAMES: Record<Signal, string> = { arrived: 'Arrived', full: 'Full', empty: 'Empty', dry: 'Dry', timer: 'Time up', stuck: 'Stuck' };

/** A chip's label on the board, with its setting. `beacons` maps a beacon's id to its number. */
export function chipLabel(c: Chip, beacons: Map<number, number>) {
  const def = CHIPS[c.kind];
  if (def.setting === 'beacon') return `${def.name} ${c.home ? 'home' : c.beacon !== undefined && beacons.has(c.beacon) ? `B${beacons.get(c.beacon)}` : '—'}`;
  if (def.setting === 'secs') return `${def.name} ${c.secs ?? 5}s`;
  if (def.setting === 'dig') return `${def.name} ${(c.dir ?? 1) > 0 ? '→' : '←'} ${['down', 'level', 'up'][(c.aim ?? 0) + 1]}`;
  return def.name;
}

/** Why a program can't run as it is, if it can't. */
export function programError(p: Program, fit: { drill: boolean; tank: boolean }, beacons: Set<number>) {
  if (!p.chips.length) return 'The board is empty: plug in some chips from the tray';
  if (p.start === null || !p.chips.some((c) => c.id === p.start)) return 'Wire the Start interrupt to the chip to start on';
  for (const c of p.chips) {
    const def = CHIPS[c.kind];
    if (def.setting === 'beacon' && !c.home && (c.beacon === undefined || !beacons.has(c.beacon))) return `${def.name} needs a beacon (or home): place one with the Beacon tool (N)`;
    if (def.needs === 'drill' && !fit.drill) return `${def.name} needs a vehicle with a drill`;
    if (def.needs === 'tank' && !fit.tank) return `${def.name} needs a vehicle with a tank`;
  }
  return null;
}
