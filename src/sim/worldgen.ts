import { CELL, CHUNK, EXPLORED_BIT, type Emit, H, Mat, SKY_ROWS, W, cellIndex, modelCells as S } from '../config';
import { makeNoise2, mulberry32 } from './rng';
import { SHOWROOM_BAYS, showroomRows } from '../game/tech';
import { Terrain } from './terrain';

/** Emitter position and radius are in cell units; rate is per GPU step (or target °C for heat). */
export interface EmitterDef { x: number; y: number; radius: number; type: Emit; rate: number }

/** Fluid channel indices: water, magma, oxygen, toxic gas. */
const WATER = 0, MAGMA = 1, OXYGEN = 2, TOXIC = 3;

/**
 * World features are planned once from the seed, then applied to each chunk as it is generated,
 * in plan order, so a chunk comes out the same no matter when or in what order it is built.
 */
type Feature =
  | { kind: 'ellipse'; ci: number; cj: number; rx: number; ry: number; shell?: Mat; fill?: number }
  /** Flatten a floor: solid rock below `floorJ`, open air for a few rows above it. */
  | { kind: 'floor'; i0: number; i1: number; j0: number; floorJ: number; openI0: number; openI1: number }
  /** Ore (or any rock) through a box, where noise clears `threshold`; `round`: only the ellipse inside it. */
  | { kind: 'ore'; i0: number; i1: number; j0: number; j1: number; threshold: number; mat: Mat; round?: boolean }
  /**
   * Open a flat-floored room (inclusive cell bounds) whose sides curve over into the roof with
   * radius `round` cells, lined with a granite shell `shell` cells thick.
   */
  | { kind: 'room'; i0: number; i1: number; j0: number; j1: number; round: number; shell: number; shellMat?: Mat }
  /** Tiers of open floor `tierRows` tall between bedrock shelves `shelfRows` thick, in a bedrock shell. */
  | { kind: 'gallery'; i0: number; i1: number; j0: number; j1: number; tierRows: number; shelfRows: number; shell: number };

export interface WorldLayout {
  seed: number;
  surfaceRow: number;
  startJ: number;
  /** Row of the start cavern's flat floor (first open row). */
  floorJ: number;
  depot: { x: number; y: number };
  carl: { x: number; y: number };
  strutCols: number[];
  /**
   * Fluid sources placed by world generation. None for now: every pocket holds a fixed amount
   * until the player excavates a fissure (see design.md), but the GPU still reads this list.
   */
  emitters: EmitterDef[];
  /** Centres of the fluid pockets (cell units), by fluid channel (0 water, 1 magma, 2 oxygen, 3 toxic). */
  pockets: { fluid: number; x: number; y: number }[];
  /** Centres of the iron and titanium deposits (world units), for hints and tests. */
  deposits: { mat: Mat; x: number; y: number }[];
  /** Height (world units) of the ground surface above the base, where the intro drill starts. */
  surfaceY: number;
  /**
   * The vehicle showroom's gallery (the 'vehicles' and 'turns' levels only): its tiers' floors
   * (world y, lowest first), its left wall, where the showroom's depot stands on the lowest tier, and the left edge and width
   * (world units) of its bays, one vehicle to a bay.
   */
  gallery?: { floors: number[]; wall: number; depot: number; x0: number; bayW: number; bays: number };
}

/** Background rock temperature by row: cool near the surface, hot near the bedrock. */
export function geotherm(j: number) {
  return 14 + (1 - j / H) * 70;
}

const wx = (i: number) => (i + 0.5) * CELL;

/** Cells round the base's floor with no stray copper in them: a little past its dig range. */
const COPPER_CLEAR = 48;

export class WorldGen {
  readonly layout: WorldLayout;
  private readonly features: (Feature & { box: [number, number, number, number] })[] = [];
  private readonly nA: (x: number, y: number, octaves?: number) => number;
  private readonly nB: (x: number, y: number) => number;
  private readonly nC: (x: number, y: number) => number;
  private readonly nD: (x: number, y: number) => number;
  /** First solid row over the debug level's cavern (0 otherwise), so its struts reach it. */
  private readonly roofJ: number;

