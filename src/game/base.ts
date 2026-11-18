import { CELL } from '../config';

type Vec = { x: number; y: number };

/** Drones only take dig orders within this distance (world units) of the base. */
export const DIG_RADIUS = 11;
/** The base's footprint: its width, and the height of its landing deck (drones dock just above). */
export const HUB = { w: 2.3, h: 1.035 };
/**
 * The main base keeps one drone, on the one landing pad on its deck (the face's screen takes the
 * rest of it). More drones need more pads: an outpost's, or a vehicle's drone bay.
 */
export const MAIN_PADS = 1;
/** Where the pad is on the deck, from the base's centre. */
export const PAD_X = 0.48;
/**
 * The face's screen on the deck, left of the pad: its centre's x and its top, from the base's floor
 * centre, and how much bigger than modelled it's drawn.
 */
export const FACE = { x: -0.36, top: HUB.h + 0.62, scale: 1.25 };

/**
 * Where the base's wings stand, from its centre (world units): the furnace unfolds from its left
 * side and the vehicle depot from its right (its shed's centre, on a cell edge, so the shed runs
 * from 1.375 to 3.375 and its ramp down to the start cavern's far end), and the stockpile racks
 * stand further left, past the cavern's left strut.
 */
export const WINGS = { furnace: -1.75, depot: 2.375, stockpile: -3.4 };

export function digCenter(depot: Vec): Vec {
  return { x: depot.x, y: depot.y + 4 * CELL };
}

/** Where the base's drone sits when docked, for the base resting at `depot`. */
export function dockSlot(depot: Vec): Vec {
  return { x: depot.x + PAD_X, y: depot.y + HUB.h + 0.1 };
}
