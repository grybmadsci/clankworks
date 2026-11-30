import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { CELL, COLLAPSE_DELAY, TERRAIN_UV, CRACK_SHIFT, DEPTH, DIG_BIT, EXPLORED_BIT, H, ISO, REACH_BIT, SKY_ROWS, STRESS_MAX, STRESS_SHIFT, W } from '../config';
import { enabled } from '../debug';
import { GpuSim } from '../gpu/GpuSim';
import { noise2 } from '../gpu/kernels';
import { quality } from './quality';
import { MATERIAL_KEY } from '../game/defs';
export { MATERIAL_KEY };
import { boundaryWarp, crackMask, rockSurface } from './rock';

type Node = any;
// TSL's TypeScript typings don't model swizzles on storage elements; keep the node graph untyped.
const {
  abs, cameraPosition, clamp, cos, cross, dFdx, dFdy, dot, float, floor, fract, fwidth, instanceIndex, int, length, max, min, mix, normalize,
  positionGeometry, pow, positionLocal, positionView, positionWorld, select, sign, sin, smoothstep, time, uint, uniform, uniformArray,
  varying, vec2, vec3, vertexIndex, Fn, Loop, screenUV, cameraNear, cameraFar, perspectiveDepthToViewZ, viewportDepthTexture,
} = TSL as any;
const noise = (p: Node) => noise2({ p });

/** Base albedo per material id: air, dirt, granite, copper, ice, bedrock, rubble, junk. */
const MATERIAL_COLORS = ['#000000', '#7a5236', '#6f6c6a', '#8a5a3a', '#9fc8dc', '#2b2a2e', '#6b5644', '#6a625c', '#7a3f2c', '#5a6478']
  .map((c) => new THREE.Color(c));
/** Particle colors: the materials, then spark, steam, flame (HDR values feed the bloom pass). */
/** Particle colours by kind: rock dust uses the material id, then sparks, steam and flame at 16-18. */
const PARTICLE_COLORS = [
  ...MATERIAL_COLORS, ...Array.from({ length: 16 - MATERIAL_COLORS.length }, () => new THREE.Color('#666666')),
  new THREE.Color(4, 2.2, 0.7), new THREE.Color(0.75, 0.78, 0.8), new THREE.Color(4, 1.4, 0.3),
];

export const overlayMode = uniform(0, 'int');
/** Materials shown by the material layer, one bit per material id. */
export const materialMask = uniform(0x3fe, 'uint');
const PASTELS = Array.from({ length: 10 }, (_, id) => new THREE.Color(MATERIAL_KEY.find((m) => m.id === id)?.color ?? '#000000'));
/**
 * The Dig, Level and Cancel brush under the cursor, which hatches the rock it would act on: within
 * `radius` of `center` and above `floor`. `mode` 0 none, 1 dig, 2 cancel.
 */
export const brush = {
  center: uniform(new THREE.Vector2()), radius: uniform(0), floor: uniform(-1e6),
  mode: uniform(0, 'int'), tint: uniform(new THREE.Color()),
};
/** Game clock (seconds), which crack start times in digMark are measured against. */
export const gameTime = uniform(0);
const surfaceY = (H - SKY_ROWS - 2) * CELL;

/** Storage-buffer index of the cell under a world position. */
function cellAt(p: Node) {
  const i = clamp(floor(p.x.div(CELL)), 0, W - 1);
  const j = clamp(floor(p.y.div(CELL)), 0, H - 1);
  return uint(j.mul(W).add(i));
}

/** Mean albedo per material for the low tier (linear; matches rockSurface's averages). */
const LOW_COLORS = [[0, 0, 0], [0.2, 0.12, 0.065], [0.16, 0.155, 0.15], [0.2, 0.1, 0.05], [0.5, 0.7, 0.8],
  [0.035, 0.033, 0.04], [0.22, 0.18, 0.14], [0.2, 0.17, 0.15], [0.2, 0.06, 0.03], [0.07, 0.08, 0.1]].map(([r, g, b]) => new THREE.Color(r, g, b));

/** Rock albedo (xyz) and bump height (w). The low tier swaps the 3D shading for two octaves of 2D noise. */
function rock(p: Node, mat: Node) {
  if (!quality.low) return rockSurface({ p, mat });
  const n = noise(p.xy.mul(2.3)).mul(0.65).add(noise(p.xy.mul(9.1)).mul(0.35));
  return TSL.vec4(uniformArray(LOW_COLORS, 'color').element(int(mat)).mul(n.mul(0.25).add(1)), 0);
}

function warpOffset(p: Node) {
  if (!quality.low) return boundaryWarp({ p });
  return vec2(noise(p.xy.mul(3)), noise(p.xy.mul(3).add(11.3))).mul(0.5);
}

/**
 * Perturbs the flat face normal by a procedural height field (world units), using screen-space
 * derivatives so no tangent frame or UVs are needed.
 */
function bumpNormal(height: Node) {
  const pv = positionView;
  const sx = dFdx(pv), sy = dFdy(pv);
  const n0 = normalize(cross(sx, sy));
  const n = select(dot(n0, pv).greaterThan(0), n0.negate(), n0);
  const r1 = cross(sy, n), r2 = cross(n, sx);
  const det = dot(sx, r1);
  const grad = r1.mul(dFdx(height)).add(r2.mul(dFdy(height))).mul(sign(det));
  return normalize(n.mul(abs(det)).sub(grad));
}

/**
 * Fog of war: 1 where explored, 0 in unexplored rock. Explored flags are blended bilinearly
 * between cell centres and the lookup point drifts with slow noise, so the edge reads as
 * wisps of haze rather than cell squares.
 */
function explored(gpu: GpuSim, p: Node) {
  const marks = gpu.digMark.ro();
  const drift = vec2(noise(p.xy.mul(0.9 * TERRAIN_UV).add(time.mul(0.05))), noise(p.xy.mul(0.9 * TERRAIN_UV).add(vec2(7.1, time.mul(0.04))))).mul(0.6 / TERRAIN_UV);
  const q = p.xy.add(drift);
  const fx = q.x.div(CELL).sub(0.5), fy = q.y.div(CELL).sub(0.5);
  const i = clamp(floor(fx), 0, W - 2), j = clamp(floor(fy), 0, H - 2);
  const tx = clamp(fx.sub(i), 0, 1), ty = clamp(fy.sub(j), 0, 1);
  const at = (di: number, dj: number) =>
    select(marks.element(uint(j.add(dj).mul(W).add(i.add(di)))).bitAnd(uint(EXPLORED_BIT)).greaterThan(uint(0)), float(1), float(0));
  return smoothstep(0.05, 0.95, mix(mix(at(0, 0), at(1, 0), tx), mix(at(0, 1), at(1, 1), tx), ty));
}

