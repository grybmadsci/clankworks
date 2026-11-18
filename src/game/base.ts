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
/**
 * The face's screen on the deck, left of the pad: its centre's x, its width as modelled, and its
 * top (for its speech bubble), from the base's floor centre; and how much bigger than modelled
 * it's drawn.
 */
export const FACE = { x: -0.38, w: 0.9, top: HUB.h + 0.52, scale: 1.25 };
/** Half the landing deck's width (see PadDeck). */
export const DECK_HALF = 0.95;
/** Where the pad is on the deck, from the base's centre: in the middle of the room right of the face. */
export const PAD_X = (FACE.x + (FACE.w * FACE.scale) / 2 + DECK_HALF) / 2;

/**
 * Where the base's wings stand, from its centre (world units): the stockpile racks against the
 * boiler's left end, the furnace further left past them (and past the cavern's left strut, which
 * stands between the two), and the vehicle depot unfolding from the base's right (its shed's
 * centre, on a cell edge, so the shed runs from 1.625 to 3.625: clear of the strut against the
 * boiler's right end, at 1.25, with another as far beyond it at 4).
 */
export const WINGS = { stockpile: -1.9, furnace: -3.45, depot: 2.625 };

export function digCenter(depot: Vec): Vec {
  return { x: depot.x, y: depot.y + 4 * CELL };
}

/** Where the base's drone sits when docked, for the base resting at `depot`. */
export function dockSlot(depot: Vec): Vec {
  return { x: depot.x + PAD_X, y: depot.y + HUB.h + 0.1 };
}
