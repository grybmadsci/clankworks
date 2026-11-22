import { CELL, CELLS, H, SERVICE, W, type ServiceKind } from '../config';
import type { Terrain } from '../sim/terrain';
import { LINE_COST } from './defs';

/**
 * Service lines: fluid pipes and electrical wires laid cell by cell along the back wall (see
 * Terrain.service). They run only through open cells; each connected run of one kind is a
 * network (see ServiceNets), which later machines (pumps, the boiler) join by touching it.
 */

/** Copper plates per metre of line (a cell is a quarter metre of terrain). */
export const SERVICE_COST: Record<ServiceKind, number> = LINE_COST;
/** Longest run laid in one drag, in cells (40m). */
export const SERVICE_MAX = 160;
/** What laying `cells` new cells of a line costs, in plates. */
export const serviceCost = (kind: ServiceKind, cells: number) => Math.ceil(cells * 0.25 * SERVICE_COST[kind]);

/**
 * The route a line takes from cell `from` to cell `to`: the shortest run of open, loaded cells,
 * four-connected, preferring to keep going straight, within a box round both ends. Null when
 * there's no way through (or it would be longer than SERVICE_MAX).
 */
export function routeService(t: Terrain, from: number, to: number): number[] | null {
  const fi = from % W, fj = Math.floor(from / W), ti = to % W, tj = Math.floor(to / W);
  const open = (i: number, j: number) => t.isOpen(i, j) && t.isLoadedCell(i, j);
  if (!open(fi, fj) || !open(ti, tj)) return null;
  if (from === to) return [from];
  const m = 12, i0 = Math.max(0, Math.min(fi, ti) - m), i1 = Math.min(W - 1, Math.max(fi, ti) + m);
  const j0 = Math.max(0, Math.min(fj, tj) - m), j1 = Math.min(H - 1, Math.max(fj, tj) + m);
  const bw = i1 - i0 + 1, bh = j1 - j0 + 1, n = bw * bh;
  // Dijkstra on (cell, heading): a step costs 1, a turn a little more, so runs come out straight.
  const cost = new Float32Array(n * 4).fill(Infinity), prev = new Int32Array(n * 4).fill(-1);
  const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  const local = (i: number, j: number) => (j - j0) * bw + (i - i0);
  const heap: [number, number][] = [];
  const push = (c: number, s: number) => {
    heap.push([c, s]);
    for (let a = heap.length - 1; a > 0;) { const b = (a - 1) >> 1; if (heap[b][0] <= heap[a][0]) break; [heap[a], heap[b]] = [heap[b], heap[a]]; a = b; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let a = 0; ;) {
        const l = a * 2 + 1, r = l + 1;
        let s = a;
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
        if (s === a) break;
        [heap[a], heap[s]] = [heap[s], heap[a]]; a = s;
      }
    }
    return top;
  };
  for (let d = 0; d < 4; d++) { const s = local(fi, fj) * 4 + d; cost[s] = 0; push(0, s); }
  let end = -1;
  while (heap.length) {
    const [c, s] = pop();
    if (c > cost[s]) continue;
    const cell = s >> 2, d = s & 3, i = (cell % bw) + i0, j = Math.floor(cell / bw) + j0;
    if (i === ti && j === tj) { end = s; break; }
    if (c > SERVICE_MAX) break;
    for (let nd = 0; nd < 4; nd++) {
      const ni = i + dirs[nd][0], nj = j + dirs[nd][1];
      if (ni < i0 || ni > i1 || nj < j0 || nj > j1 || !open(ni, nj)) continue;
      const ns = local(ni, nj) * 4 + nd, nc = c + 1 + (nd === d ? 0 : 0.3);
      if (nc < cost[ns]) { cost[ns] = nc; prev[ns] = s; push(nc, ns); }
    }
  }
  if (end < 0) return null;
  const path: number[] = [];
  for (let s = end; s >= 0; s = prev[s]) {
    const cell = s >> 2, k = (Math.floor(cell / bw) + j0) * W + (cell % bw) + i0;
    if (path[path.length - 1] !== k) path.push(k);
    if (cost[s] === 0) break;
  }
  return path.length > SERVICE_MAX ? null : path.reverse();
}

/**
 * The networks: each connected run of one kind of line, numbered from 1 (0 where there's none),
 * worked out again whenever the lines change (Terrain.serviceVersion).
 */
export class ServiceNets {
  readonly id: Record<ServiceKind, Int32Array> = { pipe: new Int32Array(CELLS), wire: new Int32Array(CELLS) };
  /** Each network's cells, by kind and id. */
  readonly cells: Record<ServiceKind, number[][]> = { pipe: [], wire: [] };
  private version = -1;

  constructor(private readonly t: Terrain) {}

  update() {
    if (this.version === this.t.serviceVersion) return false;
    this.version = this.t.serviceVersion;
    const s = this.t.service;
    for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
      const id = this.id[kind], bit = SERVICE[kind], nets: number[][] = [[]];
      id.fill(0);
      for (let k = 0; k < CELLS; k++) {
        if (!(s[k] & bit) || id[k]) continue;
        const net: number[] = [], n = nets.length, queue = [k];
        id[k] = n;
        while (queue.length) {
          const c = queue.pop()!;
          net.push(c);
          const i = c % W;
          for (const o of [i > 0 ? c - 1 : -1, i < W - 1 ? c + 1 : -1, c - W, c + W]) {
            if (o < 0 || o >= CELLS || id[o] || !(s[o] & bit)) continue;
            id[o] = n;
            queue.push(o);
          }
        }
        nets.push(net);
      }
      this.cells[kind] = nets;
    }
    return true;
  }
}

/** The world position of a cell's centre. */
export const cellCentre = (k: number) => ({ x: ((k % W) + 0.5) * CELL, y: (Math.floor(k / W) + 0.5) * CELL });