/**
 * The point on the cutaway face (z = 0) in line with `p` from the camera. Surfaces deep in the slice
 * (the water's lid, the back wall) look up the fog there, so its edge lands at the same place on
 * screen at every depth: looked up at their own x and y, the perspective spreads it into one
 * edge per depth, and the water's edge with it, worst toward the screen's sides.
 */
function onFace(p: Node) {
  const c = cameraPosition;
  return c.xy.add(p.xy.sub(c.xy).mul(c.z.div(c.z.sub(p.z))));
}

/** Near-black for unexplored rock, with a faint cold haze glowing along the fog's edge. */
const FOG = vec3(0.004, 0.005, 0.007);
function fogHaze(p: Node, vis: Node) {
  return vec3(0.008, 0.01, 0.013).mul(vis.mul(vis.oneMinus()).mul(4)).mul(noise(p.xy.mul(1.4).add(time.mul(0.1))).mul(0.5).add(0.6));
}

/** 0 → 1 over the warning period of a cell that is cracking ahead of a cave-in; 0 when sound. */
function crackProgress(mark: Node) {
  const start = mark.shiftRight(uint(CRACK_SHIFT));
  const elapsed = gameTime.mul(10).sub(float(start).sub(1)).div(COLLAPSE_DELAY * 10);
  return select(start.greaterThan(uint(0)), clamp(elapsed, 0, 1), float(0));
}

export function terrainMaterial(gpu: GpuSim) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
  m.flatShading = true;
  const slot = gpu.meshPos.ro().element(vertexIndex);
  m.positionNode = slot.xyz;
  const code = varying(slot.w).add(0.5).floor();
  if (!enabled('meshfx')) { m.colorNode = vec3(0.5, 0.4, 0.3); return m; }
  // Cracking rock trembles harder as its deadline approaches. Shared vertices sit in the same
  // cell, so neighbouring polygons move together and the surface never tears.
  const vpr = crackProgress(gpu.digMark.ro().element(cellAt(slot.xyz)));
  m.positionNode = slot.xyz.add(vec3(sin(time.mul(61).add(slot.x.mul(13))), sin(time.mul(47).add(slot.y.mul(17))), 0).mul(vpr.mul(vpr).mul(0.02)));

  // `p` finds cells; `q`, the position in the terrain's own scale, drives its patterns (see TERRAIN_UV).
  const p = positionWorld, q = p.mul(TERRAIN_UV);
  const isWall = code.greaterThanEqual(16);
  const own = select(isWall, code.sub(16), code);
  // Look the material up through a noisy offset so boundaries between rock types meander
  // instead of following the cell grid. Offsets that land in open air keep the cell's own material.
  const k = cellAt(p);
  const kw = cellAt(p.xy.add(warpOffset(q).mul(CELL * 1.4)));
  const warped = gpu.mat.ro().element(kw);
  const mid = select(warped.equal(0), uint(own), warped);
  const mark = gpu.digMark.ro().element(select(warped.equal(0), k, kw));
  const surf = rock(q, mid);
  let col: Node = surf.xyz;

  // Cutaway face shows faint sediment bedding; walls recede into shadow.
  const bedding = sin(q.y.mul(2.3).add(noise(q.xy.mul(0.4)).mul(3))).mul(0.5).add(0.5);
  col = select(isWall, col.mul(mix(1, 0.5, clamp(p.z.negate().div(DEPTH), 0, 1))), col.mul(mix(0.93, 1.05, bedding)));
  // Deeper is darker.
  col = col.mul(mix(0.55, 1, smoothstep(0, surfaceY, p.y)));
  // Light through the water's surface plays over the rock under it.
  if (!quality.low) col = col.mul(caustics(gpu, p).mul(0.8).add(1));

  // Dig orders: fine diagonal hatching, amber where drones can get at it, red where they can't
  // yet. fwidth keeps the lines anti-aliased and fades them to a flat tint when zoomed out.
  const u = q.x.add(q.y).mul(11);
  const hatch = smoothstep(float(0.35).sub(fwidth(u)), fwidth(u).add(0.35), abs(u.fract().sub(0.5)));
  const reachable = mark.bitAnd(uint(REACH_BIT)).greaterThan(uint(0));
  const orderTint = select(reachable, vec3(1.0, 0.72, 0.1), vec3(0.95, 0.12, 0.08));
  const ordered = mark.bitAnd(uint(DIG_BIT)).greaterThan(uint(0)).and(isWall.not());
  col = select(ordered, mix(col, orderTint, hatch.mul(0.6).add(0.12)), col);

  // The brush: bolder hatching the other way, creeping along, on every surface it would dig
  // (the cutaway and the cave walls through the depth), or on the orders Cancel would erase.
  const inBrush = length(p.xy.sub(brush.center)).lessThanEqual(brush.radius).and(p.y.greaterThanEqual(brush.floor));
  const target = select(brush.mode.equal(2), ordered, isWall.or(gpu.mat.ro().element(k).notEqual(uint(5))));
  const bu = q.x.sub(q.y).add(q.z).mul(9).add(time.mul(0.8));
  const bhatch = smoothstep(float(0.4).sub(fwidth(bu)), fwidth(bu).add(0.4), abs(bu.fract().sub(0.5)));
  const brushed = select(brush.mode.greaterThan(0).and(inBrush).and(target), bhatch.mul(0.55).add(0.06), float(0));
  col = mix(col, brush.tint, brushed.mul(0.5));

  // Rock about to cave in pales with dust, then splits along dark fractures that glow faintly.
  // Visible from the first second: a clear set of fractures and a dust pall that both grow.
  const pr = crackProgress(mark);
  const cracking = select(mark.shiftRight(uint(CRACK_SHIFT)).greaterThan(uint(0)), float(1), float(0));
  const crack = quality.low
    ? select(pr.greaterThan(0), float(1).sub(smoothstep(0, mix(0.04, 0.12, pr), abs(noise(q.xy.mul(3))))), float(0))
    : crackMask({ p: q, progress: max(pr, 0.001).mul(cracking) });
  col = mix(col, col.mul(1.6).add(0.04), cracking.mul(pr.mul(0.25).add(0.15)));
  col = col.mul(crack.mul(-0.85).add(1));
  // Cracking rock always shows through the fog.
  const vis = max(explored(gpu, p), cracking);
  m.colorNode = mix(FOG, col, vis);
  // Bump heights are in the terrain's scale too, so its relief is as steep as before.
  if (!quality.low) m.normalNode = bumpNormal(surf.w.sub(crack.mul(0.012)).div(TERRAIN_UV));
  // Ice, copper flecks and scrap metal catch the light a little.
  m.roughnessNode = select(mid.equal(4), float(0.35), select(mid.equal(3).or(mid.equal(7)), float(0.6), float(0.92)));

  const T = gpu.temp[0].ro().element(k);
  const pulse = sin(time.mul(pr.mul(12).add(3))).mul(0.45).add(0.55).mul(pr.mul(0.6).add(0.4)).mul(cracking);
  m.emissiveNode = vec3(1.0, 0.3, 0.06).mul(smoothstep(160, 900, T).mul(2.2))
    .add(vec3(1.0, 0.32, 0.05).mul(crack.mul(pulse).mul(0.9)))
    .add(vec3(0.35, 0.04, 0).mul(pulse.mul(0.5)))
    .mul(vis).add(fogHaze(q, vis))
    // Lit by the brush itself, so it reads in the dark (on walls only where they've been seen).
    .add(brush.tint.mul(brushed.mul(0.3)).mul(select(isWall, vis, float(1))));
  return m;
}

