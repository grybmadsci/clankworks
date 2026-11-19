import { CELL, MODEL_SCALE } from '../config';

type Vec = { x: number; y: number };

/** Drones only take dig orders within this distance of the base: 11m of terrain (see MODEL_SCALE). */
export const DIG_RADIUS = 11 / MODEL_SCALE;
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
 * boiler's left end, the furnace further left past them (and past the cavern's left strut, at
 * -3.25, which stands between the two), and the vehicle depot unfolding from the base's right (its
 * shed's centre, on a cell edge, so the shed runs from 2.125 to 4.125: clear of the strut at 1.75
 * right of the boiler, with another as far beyond it at 4.5).
 */
export const WINGS = { stockpile: -1.9, furnace: -3.95, depot: 3.125 };

export function digCenter(depot: Vec): Vec {
  return { x: depot.x, y: depot.y + 4 * CELL };
}

/** Where the base's drone sits when docked, for the base resting at `depot`. */
export function dockSlot(depot: Vec): Vec {
  return { x: depot.x + PAD_X, y: depot.y + HUB.h + 0.1 };
}