  /**
   * `level` 'debug' builds the debug level's start: a bigger cavern with a flat roof (see Game's
   * debug setup). 'vehicles' adds the vehicle showroom: a gallery right of the start cavern with
   * a tier of sixteen bays for each row of designs (see showroomRows), cut in bedrock so its long roofs hold without struts. 'turns' adds
   * the turn demo's: two tiers of seven wide bays. 'lines' is the debug cavern, 5.5m tall.
   */
  constructor(seed = 1337, level: 'normal' | 'debug' | 'vehicles' | 'turns' | 'lines' = 'normal') {
    // The lines demo is the debug level's cavern, taller, for room to hang lines over the buildings.
    const debug = level === 'debug' || level === 'lines', roomH = level === 'lines' ? S(22) : S(12);
    const rand = mulberry32(seed);
    this.nA = makeNoise2(seed + 1); this.nB = makeNoise2(seed + 2); this.nC = makeNoise2(seed + 3); this.nD = makeNoise2(seed + 4);
    const surfaceRow = H - SKY_ROWS - 2;
    const i0 = W / 2;
    // The base drills its own shaft down to the start cavern (see Game's intro), 30m deep.
    const startJ = surfaceRow - 120;
    // What's laid out round the base and its buildings is in cells sized to the models (`S`: see
    // MODEL_SCALE), so they fit as they were built to; the rest of the world is the terrain's own.
    const floorJ = startJ - S(4);
    const terrJ = startJ + 1;
    const emitters: EmitterDef[] = [];
    const pockets: WorldLayout['pockets'] = [];
    const ellipse = (ci: number, cj: number, rx: number, ry: number, shell?: Mat, fill?: number) =>
      this.add({ kind: 'ellipse', ci, cj, rx, ry, shell, fill });

    // The start cavern: a flat floor from just past the furnace (with Carl at its left end) to just
    // past the strut right of the boiler. Right of that is the depot's site, soft dirt the player
    // levels (the tutorial's first job), roofed in granite so it holds once it's dug out.
    ellipse(i0 - 9, startJ, 22, S(7), Mat.Granite);
    this.add({ kind: 'floor', i0: i0 - 32, i1: i0 + 30, j0: startJ - S(9), floorJ, openI0: i0 - 29, openI1: i0 + 10 });
    this.add({ kind: 'ore', i0: i0 + 9, i1: i0 + 30, j0: floorJ + 7, j1: floorJ + 10, threshold: -1, mat: Mat.Granite });
    this.add({ kind: 'ore', i0: i0 + 11, i1: i0 + 27, j0: floorJ, j1: floorJ + 6, threshold: -1, mat: Mat.Dirt });
    // The one copper deposit near the base, in the depot's site: enough for the depot, the first
    // vehicle, the water arc and a few early projects (about 70 ore). The rest lies deeper.
    const deposits: WorldLayout['deposits'] = [];
    const lens = (mat: Mat, ci: number, cj: number, rx: number, ry: number, threshold: number) => {
      this.add({ kind: 'ore', i0: Math.floor(ci - rx), i1: Math.ceil(ci + rx), j0: Math.floor(cj - ry), j1: Math.ceil(cj + ry), threshold, mat, round: true });
      deposits.push({ mat, x: wx(ci), y: (cj + 0.5) * CELL });
    };
    lens(Mat.Copper, i0 + 19, floorJ + 3, 7, 3.2, 0.35);
    // The next copper is well below the base: getting at it (and back) takes ramps. K.O.I. points
    // the way to it once the water's flowing (see Game.scanHint).
    lens(Mat.Copper, i0 - 20, floorJ - 52, 10, 7, 0.38);
    // The debug level widens it to 17m, 3m tall over most of the floor, its ends rounded over.
    this.roofJ = debug ? floorJ + roomH : 0;
    // The lines demo's is too tall for struts, so it's cut in bedrock, which holds without them.
    const lines = level === 'lines';
    if (debug) this.add({ kind: 'room', i0: i0 - S(32), i1: i0 + S(36), j0: floorJ, j1: floorJ + roomH - 1, round: S(8), shell: 3, shellMat: lines ? Mat.Bedrock : undefined });
    // One iron vein at the edge of the starting dig range, so the first outpost can be paid for.
    const vein = (mat: Mat, ci: number, cj: number, w: number, h: number, threshold: number) => {
      this.add({ kind: 'ore', i0: Math.round(ci - w), i1: Math.round(ci + w), j0: Math.round(cj - h), j1: Math.round(cj + h), threshold, mat });
      deposits.push({ mat, x: wx(ci), y: (cj + 0.5) * CELL });
    };
    vein(Mat.Iron, i0 + 34, startJ - 17, 6, 5, 0.42);
    // A toxic pocket down to the left, and the first water: an aquifer with an ice rim off to the
    // right, the top of its water a little below the cavern's floor, out of the base's sight but a
    // short tunnel away.
    ellipse(i0 - S(38), terrJ - S(24), 8, 4, Mat.Granite, TOXIC);
    pockets.push({ fluid: TOXIC, x: i0 - S(38), y: terrJ - S(24) });
    ellipse(i0 + 60, floorJ - 8, 11, 6, Mat.Ice, WATER);
    pockets.push({ fluid: WATER, x: i0 + 60, y: floorJ - 8 });

    // The wider world: voids, ore veins, aquifers, gas pockets, and magma at depth.
    // Keep random features clear of the start and of the column the base drills down.
    const nearStart = (ci: number, cj: number, r: number) =>
      Math.hypot(ci - i0, cj - startJ) < r || (Math.abs(ci - i0) < S(28) && cj > startJ);
    const spot = (jLo: number, jHi: number, keepOut: number) => {
      for (;;) {
        const ci = 16 + rand() * (W - 32), cj = jLo + rand() * (jHi - jLo);
        if (!nearStart(ci, cj, keepOut)) return [ci, cj];
      }
    };
    // Higher-tier metal lies further out: copper below the base (so more of it means going down),
    // iron from 12m, titanium from 28m and deep.
    for (let n = 0; n < 16; n++) {
      const [ci, cj] = spot(40, floorJ - 16, 70);
      this.add({ kind: 'ore', i0: Math.round(ci - 8), i1: Math.round(ci + 8), j0: Math.round(cj - 10), j1: Math.round(cj + 10), threshold: 0.45, mat: Mat.Copper });
    }
    for (let n = 0; n < 14; n++) {
      const [ci, cj] = spot(60, surfaceRow - 30, 48);
      vein(Mat.Iron, ci, cj, 7, 9, 0.45);
    }
    for (let n = 0; n < 10; n++) {
      const [ci, cj] = spot(30, startJ - 40, 112);
      vein(Mat.Titanium, ci, cj, 6, 7, 0.5);
    }
    for (let n = 0; n < 110; n++) {
      const [ci, cj] = spot(30, surfaceRow - 16, 48);
      ellipse(ci, cj, 3 + rand() * 6, 2 + rand() * 3.5, Mat.Granite);
    }
    for (let n = 0; n < 7; n++) {
      const [ci, cj] = spot(200, surfaceRow - 60, 60);
      ellipse(ci, cj, 7 + rand() * 6, 4 + rand() * 3, Mat.Ice, WATER);
      pockets.push({ fluid: WATER, x: ci, y: cj });
    }
    for (let n = 0; n < 8; n++) {
      const [ci, cj] = spot(120, surfaceRow - 50, 60);
      ellipse(ci, cj, 5 + rand() * 5, 3 + rand() * 2, Mat.Granite, TOXIC);
      pockets.push({ fluid: TOXIC, x: ci, y: cj });
    }
    for (let n = 0; n < 12; n++) {
      const [ci, cj] = spot(18, 240, 0);
      ellipse(ci, cj, 8 + rand() * 14, 5 + rand() * 4, Mat.Granite, MAGMA);
      pockets.push({ fluid: MAGMA, x: ci, y: cj });
    }

    // The showroom (and the turn demo's gallery) goes in last, so nothing generated earlier pokes
    // into it. It starts just past the start cavern, so the showroom's depot at its left end (16
    // cells, with room for both ramps) is in the base's dig range. The turn demo's bays are wider,
    // for its vehicles to drive back and forth in.
    const gal = level === 'vehicles' ? { tiers: showroomRows().length, bays: SHOWROOM_BAYS, bayCells: S(10), depotCells: S(16) } : level === 'turns' ? { tiers: 2, bays: 7, bayCells: S(18), depotCells: 0 } : null;
    const tierRows = S(10), shelfRows = 2, gi0 = i0 + S(24);
    if (gal) {
      this.add({ kind: 'gallery', i0: gi0, i1: gi0 + gal.depotCells + gal.bays * gal.bayCells + S(7), j0: floorJ, j1: floorJ + gal.tiers * (tierRows + shelfRows) - shelfRows - 1, tierRows, shelfRows, shell: 3 });
    }

    this.layout = {
      seed, surfaceRow, startJ, floorJ,
      gallery: gal
        ? { floors: Array.from({ length: gal.tiers }, (_, t) => (floorJ + t * (tierRows + shelfRows)) * CELL),
          wall: gi0 * CELL, depot: (gi0 + S(8)) * CELL + 0.1, x0: (gi0 + gal.depotCells + S(4)) * CELL, bayW: gal.bayCells * CELL, bays: gal.bays }
        : undefined,
      depot: { x: wx(i0), y: floorJ * CELL },
      // Refined once the start chunks exist (see locate()).
      carl: { x: wx(i0 - 27), y: floorJ * CELL },
      // Set out with the base's wings (see WINGS) so the row along the floor is evenly spaced: one
      // left of the furnace, one between it and the stockpile racks, one between the boiler and the
      // depot's shed, and (in the debug cavern, where the depot's site is open) one past the shed.
      // Cells from the base's centre column: these line up with the wings, which are in world units.
      strutCols: (lines ? [] : debug ? [-34, -25, -15, 8, 23, 34] : [-25, -15, 8]).map((c) => i0 + c),
      emitters,
      pockets,
      deposits,
      surfaceY: (surfaceRow + Math.round((this.nA(i0 * 0.05, 3.7) - 0.5) * 5) + 1) * CELL,
    };
  }