function fluidAt(gpu: GpuSim, p: Node) {
  // Bilinear sample between cell centers.
  const buf = liquidBufs(gpu).fluid;
  const fx = p.x.div(CELL).sub(0.5), fy = p.y.div(CELL).sub(0.5);
  const i = clamp(floor(fx), 0, W - 2), j = clamp(floor(fy), 0, H - 2);
  const tx = clamp(fx.sub(i), 0, 1), ty = clamp(fy.sub(j), 0, 1);
  const at = (di: number, dj: number) => buf.element(uint(j.add(dj).mul(W).add(i.add(di))));
  return mix(mix(at(0, 0), at(1, 0), tx), mix(at(0, 1), at(1, 1), tx), ty);
}

/**
 * Sunlit-pool caustics on rock under water: two ridged noise networks drifting past each other.
 * Floors and the back wall take them on (x, y + z), so the same pattern runs up the back wall and
 * along the floor; the cutaway face (facing the camera, at the front) takes none, being the cut
 * through the rock rather than a surface the light reaches; walls facing sideways take (x + z, y), since x doesn't change
 * across them and (x, y + z) would draw parallel streaks there. They're fainter on those walls.
 * 0 out of the water, measured against the level the water is drawn at (liquidAt), so they stop
 * at its surface; a film too thin to focus light shows none. Scales albedo, so it only shows where lit.
 */
function caustics(gpu: GpuSim, p: Node) {
  const n = abs(normalize(cross(dFdx(p), dFdy(p))));
  const side = smoothstep(0.55, 0.8, n.x);
  const q = p.mul(TERRAIN_UV), t = time.mul(0.3);
  const uv = mix(vec2(q.x, q.y.add(q.z)), vec2(q.x.add(q.z), q.y), side).mul(2.4);
  const r1 = float(1).sub(abs(noise(uv.add(vec2(t, t.mul(0.6))))));
  const r2 = float(1).sub(abs(noise(uv.mul(1.37).add(vec2(t.mul(-0.7), t.mul(0.45)).add(5.2)))));
  const c = pow(r1, 12).add(pow(r2, 12).mul(0.7));
  const w = liquidAt(gpu, p.x, p.y, float(CELL * 0.05), false);
  const f = mix(w.a.f, w.b.f, w.tx);
  const water = f.x.div(max(f.x.add(f.y), 1e-4));
  const under = smoothstep(CELL * 0.05, CELL * 0.35, w.top.sub(p.y)).mul(max(w.a.wet, w.b.wet)).mul(water);
  const face = smoothstep(0.55, 0.8, n.z).mul(smoothstep(-DEPTH * 0.3, -DEPTH * 0.1, p.z));
  return c.mul(under).mul(mix(1, 0.4, side)).mul(float(1).sub(face));
}

/**
 * Liquid (water and magma) in cell (i, j), as a level rather than a haze: it fills the cell from
 * its floor up by its share of the cell. The floor is where the rock below meets the open cell as
 * the mesher draws it (density crossing ISO between the two cell centres), so a film sits on the
 * floor you see. `full`: liquid stands in the cell above as well, so this one is under water.
 * `px` is a pixel's height in world units: a film is never drawn thinner than a pixel and a half.
 * Only liquid resting on something (the floor, or a full cell of liquid) has a level: what's still
 * falling is `loose`, drawn as a soft haze instead, or every trickle would draw a line per row.
 */
/**
 * One read-only node per buffer for the liquid lookups: each `ro()` is a binding of its own, and a
 * fragment shader may have only 8 storage buffers.
 */
const shared = new WeakMap<GpuSim, { fluid: Node; solid: Node }>();
function liquidBufs(gpu: GpuSim) {
  let b = shared.get(gpu);
  if (!b) shared.set(gpu, b = { fluid: gpu.fluid[0].ro(), solid: gpu.solid.ro() });
  return b;
}

