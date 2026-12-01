/**
 * The breadboard's jumper router (see Breadboard.tsx): lays each wire along the rows and columns
 * of the hole grid, one after another, avoiding crossings above all, then bends, then length,
 * and tries the wires in several orders, keeping the best layout.
 * Wires never run along one another or turn where another wire lies; they may cross another
 * straight at right angles, at a high price. Each end plugs into a hole of its own: a wire picks
 * whichever of its free source and target holes give it the cheapest route.
 */

/** What a crossing costs against a bend, and a bend against a step. */
const CROSS = 1000, BEND = 24;
const DX = [1, -1, 0, 0], DY = [0, 0, 1, -1];

export interface RouteGrid {
  cols: number;
  rows: number;
  /** Cells no wire may enter (chips, printing), by cell (j * cols + i). */
  blocked: Uint8Array;
  /** Extra cost of lying over a cell: free holes, so wires keep to the bare channels. */
  penalty: Float32Array;
}

/** A wire to lay: the holes it may start from, and the holes it may end in. */
export interface RouteWire { sources: number[]; targets: number[] }

/** A layout of wires: each one's cells (null where no route was left), and what it cost. */
export interface Routed { paths: (number[] | null)[]; crossings: number; bends: number; length: number; failed: number }

/**
 * Lay `wires` in several orders (each wire sees the ones laid before it) and keep the best
 * layout: fewest wires left unrouted, then fewest crossings, then fewest bends, then shortest.
 * Paths come back in `wires`' order.
 */
export function routeWires(grid: RouteGrid, wires: RouteWire[], tries = 16): Routed {
  if (!wires.length) return { paths: [], crossings: 0, bends: 0, length: 0, failed: 0 };
  const span = (w: RouteWire) => {
    const a = w.sources[0], b = w.targets[0];
    return Math.abs((a % grid.cols) - (b % grid.cols)) + Math.abs(((a / grid.cols) | 0) - ((b / grid.cols) | 0));
  };
  const idx = wires.map((_, n) => n);
  const orders = [[...idx].sort((a, b) => span(wires[a]) - span(wires[b]) || a - b), [...idx].sort((a, b) => span(wires[b]) - span(wires[a]) || a - b), idx, [...idx].reverse()];
  // And some shuffles, seeded so the same board always lays out the same.
  let seed = 0x9e3779b9 ^ wires.length;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  while (orders.length < tries && wires.length > 2) {
    const o = [...idx];
    for (let k = o.length - 1; k > 0; k--) { const m = Math.floor(rand() * (k + 1)); [o[k], o[m]] = [o[m], o[k]]; }
    orders.push(o);
  }
  let best: Routed | null = null;
  const worse = (a: Routed, b: Routed) => a.failed - b.failed || a.crossings - b.crossings || a.bends - b.bends || a.length - b.length;
  for (const order of orders) {
    const laid = layInOrder(grid, order.map((n) => wires[n]));
    const paths: (number[] | null)[] = wires.map(() => null);
    order.forEach((n, k) => { paths[n] = laid.paths[k]; });
    const r = { ...laid, paths };
    if (!best || worse(r, best) < 0) best = r;
  }
  return best ?? { paths: [], crossings: 0, bends: 0, length: 0, failed: 0 };
}

/** Lay `wires` one after another, each round the ones before it. */
function layInOrder(grid: RouteGrid, wires: RouteWire[]): Routed {
  let crossings = 0, bends = 0, length = 0, failed = 0;
  const { cols, rows, blocked, penalty } = grid, n = cols * rows;
  // What's already on each cell: a wire running straight across (h) or down (v), or a bend or a
  // wire's end, which nothing else may touch.
  const occH = new Uint8Array(n), occV = new Uint8Array(n), occX = new Uint8Array(n);
  const states = n * 5, dist = new Float64Array(states), prev = new Int32Array(states);
  const paths = wires.map((w) => {
    const sources = w.sources.filter((c) => !occX[c] && !occH[c] && !occV[c]);
    const targets = new Set(w.targets.filter((c) => !occX[c] && !occH[c] && !occV[c]));
    if (!sources.length || !targets.size) { failed++; return null; }
    dist.fill(Infinity); prev.fill(-1);
    const heap = new Heap();
    for (const c of sources) { dist[c * 5 + 4] = 0; heap.push(0, c * 5 + 4); }
    let end = -1;
    while (heap.size) {
      const [d0, s] = heap.pop();
      if (d0 > dist[s]) continue;
      const c = (s / 5) | 0, d = s % 5;
      if (targets.has(c) && d !== 4) { end = s; break; }
      const i = c % cols, j = (c / cols) | 0, busy = occH[c] || occV[c];
      for (let nd = 0; nd < 4; nd++) {
        if (d !== 4 && (nd ^ 1) === d) continue;
        const turn = d !== 4 && nd !== d;
        // No turning on a cell another wire crosses.
        if (turn && busy) continue;
        const ni = i + DX[nd], nj = j + DY[nd];
        if (ni < 0 || nj < 0 || ni >= cols || nj >= rows) continue;
        const nc = nj * cols + ni;
        if (occX[nc] || (blocked[nc] && !targets.has(nc))) continue;
        const across = nd < 2;
        if (across ? occH[nc] : occV[nc]) continue;
        const cross = across ? occV[nc] : occH[nc];
        if (cross && targets.has(nc)) continue;
        const cost = d0 + 1 + penalty[nc] + (turn ? BEND : 0) + (cross ? CROSS : 0), ns = nc * 5 + nd;
        if (cost < dist[ns]) { dist[ns] = cost; prev[ns] = s; heap.push(cost, ns); }
      }
    }
    if (end < 0) { failed++; return null; }
    const path: { c: number; d: number }[] = [];
    for (let s = end; s >= 0; s = prev[s]) path.push({ c: (s / 5) | 0, d: s % 5 });
    path.reverse();
    length += path.length;
    path.forEach(({ c }, k) => {
      if (k === 0 || k === path.length - 1) { occX[c] = 1; return; }
      const din = path[k].d, dout = path[k + 1].d;
      if (din !== dout) { occX[c] = 1; bends++; } else if (din < 2) { if (occV[c]) crossings++; occH[c] = 1; } else { if (occH[c]) crossings++; occV[c] = 1; }
    });
    return path.map((p) => p.c);
  });
  return { paths, crossings, bends, length, failed };
}

/** A binary min-heap of (cost, state). */
class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let n = k.length;
    k.push(key); v.push(val);
    while (n > 0) {
      const p = (n - 1) >> 1;
      if (k[p] <= key) break;
      k[n] = k[p]; v[n] = v[p]; n = p;
    }
    k[n] = key; v[n] = val;
  }
  pop(): [number, number] {
    const k = this.k, v = this.v, top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      let n = 0;
      for (;;) {
        const a = 2 * n + 1, b = a + 1;
        let m = n, mk = lk;
        if (a < k.length && k[a] < mk) { m = a; mk = k[a]; }
        if (b < k.length && k[b] < mk) { m = b; mk = k[b]; }
        if (m === n) break;
        k[n] = k[m]; v[n] = v[m]; n = m;
      }
      k[n] = lk; v[n] = lv;
    }
    return top;
  }
}