  private add(f: Feature) {
    const pad = 5;
    const box: [number, number, number, number] = f.kind === 'ellipse'
      ? [f.ci - f.rx - pad, f.cj - f.ry - pad, f.ci + f.rx + pad, f.cj + f.ry + pad]
      : f.kind === 'floor' ? [f.i0, f.j0, f.i1, f.floorJ + 3]
      : f.kind === 'room' || f.kind === 'gallery' ? [f.i0 - f.shell, f.j0 - f.shell, f.i1 + f.shell, f.j1 + f.shell] : [f.i0, f.j0, f.i1, f.j1];
    this.features.push({ ...f, box });
  }

  /** Fill one chunk of the terrain, fluid and temperature arrays. */
  generate(ci: number, cj: number, t: Terrain, fluid: Float32Array, temp: Float32Array) {
    const I0 = ci * CHUNK, J0 = cj * CHUNK, I1 = I0 + CHUNK - 1, J1 = J0 + CHUNK - 1;
    const { nA, nB, nC, nD } = this;
    const { surfaceRow, startJ, floorJ } = this.layout;
    for (let j = J0; j <= J1; j++) {
      for (let i = I0; i <= I1; i++) {
        const k = cellIndex(i, j);
        fluid.fill(0, k * 4, k * 4 + 4);
        t.strut[k] = 0;
        const surf = surfaceRow + Math.round((nA(i * 0.05, 3.7) - 0.5) * 5);
        if (j > surf) { t.density[k] = 0; t.material[k] = Mat.Air; t.digMark[k] = EXPLORED_BIT; continue; }
        t.digMark[k] = 0;
        const depth = surf - j;
        t.density[k] = 1;
        const strata = nB(i * 0.04, j * 0.09);
        let m: Mat;
        if (depth < 18) m = Mat.Dirt;
        else if (depth < 60) m = strata > 0.55 ? Mat.Granite : Mat.Dirt;
        else m = strata < 0.3 ? Mat.Dirt : Mat.Granite;
        // Copper flecks only below the base, and none round it (its one deposit is planned, above):
        // more copper means going down for it.
        const ore = nC(i * 0.09, j * 0.09);
        if (j < floorJ - 8 && ore > 0.74 - Math.min(depth, 150) * 0.0006 && Math.hypot(i - W / 2, j - floorJ) > COPPER_CLEAR) m = Mat.Copper;
        const ice = nD(i * 0.07, j * 0.07);
        if (depth > 50 && depth < 400 && ice > 0.78) m = Mat.Ice;
        // Scrap lies in specks a cell or two across, scattered through old dumping grounds: a
        // broad field decides where they are, and the specks get denser towards its middle.
        if (depth > 4 && depth < 300) {
          const dump = nD(i * 0.035 + 90, j * 0.035 + 31);
          if (nA(i * 0.9 + 17, j * 0.9 + 5, 2) > 0.9 - Math.max(0, dump - 0.52) * 1.2) m = Mat.Junk;
        }
        if (j < 3 || i < 2 || i >= W - 2) m = Mat.Bedrock;
        t.material[k] = m;
      }
    }

    for (const f of this.features) {
      const [bi0, bj0, bi1, bj1] = f.box;
      if (bi1 < I0 || bi0 > I1 || bj1 < J0 || bj0 > J1) continue;
      const fi0 = Math.max(I0, Math.floor(bi0)), fi1 = Math.min(I1, Math.ceil(bi1));
      const fj0 = Math.max(J0, Math.floor(bj0)), fj1 = Math.min(J1, Math.ceil(bj1));
      for (let j = fj0; j <= fj1; j++) for (let i = fi0; i <= fi1; i++) {
        const k = cellIndex(i, j);
        if (t.material[k] === Mat.Bedrock) continue;
        if (f.kind === 'ellipse') {
          const wobble = (nA(i * 0.2, j * 0.2) - 0.5) * 0.25;
          const e = Math.hypot((i - f.ci) / f.rx, (j - f.cj) / f.ry) + wobble;
          const target = Math.min(1, Math.max(0, 0.5 + (e - 1) * Math.min(f.rx, f.ry) * 0.6));
          if (target < t.density[k]) t.density[k] = target;
          if (t.density[k] <= 0.5) {
            if (f.fill !== undefined) fluid[k * 4 + f.fill] = 1;
            if (t.density[k] === 0) t.material[k] = Mat.Air;
          } else if (f.shell !== undefined && e < 1 + 4 / Math.min(f.rx, f.ry)) {
            t.material[k] = f.shell;
          }
        } else if (f.kind === 'floor') {
          if (j < f.floorJ) { t.density[k] = 1; t.material[k] = Mat.Granite; fluid.fill(0, k * 4, k * 4 + 4); }
          else if (i >= f.openI0 && i <= f.openI1) { t.density[k] = 0; t.material[k] = Mat.Air; }
        } else if (f.kind === 'gallery') {
          const open = i >= f.i0 && i <= f.i1 && j >= f.j0 && j <= f.j1 && (j - f.j0) % (f.tierRows + f.shelfRows) < f.tierRows;
          t.density[k] = open ? 0 : 1;
          t.material[k] = open ? Mat.Air : Mat.Bedrock;
          fluid.fill(0, k * 4, k * 4 + 4);
        } else if (f.kind === 'room') {
          // Distance outside the room (cells; negative inside): a box whose top corners round over
          // with radius `round`, and solid below the floor so it stays flat. The curved ends get a
          // little wobble, like the default cavern's; the roof stays flat for the struts.
          const r = f.round, hw = (f.i1 - f.i0 + 1) / 2, cx = (f.i0 + f.i1 + 1) / 2;
          const qx = Math.abs(i + 0.5 - cx) - (hw - r), qy = j + 0.5 - (f.j1 + 1 - r);
          const wobble = qx > -2 ? (nA(i * 0.2, j * 0.2) - 0.5) * 0.8 : 0;
          const out = j < f.j0 ? 1 : (qx > 0 && qy > 0 ? Math.hypot(qx, qy) - r : Math.max(qx, qy) - r) + wobble;
          const target = Math.min(1, Math.max(0, 0.5 + out));
          if (target <= 0.5) {
            t.density[k] = target; fluid.fill(0, k * 4, k * 4 + 4);
            if (target === 0) t.material[k] = Mat.Air;
          } else if (out < f.shell) {
            t.density[k] = Math.max(t.density[k], target); t.material[k] = f.shellMat ?? Mat.Granite;
          }
        } else if (f.round && Math.hypot((i - (f.i0 + f.i1) / 2) / ((f.i1 - f.i0) / 2), (j - (f.j0 + f.j1) / 2) / ((f.j1 - f.j0) / 2)) > 1) {
          continue;
        } else if (t.density[k] > 0.5 && t.material[k] !== Mat.Ice && nC(i * 0.3 + f.mat * 17, j * 0.3) > f.threshold) {
          t.material[k] = f.mat;
        }
      }
    }

    for (let j = J0; j <= J1; j++) {
      for (let i = I0; i <= I1; i++) {
        const k = cellIndex(i, j);
        const open = t.density[k] <= 0.5;
        // Caves near the surface start breathable unless they hold toxic gas.
        if (open && j >= startJ - 8 && fluid[k * 4 + TOXIC] === 0) fluid[k * 4 + OXYGEN] = 1;
        temp[k] = fluid[k * 4 + MAGMA] > 0 ? 1100 : geotherm(j);
        if (open && this.layout.strutCols.includes(i) && j >= floorJ && j < Math.max(startJ + S(8), this.roofJ)) t.strut[k] = 1;
      }
    }
  }

  /** Settle positions that depend on the generated terrain, once the start chunks exist. */
  locate(t: Terrain) {
    const floorBelow = (i: number, j: number) => { while (j > 0 && t.isOpen(i, j - 1)) j--; return j; };
    const { startJ } = this.layout;
    const i0 = W / 2;
    this.layout.carl = { x: wx(i0 - 27), y: floorBelow(i0 - 27, startJ) * CELL };
  }
}