function liquidCell(gpu: GpuSim, i: Node, j: Node, px: Node) {
  const { fluid: fl, solid } = liquidBufs(gpu);
  const at = (b: Node, dj: number) => b.element(uint(j.add(dj).mul(W).add(i)));
  const f = at(fl, 0), up = at(fl, 1), down = at(fl, -1), dB = at(solid, -1), dC = at(solid, 0), dU = at(solid, 1);
  const liq = f.x.add(f.y), cellY = j.mul(CELL), rock = dC.greaterThan(ISO);
  const onRock = dB.greaterThan(ISO).and(dC.lessThanEqual(ISO));
  const floorY = select(onRock, j.sub(0.5).add(dB.sub(ISO).div(max(dB.sub(dC), 1e-4))).mul(CELL), cellY);
  // Filled up to a rock ceiling (an overhang under water), it's as full as a cell with liquid over
  // it: no open surface, so no shine or ripple along the overhang's underside.
  const capped = dU.greaterThan(ISO).and(liq.greaterThan(0.9)).and(rock.not());
  const full = up.x.add(up.y).greaterThan(0.02).or(capped);
  // The simulation fills a cell from its bottom: where the floor drawn rises into the cell (a
  // slope), the level is still counted from the bottom, so it lines up with the next column's
  // rather than standing up the slope. What's under the drawn floor is behind the rock.
  const level = min(min(floorY, cellY).add(liq.mul(CELL)), cellY.add(CELL));
  const resting = dB.greaterThan(ISO).or(down.x.add(down.y).greaterThan(0.9)).or(full);
  // Dry (or still falling), the level sits just under the floor, so nothing shows even at the
  // edge's half-pixel blend, while a wet neighbour's level still tapers down to it. With no floor
  // (over a drop) it's a cell lower, so the wet neighbour's edge falls away instead of reaching
  // out over the drop.
  const dry = select(onRock, floorY.sub(px.mul(2)), cellY.sub(CELL));
  const film = select(liq.greaterThan(0.01), max(level, min(floorY, level.add(CELL * 0.1)).add(px.mul(1.5))), dry);
  return {
    // Capped, the level runs on up into the rock, past where the ceiling is drawn (at most half
    // a cell up), so no gap opens between the water and a rough ceiling (see liquidAt).
    f, top: select(resting, select(full, cellY.add(select(capped, CELL * 1.5, CELL)), film), dry), full: select(full, float(1), float(0)), rock,
    loose: select(resting, float(0), smoothstep(0.03, 0.35, liq).mul(0.45)),
    /** The liquid's open surface is in this cell: it rests here with nothing above it. */
    surface: resting.and(full.not()).and(liq.greaterThan(0.01)).and(rock.not()),
    /** 1 where liquid stands in this cell (at rest, or with more above). */
    wet: select(resting.and(liq.greaterThan(0.01).or(full)).and(rock.not()), float(1), float(0)),
  };
}

/**
 * Liquid round world point (x, y): the levels in the two columns either side, interpolated across
 * between their centres so a surface runs smoothly and a puddle's edge tapers down to the floor.
 * Against a wall a column carries its neighbour's level rather than dropping into the rock. A point
 * on a floor can lie in the rock cell under the open one whose floor it is: that's looked up a row
 * higher, and one in the rock of a ceiling liquid fills up to, a row lower. `cover` is 1 under the surface, 0 above, blended over `px`; `ripple` adds the surface's.
 */
function liquidAt(gpu: GpuSim, x: Node, y: Node, px: Node, ripple = true) {
  const { solid } = liquidBufs(gpu);
  const fx = x.div(CELL).sub(0.5);
  const i0 = clamp(floor(fx), 0, W - 2), tx = clamp(fx.sub(i0), 0, 1);
  const j0 = clamp(floor(y.div(CELL)), 1, H - 6);
  const rockAt = (i: Node) => solid.element(uint(j0.mul(W).add(i))).greaterThan(ISO);
  // Or, under a ceiling that liquid fills up to, the point lies in the rock cell over the full one
  // whose ceiling it is: that's looked up a row lower.
  const { fluid: fl } = liquidBufs(gpu);
  const fullAt = (i: Node) => { const v = fl.element(uint(j0.sub(1).mul(W).add(i))); return v.x.add(v.y).greaterThan(0.9); };
  const j = select(rockAt(i0).and(rockAt(i0.add(1))), select(fullAt(i0).or(fullAt(i0.add(1))), j0.sub(1), j0.add(1)), j0);
  const a = liquidCell(gpu, i0, j, px), b = liquidCell(gpu, i0.add(1), j, px);
  const topA = select(a.rock, b.top, a.top), topB = select(b.rock, a.top, b.top);
  // Its neighbour's flag too, or water against a wall would read as open at the top of each row.
  const open = float(1).sub(mix(select(a.rock, b.full, a.full), select(b.rock, a.full, b.full), tx));
  let top = mix(topA, topB, tx);
  if (ripple) top = top.add(surfaceRipple(x).mul(open));
  // Only where one of the two columns holds standing liquid: a dry pair's levels sit just under
  // the floor, which can still be above the bottom of a cell the floor rises into.
  const cover = clamp(top.sub(y).div(px).add(0.5), 0, 1).mul(max(a.wet, b.wet));
  return { a, b, i0, j, tx, top, open, cover };
}

/**
 * How far below the surface (x, y) is: down from the level in its own cell, plus the liquid above
 * it up to the surface (the first cell less than half full), interpolated between the two columns
 * like the level (a wall's column takes its neighbour's), so it doesn't step from one column to
 * the next beside an overhang. Looked up four cells high and held there, deeper: a cap that
 * isn't continuous draws a line across the water where a part-full surface cell drops out of reach.
 */
function liquidDepth(gpu: GpuSim, w: ReturnType<typeof liquidAt>, y: Node) {
  const fl = liquidBufs(gpu).fluid, N = 4;
  const column = (i: Node) => {
    let s: Node = float(0), run: Node = float(1);
    for (let k = 1; k <= N; k++) {
      // Rock over it counts as deep as liquid: under an overhang it's as dark as further out.
      const at = uint(w.j.add(k).mul(W).add(i)), v = fl.element(at);
      const liq = select(liquidBufs(gpu).solid.element(at).greaterThan(ISO), float(1), min(v.x.add(v.y), 1));
      s = s.add(liq.mul(run));
      run = run.mul(TSL.step(0.5, liq));
    }
    return s;
  };
  const hA = column(w.i0), hB = column(w.i0.add(1));
  const above = mix(select(w.a.rock, hB, hA), select(w.b.rock, hA, hB), w.tx);
  return min(max(min(w.top, w.j.add(1).mul(CELL)).sub(y), 0).add(above.mul(CELL)), N * CELL);
}

/** A slow ripple along an open surface at x: the same for the slice and the lid, so they meet. */
function surfaceRipple(x: Node) {
  return noise(vec2(x.mul(TERRAIN_UV * 4).add(time.mul(0.7)), time.mul(0.3))).mul(0.006);
}

/** Where the fluid runs in depth: the front slice, and the back wall the lid runs back to (see Fluids). */
export const FLUID_Z = { front: -DEPTH * 0.015, back: -DEPTH * 0.995 };

/** The lid's grid of quads round the camera, in cells, and the cell at its lower left (set each frame). */
export const LID = { cols: 320, rows: 144 };
export const lidOrigin = uniform(new THREE.Vector2());

/**
 * The open surface of standing liquid, seen from above: the camera looks a little down into the
 * diorama, and the fluid slice draws only the water's front edge. One quad per column boundary
 * round the camera (LID), from the slice back to the back wall at the level the slice draws there,
 * fills in the surface; quads with no surface in their row fold away to nothing.
 */
export function waterLidMaterial(gpu: GpuSim) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const n = float(instanceIndex);
  const gy = floor(n.div(LID.cols)), gx = n.sub(gy.mul(LID.cols));
  const i0 = clamp(lidOrigin.x.add(gx), 0, W - 2), j = clamp(lidOrigin.y.add(gy), 1, H - 4);
  // A film lies a few millimetres proud of the floor, clear of it in depth.
  const a = liquidCell(gpu, i0, j, float(0.004)), b = liquidCell(gpu, i0.add(1), j, float(0.004));
  const topA = select(a.rock, b.top, a.top), topB = select(b.rock, a.top, b.top);
  const show = a.surface.or(b.surface).and(a.rock.and(b.rock).not());
  const u = positionGeometry.x, v = positionGeometry.z;
  const x = i0.add(0.5).add(u).mul(CELL);
  const open = float(1).sub(mix(select(a.rock, b.full, a.full), select(b.rock, a.full, b.full), u));
  const y = mix(topA, topB, u).add(surfaceRipple(x).mul(open));
  m.positionNode = select(show, vec3(x, y, mix(FLUID_Z.front, FLUID_Z.back, v)), vec3(0, -1e4, 0));
  const f = mix(a.f, b.f, u);
  const molten = varying(f.y.div(max(f.x.add(f.y), 1e-4)));
  // A water surface reflects by the angle it's seen at (Fresnel): looked down into it's all but
  // clear, and toward a glancing view it mirrors the dark cave, with paler streaks where it
  // catches the light. Over a film that reads as wet rock: darker and glossy.
  const p = positionWorld, q = p.mul(TERRAIN_UV);
  const glance = pow(float(1).sub(abs(normalize(cameraPosition.sub(p)).y)), 4);
  const streak = noise(vec2(q.x.mul(1.5).add(time.mul(0.15)), q.z.mul(9))).mul(0.5).add(0.5);
  const sheen = mix(vec3(0.012, 0.016, 0.02), vec3(0.2, 0.24, 0.26), pow(streak, 3).mul(0.6).add(glance.mul(0.4)));
  const lava = noise(vec2(q.x.mul(3).add(time.mul(0.2)), q.z.mul(3).sub(time.mul(0.3))));
  const magma = mix(vec3(2.5, 0.6, 0.08), vec3(5, 2.2, 0.4), lava.mul(0.5).add(0.5));
  m.colorNode = mix(sheen, magma, molten);
  m.opacityNode = mix(mix(float(0.1), float(0.5), glance).add(pow(streak, 3).mul(0.1)), float(0.95), molten).mul(explored(gpu, onFace(p)));
  return m;
}

/**
 * The fluid, drawn on one translucent slice just behind the cutaway face. Water is tinted by how
 * far each view ray runs through it (`march`): stepped back from the slice to whatever opaque
 * thing the ray meets (the depth buffer) or the back wall, adding up the stretches under the
 * surface, so it thins smoothly to nothing against rock and a submerged machine, and has no
 * layers whose edges part in perspective. Without `march` (the low tier), the slice alone.
 */
export function fluidMaterial(gpu: GpuSim, march: boolean) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  const p = positionWorld, q = p.mul(TERRAIN_UV);
  const px = max(fwidth(p.y), 1e-4);
  const w = liquidAt(gpu, p.x, p.y, px);
  const cover = w.cover;
  // Coloured as a filter rather than a glow: dim teal that drinks the light behind it, lit less
  // deep underground the way the rock is (see terrainMaterial). Shallow water is clear with a
  // cyan tint; deep water darkens to blue and hides what's behind.
  const dim = mix(0.55, 1, smoothstep(0, surfaceY, p.y));
  const tint = (absorb: Node) => mix(vec3(0.025, 0.075, 0.09), vec3(0.003, 0.014, 0.035), absorb).mul(dim);
  const absorbAt = (depth: Node) => float(1).sub(TSL.exp(depth.mul(-2.5)));
  // A bright line along the open surface, a pixel or two thick.
  const shine = smoothstep(px.mul(2.5), float(0), w.top.sub(p.y)).mul(w.open).mul(cover);
  const lava = noise(vec2(q.x.mul(3).add(time.mul(0.2)), q.y.mul(3).sub(time.mul(0.3))));
  const magma = mix(vec3(2.5, 0.6, 0.08), vec3(5, 2.2, 0.4), lava.mul(0.5).add(0.5));
  const moltenOf = (v: ReturnType<typeof liquidAt>) => { const f = mix(v.a.f, v.b.f, v.tx); return f.y.div(max(f.x.add(f.y), 1e-4)); };
  // Falling liquid in this column: a soft haze over the whole cell.
  const loose = mix(w.a.loose, w.b.loose, w.tx);
  const gas = smoothstep(0.02, 0.9, fluidAt(gpu, p.xy).w);
  const toxic = vec3(0.45, 0.85, 0.2);
  let water: Node, waterAlpha: Node, molten: Node, at: Node, haze: Node;
  if (!march) {
    const absorb = absorbAt(liquidDepth(gpu, w, p.y));
    water = tint(absorb);
    waterAlpha = mix(float(0.18), float(0.7), absorb).mul(cover);
    molten = moltenOf(w);
    at = gas.mul(0.3);
    haze = loose;
  } else {
    // Along the view ray, to the depth buffer's opaque surface or the back wall.
    const ray = normalize(p.sub(cameraPosition));
    const toBack = float(-DEPTH).sub(p.z).div(min(ray.z, -1e-4));
    const sceneZ = perspectiveDepthToViewZ(viewportDepthTexture(screenUV).x, cameraNear, cameraFar);
    const toScene = length(positionView).mul(sceneZ.div(positionView.z).sub(1));
    const end = clamp(min(toBack, toScene), 0, DEPTH * 2);
    const STEPS = 10;
    const dt = end.div(STEPS);
    // Each step's surface is blended over as far as the ray climbs or falls in it, so the
    // stretch it adds grows smoothly as the ray crosses the surface: no bands from the steps.
    const soft = max(px, abs(ray.y).mul(dt));
    const sums = Fn(() => {
      const len = float(0).toVar(), cx = float(0).toVar(), cy = float(0).toVar();
      Loop(STEPS, ({ i }: { i: Node }) => {
        const s = p.add(ray.mul(float(i).add(0.5).mul(dt)));
        const c = liquidAt(gpu, s.x, s.y, soft, false).cover.mul(dt);
        len.addAssign(c); cx.addAssign(c.mul(s.x)); cy.addAssign(c.mul(s.y));
      });
      return vec3(len, cx, cy);
    })();
    const len = sums.x;
    // Coloured by how deep the water it runs through is, at the middle of that stretch.
    const mid = select(len.greaterThan(1e-4), sums.yz.div(max(len, 1e-4)), p.xy);
    const wm = liquidAt(gpu, mid.x, mid.y, px, false);
    const absorb = absorbAt(liquidDepth(gpu, wm, mid.y));
    water = tint(absorb);
    // Calibrated to the three slices this replaces over the full depth: about 0.45 when
    // shallow, 0.97 deep. The face itself never goes fully clear, so a film still shows on it.
    const sigma = mix(float(0.3), float(1.75), absorb);
    waterAlpha = max(float(1).sub(TSL.exp(sigma.mul(len).negate())), cover.mul(0.18));
    molten = select(cover.greaterThan(0), moltenOf(w), moltenOf(wm));
    at = gas.mul(0.6);
    haze = min(loose.mul(1.5), 0.7);
    // Magma is opaque: seen through the surface from above, it shows where the ray meets any.
    const deep = smoothstep(0, CELL * 0.3, len);
    waterAlpha = mix(waterAlpha, max(cover, deep).mul(0.95), molten);
  }
  const liquid = mix(water.add(vec3(0.35, 0.45, 0.5).mul(shine).mul(dim)), magma, molten);
  const liquidAlpha = max(march ? waterAlpha : mix(max(waterAlpha, shine.mul(0.8)), float(0.95).mul(cover), molten), max(shine.mul(0.8), haze));
  const alpha = clamp(liquidAlpha.add(at), 0, 1);
  m.colorNode = liquid.mul(liquidAlpha).add(toxic.mul(at)).div(max(alpha, 0.001));
  m.opacityNode = alpha.mul(explored(gpu, onFace(p)));
  return m;
}

/** Diagnostic overlay drawn in front of the cutaway: 1 temperature, 2 oxygen, 3 structural integrity, 4 materials. */
export function overlayMaterial(gpu: GpuSim) {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false });
  const p = positionWorld;
  const k = cellAt(p);
  const T = gpu.temp[0].ro().element(k);
  const f = gpu.fluid[0].ro().element(k);
  const solid = gpu.solid.ro().element(k).greaterThan(0.5);
  // Blue (freezing) → green (comfortable 10–35°C) → yellow → red (100°C and up).
  let heat: Node = mix(vec3(0.15, 0.3, 1.0), vec3(0.1, 0.85, 0.35), smoothstep(0, 12, T));
  heat = mix(heat, vec3(1.0, 0.85, 0.1), smoothstep(32, 50, T));
  heat = mix(heat, vec3(1.0, 0.1, 0.05), smoothstep(60, 140, T));
  const o2 = mix(vec3(0.9, 0.1, 0.1), vec3(0.2, 0.7, 1.0), clamp(f.z, 0, 1));
  const tox = f.w.greaterThan(0.1);
  // Integrity: sound rock green, stressed ceilings through yellow to red, cracking rock flashing.
  const mark = gpu.digMark.ro().element(k);
  const stress = float(mark.shiftRight(uint(STRESS_SHIFT)).bitAnd(uint(STRESS_MAX))).div(STRESS_MAX);
  const cracking = mark.shiftRight(uint(CRACK_SHIFT)).greaterThan(uint(0));
  let integrity: Node = mix(vec3(0.15, 0.75, 0.3), vec3(1.0, 0.85, 0.1), smoothstep(0.3, 0.65, stress));
  integrity = mix(integrity, vec3(1.0, 0.12, 0.05), smoothstep(0.7, 0.95, stress));
  const flash = sin(time.mul(10)).mul(0.5).add(0.5);
  integrity = select(cracking, mix(vec3(1.0, 0.1, 0.4), vec3(1.0, 1.0, 1.0), flash.mul(0.5)), integrity);
  const integrityAlpha = select(solid, select(cracking, float(0.8), stress.mul(0.5).add(0.2)), float(0));
  // Materials: looked up through the same warp as the terrain so the colours match its boundaries.
  const warped = gpu.mat.ro().element(cellAt(p.xy.add(warpOffset(p.mul(TERRAIN_UV)).mul(CELL * 1.4))));
  const mat = select(warped.equal(uint(0)), gpu.mat.ro().element(k), warped);
  const shown = materialMask.shiftRight(mat).bitAnd(uint(1)).equal(uint(1));
  const materialColor = uniformArray(PASTELS, 'color').element(int(mat));
  const materialAlpha = select(solid.and(shown).and(mat.greaterThan(uint(0))), float(0.85), float(0));
  m.colorNode = select(overlayMode.equal(1), heat, select(overlayMode.equal(3), integrity, select(overlayMode.equal(4), materialColor,
    select(tox, vec3(0.5, 0.9, 0.1), o2))));
  const alpha = select(overlayMode.equal(0), float(0), select(overlayMode.equal(3), integrityAlpha, select(overlayMode.equal(4), materialAlpha,
    select(overlayMode.equal(2).and(solid), float(0.08), float(0.55)))));
  m.opacityNode = alpha.mul(explored(gpu, p));
  return m;
}

export function backWallMaterial(gpu: GpuSim) {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 1 });
  const p = positionWorld, q = p.mul(TERRAIN_UV);
  const surf = rock(q, uint(1));
  const lit = surf.xyz.mul(0.7).mul(mix(0.4, 1, smoothstep(0, surfaceY, p.y)));
  const wall = quality.low ? lit : lit.mul(caustics(gpu, p).mul(0.8).add(1));
  const skyMix = smoothstep(surfaceY + 0.2, surfaceY + 0.8, p.y.add(noise(vec2(q.x.mul(0.5), 0)).mul(0.4 / TERRAIN_UV)));
  const vis = explored(gpu, onFace(p));
  m.colorNode = mix(FOG, mix(wall, vec3(0), skyMix), vis);
  m.emissiveNode = mix(vec3(0), mix(vec3(0.75, 0.55, 0.4), vec3(0.3, 0.45, 0.75), smoothstep(surfaceY, surfaceY + 3, p.y)), skyMix)
    .mul(vis).add(fogHaze(q, vis));
  if (!quality.low) m.normalNode = bumpNormal(surf.w.div(TERRAIN_UV));
  return m;
}

/**
 * Weathered metal: blotchy rust patches, rust streaks running down from them, and pitting, over a
 * base colour. Rusty areas go rough and lose their shine. `tint` is the corrosion colour pair
 * (dark, light), e.g. orange-brown rust or green verdigris on copper. Things that move pass
 * `local`, so the rust is painted on in the mesh's own space instead of sliding over it: its
 * geometry's, which for an instanced or baked part (see batching.tsx) is the part's.
 */
export function rustMaterial(base: string, amount = 0.5, tint: [string, string] = ['#3a1a0e', '#6a3418'], local = false) {
  const g = rustGraph(local);
  const m = new THREE.MeshStandardNodeMaterial();
  // The graph reads these off whichever material it's drawing (see rustGraph).
  Object.assign(m, { rustBase: new THREE.Color(base), rustAmount: amount, rustDark: new THREE.Color(tint[0]), rustLight: new THREE.Color(tint[1]) });
  m.colorNode = g.color;
  m.roughnessNode = g.roughness;
  m.metalnessNode = g.metalness;
  if (g.normal) m.normalNode = g.normal;
  return m;
}

/**
 * The rust shader, built once (per space) and shared by every rustMaterial: its colours and amount
 * are uniforms read off the material being drawn (materialReference with no material), not
 * constants, so every rusty thing compiles to the same shader instead of one per variant.
 */
const rustGraphs = new Map<boolean, { color: Node; roughness: Node; metalness: Node; normal: Node | null }>();
function rustGraph(local: boolean) {
  const cached = rustGraphs.get(local);
  if (cached) return cached;
  const { materialReference } = TSL as any;
  const amount = materialReference('rustAmount', 'float');
  // Not positionLocal: instancing overwrites that with where each copy is.
  const p = local ? positionGeometry : positionWorld;
  const blotch = noise(p.xy.mul(3.3).add(p.z.mul(2.1))).mul(0.5).add(0.5).add(noise(p.xy.mul(13).add(p.z.mul(7))).mul(0.18));
  // Buildings (world space) rust less, in distinct patches with ragged, sharp edges and few drips;
  // vehicles and drones (local) keep their broader, streakier weathering.
  const ragged = blotch.add(noise(p.xy.mul(28).add(p.z.mul(17))).mul(0.07));
  const patches = local
    ? smoothstep(float(0.85).sub(amount.mul(0.6)), float(0.95).sub(amount.mul(0.5)), blotch)
    : smoothstep(float(0.84).sub(amount.mul(0.3)), float(0.88).sub(amount.mul(0.3)), ragged);
  // Drips: long thin noise along the vertical, strongest just below the patches.
  const drip = smoothstep(0.5, 0.85, noise(vec2(p.x.mul(30).add(p.z.mul(11)), p.y.mul(1.3))).mul(0.5).add(0.5)).mul(amount).mul(local ? 1 : 0.25);
  const corrosion = clamp(patches.add(drip.mul(0.7)), 0, 1);
  const rustColor = mix(materialReference('rustDark', 'color'), materialReference('rustLight', 'color'), noise(p.xy.mul(45).add(p.z.mul(20))).mul(0.5).add(0.5));
  const pits = smoothstep(0.72, 0.9, noise(p.xy.mul(70).add(p.z.mul(31))).mul(0.5).add(0.5)).mul(0.35);
  const graph = {
    color: mix(materialReference('rustBase', 'color'), rustColor, corrosion).mul(pits.oneMinus()),
    roughness: mix(float(0.62), float(0.95), corrosion),
    metalness: mix(float(0.45), float(0.05), corrosion),
    normal: quality.low ? null : bumpNormal(corrosion.mul(0.0015).sub(pits.mul(0.002))),
  };
  rustGraphs.set(local, graph);
  return graph;
}

/** Firebrick: staggered courses with recessed mortar, each brick a slightly different shade. */
export function brickMaterial() {
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const p = positionWorld;
  const rowH = 0.055, brickW = 0.11;
  const row = floor(p.y.div(rowH));
  const u = p.x.add(p.z).div(brickW).add(row.mul(0.5));
  const mortar = smoothstep(0.06, 0.1, abs(u.fract().sub(0.5)).mul(-1).add(0.5)).mul(smoothstep(0.06, 0.12, abs(p.y.div(rowH).fract().sub(0.5)).mul(-1).add(0.5)));
  const shade = noise(vec2(floor(u), row).mul(1.7)).mul(0.15).add(1);
  m.colorNode = mix(vec3(0.12, 0.11, 0.1), vec3(0.32, 0.12, 0.07).mul(shade), mortar);
  if (!quality.low) m.normalNode = bumpNormal(mortar.mul(0.004));
  return m;
}

/**
 * Grout poured under and over strut plates: mottled grey cement with faint horizontal pour lines.
 */
let grout: THREE.MeshStandardNodeMaterial | null = null;
export function groutMaterial() {
  if (grout) return grout;
  const m = new THREE.MeshStandardNodeMaterial({ roughness: 0.95, metalness: 0 });
  const p = positionWorld;
  const mottle = noise(p.xy.mul(14).add(p.z.mul(9))).mul(0.5).add(noise(p.xy.mul(41)).mul(0.25));
  const pour = smoothstep(0.85, 1, sin(p.y.mul(90)).mul(0.5).add(0.5)).mul(0.06);
  m.colorNode = vec3(0.36, 0.35, 0.33).mul(mottle.mul(0.18).add(1).sub(pour));
  if (!quality.low) m.normalNode = bumpNormal(mottle.mul(0.004));
  grout = m;
  return m;
}

/**
 * See-through placement preview: rising scanlines, bright silhouette edges and a faint flicker,
 * drawn additively. Set `tint` to recolour it (cyan for a valid site, red for an invalid one).
 */
export function hologramMaterial() {
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  // One graph for every hologram, its tint and fade (0 gone, 1 full) read off the material (as
  // rustGraph does), so they all share one shader. `tint.value` is that colour, for callers to
  // set; `fade` sets how faint it is.
  const tint = { value: new THREE.Color('#5fe3ff') };
  Object.assign(m, { hologramTint: tint.value, hologramFade: 1, hologramCut: 1e6 });
  hologram ??= hologramGraph();
  m.colorNode = hologram.color;
  m.opacityNode = hologram.opacity;
  const own = m as unknown as { hologramFade: number; hologramCut: number };
  return {
    material: m, tint, fade: (f: number) => { own.hologramFade = f; },
    /** Built up to world height `y`: solid below it with a bright line along it, a faint outline above (Infinity: all built). */
    cut: (y: number) => { own.hologramCut = Number.isFinite(y) ? y : 1e6; },
  };
}
let hologram: { color: Node; opacity: Node } | null = null;
function hologramGraph() {
  const { materialReference, normalView, positionViewDirection } = TSL as any;
  const scan = smoothstep(0.55, 0.95, sin(positionWorld.y.mul(60).sub(time.mul(6))).mul(0.5).add(0.5));
  const rim = float(1).sub(abs(dot(normalView, positionViewDirection))).pow(2);
  const flicker = sin(time.mul(37)).mul(sin(time.mul(11))).mul(0.08).add(0.92);
  // Building up (hologramCut, a world height): what's built so far below it, a bright welding line
  // along it, and only a faint outline of the rest above.
  const below = materialReference('hologramCut', 'float').sub(positionWorld.y);
  const built = smoothstep(-0.004, 0.004, below).mul(0.88).add(0.12);
  const edge = smoothstep(0.025, 0, abs(below)).mul(0.9);
  return {
    color: materialReference('hologramTint', 'color').mul(edge.mul(0.8).add(1.4)),
    opacity: scan.mul(0.35).add(rim.mul(0.6)).add(0.12).mul(built).add(edge).mul(flicker).mul(materialReference('hologramFade', 'float')),
  };
}

export function particleMaterial(gpu: GpuSim) {
  // Particles don't write depth: thousands of specks in the depth buffer make ambient occlusion
  // smudge shadows over the rock wherever drones are drilling.
  const m = new THREE.MeshBasicNodeMaterial({ depthWrite: false });
  const pos = gpu.pPos.ro().element(instanceIndex);
  const vel = gpu.pVel.ro().element(instanceIndex);
  const kind = int(vel.w);
  const big = kind.greaterThanEqual(17);
  const size = select(pos.w.greaterThan(0), select(big, float(0.09), float(0.045)).mul(clamp(pos.w.mul(2), 0, 1)), float(0));
  m.positionNode = positionLocal.mul(size).add(pos.xyz);
  m.colorNode = uniformArray(PARTICLE_COLORS, 'color').element(kind);
  return m;
}

/**
 * The water seen through a sight window (see sightGlass.tsx): an unlit quad across the window that
 * works out the water's surface itself, in world space, so it stays level however its tank tilts
 * or faces. Below the surface it's water, darker with depth, with a bright meniscus line, a slow
 * shimmer, foam and stirred-up bubbles while it sloshes (`sightChurn`), and rising bubbles in a
 * boiler (`sightBoil`); above, the tank's dim, empty inside. Every value is read off the material
 * (as rustGraph does), so every sight window shares one shader. `sightX`/`sightY` are the window's
 * centre in the world and `sightH` its height, `sightLevel` how full it is (0 to 1),
 * `sightSlope` the surface's tilt (dy/dx) and `sightAmp` its waves' height, in world units.
 */
export function sightWaterMaterial() {
  const m = new THREE.MeshBasicNodeMaterial();
  Object.assign(m, { sightX: 0, sightY: 0, sightH: 1, sightLevel: 0, sightSlope: 0, sightAmp: 0, sightChurn: 0, sightBoil: 0 });
  sightWater ??= sightWaterGraph();
  m.colorNode = sightWater;
  return m;
}
let sightWater: Node | null = null;
function sightWaterGraph() {
  const { materialReference } = TSL as any;
  const ref = (name: string) => materialReference(name, 'float');
  const X = ref('sightX'), Y = ref('sightY'), Hh = ref('sightH'), level = ref('sightLevel');
  const slope = ref('sightSlope'), amp = ref('sightAmp'), churn = ref('sightChurn'), boil = ref('sightBoil');
  const p = positionWorld, dx = p.x.sub(X);
  const n01 = (q: Node) => noise(q).mul(0.5).add(0.5);
  // The surface: level across the window, tilted, with two trains of waves running across it.
  const wave = sin(dx.mul(90).sub(time.mul(7))).mul(0.6).add(sin(dx.mul(53).add(time.mul(4.3))).mul(0.4)).mul(amp);
  const surface = Y.add(level.sub(0.5).mul(Hh)).add(dx.mul(slope)).add(wave);
  const d = surface.sub(p.y);
  const wet = smoothstep(-0.0008, 0.0008, d).mul(smoothstep(0.002, 0.01, level));
  // Water: pale under the surface, deep blue lower down, a slow shimmer that quickens as it's stirred.
  const deep = clamp(d.div(Hh.mul(0.9)), 0, 1);
  const shimmer = n01(vec2(p.x.mul(55).add(time.mul(churn.mul(2.5).add(0.15))), p.y.mul(80).sub(time.mul(0.25))));
  const water = mix(vec3(0.2, 0.55, 0.72), vec3(0.015, 0.08, 0.17), deep).mul(shimmer.sub(0.5).mul(churn.mul(0.5).add(0.25)).add(1));
  const meniscus = smoothstep(0.005, 0, d).mul(0.7);
  const foam = smoothstep(0.6, 0.85, n01(p.xy.mul(240).add(vec2(time.mul(2.2), time.mul(-0.7))))).mul(smoothstep(0.03, 0, d)).mul(churn);
  // Bubbles: dots rising in columns, each column at its own pace, most cells empty.
  const bx = p.x.mul(130), col = floor(bx), rise = p.y.mul(65).sub(time.mul(2.6)).add(n01(vec2(col.mul(1.37).add(0.5), 0.25)).mul(9));
  const cell = vec2(fract(bx).sub(0.5), fract(rise).sub(0.5));
  const dots = smoothstep(0.3, 0.16, length(cell)).mul(smoothstep(0.58, 0.62, n01(vec2(col.mul(3.1).add(0.3), floor(rise).mul(1.3).add(0.7)))));
  const bubbles = dots.mul(max(boil, churn.mul(0.7))).mul(smoothstep(0, 0.01, d));
  const lit = water.add(vec3(0.5, 0.8, 0.9).mul(meniscus.add(foam.mul(0.6)).add(bubbles.mul(0.4))));
  // The empty tank above: dim iron, with a faint drift of steam in a boiler.
  const steam = n01(vec2(p.x.mul(30).add(time.mul(0.2)), p.y.mul(24).sub(time.mul(0.5)))).mul(boil).mul(0.06);
  const air = vec3(0.03, 0.032, 0.036).add(steam);
  return mix(air, lit, wet);
}
