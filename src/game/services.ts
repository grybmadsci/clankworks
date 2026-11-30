import { CELL, H, W, cellIndex, toCell, type ServiceKind } from '../config';
import type { Terrain } from '../sim/terrain';
import { LINE_COST } from './defs';

/**
 * Service lines: fluid pipes and electrical wires hung along the back wall, point to point. Each
 * line is a span between two nodes (anchor points anywhere in open cave); spans of one kind that
 * share a node are joined, and each joined set is a network, which machines (pumps, the base)
 * join where a span runs through their cells. Spans of different kinds, or ones that only cross,
 * aren't joined. A span runs only through open cells: one that fills in (rubble settling into it)
 * cuts it there.
 */

/** Copper plates per metre of line (a cell is a quarter metre of terrain). */
export const SERVICE_COST: Record<ServiceKind, number> = LINE_COST;
/** Longest span laid in one drag, in cells (10m). */
export const SERVICE_MAX = 40;
/** Shortest span, in world units: anything less is a click, not a drag. */
const SPAN_MIN = CELL * 0.75;
/** How close the pointer has to be to a node, port or span to snap to it, in world units. */
export const SNAP = { port: CELL * 1.6, node: CELL * 1.2, span: CELL * 0.8 };
/** What a span of `length` world units costs, in plates. */
export const serviceCost = (kind: ServiceKind, length: number) => Math.ceil((length / CELL) * 0.25 * SERVICE_COST[kind]);

export interface LineNode { id: number; kind: ServiceKind; x: number; y: number }
export interface Span { id: number; kind: ServiceKind; a: number; b: number }
/**
 * A connection point on a building: where its pipe or wire is meant to be met, and the way out
 * of it (`dx`, `dy`), for drawing its fitting. Lines snap to these.
 */
export interface LinePort { kind: ServiceKind; x: number; y: number; dx: number; dy: number; owner: 'base' | 'pump'; id: number }
/**
 * Where a drag's end landed: a free point, an existing node, a point along a span (split there
 * when the line is laid) or a building's port.
 */
export interface LineEnd { x: number; y: number; node?: number; span?: number; port?: LinePort }

/** Sample points along a segment, about a quarter cell apart, ends included. */
function samples(ax: number, ay: number, bx: number, by: number) {
  const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL / 4)));
  return Array.from({ length: n + 1 }, (_, s) => ({ t: s / n, x: ax + ((bx - ax) * s) / n, y: ay + ((by - ay) * s) / n }));
}
const cellAt = (x: number, y: number) => cellIndex(toCell(x), toCell(y));

export class ServiceLines {
  readonly nodes = new Map<number, LineNode>();
  readonly spans = new Map<number, Span>();
  /** Bumped whenever a span is laid, removed or cut. */
  version = 0;
  /** Each network's spans, by kind; index 0 is unused. */
  readonly nets: Record<ServiceKind, Span[][]> = { pipe: [[]], wire: [[]] };
  /** Each span's network. */
  readonly netOf = new Map<number, number>();
  /** The spans running through each cell. */
  readonly byCell = new Map<number, number[]>();
  private built = -1;
  private nextId = 1;
  /**
   * Whether a pipe is kept out of cell `k`: a building hung on the back wall stands there (the
   * pipes run along the wall, so they'd go through it). Set by the game; the depot, which stands
   * out in front of the struts, doesn't count.
   */
  walled: (k: number) => boolean = () => false;

  constructor(private readonly t: Terrain) {}

  /** Work the networks and the cells out again, if the lines changed. */
  update() {
    if (this.built === this.version) return false;
    this.built = this.version;
    this.byCell.clear();
    for (const s of this.spans.values()) for (const k of this.cellsOf(s)) {
      const list = this.byCell.get(k);
      if (list) list.push(s.id); else this.byCell.set(k, [s.id]);
    }
    this.netOf.clear();
    for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
      const nets: Span[][] = [[]];
      for (const s of this.spans.values()) {
        if (s.kind !== kind || this.netOf.has(s.id)) continue;
        const net: Span[] = [], n = nets.length, queue = [s];
        this.netOf.set(s.id, n);
        while (queue.length) {
          const c = queue.pop()!;
          net.push(c);
          for (const o of [...this.spansAt(c.a), ...this.spansAt(c.b)]) {
            if (this.netOf.has(o.id)) continue;
            this.netOf.set(o.id, n);
            queue.push(o);
          }
        }
        nets.push(net);
      }
      this.nets[kind] = nets;
    }
    return true;
  }

  /** The spans meeting at a node. */
  spansAt(node: number) {
    const out: Span[] = [];
    for (const s of this.spans.values()) if (s.a === node || s.b === node) out.push(s);
    return out;
  }

  ends(s: Span) { return [this.nodes.get(s.a)!, this.nodes.get(s.b)!] as const; }
  length(s: Span) { const [a, b] = this.ends(s); return Math.hypot(b.x - a.x, b.y - a.y); }

  /** The cells a span runs through. */
  cellsOf(s: Span) {
    const [a, b] = this.ends(s);
    return [...new Set(samples(a.x, a.y, b.x, b.y).map((p) => cellAt(p.x, p.y)))];
  }

  /** The networks of `kind` with a span through any of `cells`. */
  netsAt(kind: ServiceKind, cells: number[]) {
    const out = new Set<number>();
    for (const k of cells) for (const id of this.byCell.get(k) ?? []) {
      const s = this.spans.get(id)!;
      if (s.kind === kind) out.add(this.netOf.get(id)!);
    }
    return out;
  }

  /** The highest point of a network: where water in a pipe has to climb to. */
  netTop(kind: ServiceKind, net: number) {
    let top = -Infinity;
    for (const s of this.nets[kind][net] ?? []) for (const n of this.ends(s)) top = Math.max(top, n.y);
    return top;
  }

  /** The span of `kind` (either, if not given) nearest (x, y), within `r`. */
  spanNear(x: number, y: number, r: number, kind?: ServiceKind) {
    let best: Span | undefined, bd = r;
    for (const s of this.spans.values()) {
      if (kind && s.kind !== kind) continue;
      const d = this.project(s, x, y).d;
      if (d < bd) { bd = d; best = s; }
    }
    return best;
  }

  /** The nearest point on a span to (x, y), how far along it (0 to 1), and how far off. */
  project(s: Span, x: number, y: number) {
    const [a, b] = this.ends(s), dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const px = a.x + dx * t, py = a.y + dy * t;
    return { t, x: px, y: py, d: Math.hypot(x - px, y - py) };
  }

  /** Where a drag of `kind` ending at (x, y) lands: a port, a node or a span close by, or right there. */
  snap(kind: ServiceKind, x: number, y: number, ports: LinePort[]): LineEnd {
    let port: LinePort | undefined, pd = SNAP.port;
    for (const p of ports) { const d = Math.hypot(p.x - x, p.y - y); if (p.kind === kind && d < pd) { pd = d; port = p; } }
    // A node already at the port is the same place: join it rather than stack another on it.
    if (port) { const n = this.nodeNear(kind, port.x, port.y, 1e-3); return { x: port.x, y: port.y, port, node: n?.id }; }
    const n = this.nodeNear(kind, x, y, SNAP.node);
    if (n) return { x: n.x, y: n.y, node: n.id };
    const s = this.spanNear(x, y, SNAP.span, kind);
    if (s) {
      const p = this.project(s, x, y), len = this.length(s);
      // Not right by either end: those are the nodes, above.
      if (p.t * len > SNAP.node && (1 - p.t) * len > SNAP.node) return { x: p.x, y: p.y, span: s.id };
    }
    return { x, y };
  }

  private nodeNear(kind: ServiceKind, x: number, y: number, r: number) {
    let best: LineNode | undefined, bd = r;
    for (const n of this.nodes.values()) {
      const d = Math.hypot(n.x - x, n.y - y);
      if (n.kind === kind && d <= bd && this.spansAt(n.id).length) { bd = d; best = n; }
    }
    return best;
  }

  /** Why a span can't run from `a` to `b`, or null if it can: through open, loaded cave only. */
  check(kind: ServiceKind, a: LineEnd, b: LineEnd): string | null {
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < SPAN_MIN) return 'Drag out to where the line goes';
    if (len > SERVICE_MAX * CELL) return `Too long for one span: ${SERVICE_MAX / 4}m at most`;
    if (a.node !== undefined && a.node === b.node) return 'Drag out to where the line goes';
    // A pipe ending at a building's port may cross that building's edge to reach it.
    const nearPort = (x: number, y: number) => [a, b].some((e) => e.port && Math.hypot(e.x - x, e.y - y) < CELL * 1.3);
    for (const p of samples(a.x, a.y, b.x, b.y)) {
      const i = toCell(p.x), j = toCell(p.y);
      if (i < 0 || j < 0 || i >= W || j >= H || !this.t.isOpen(i, j) || !this.t.isLoadedCell(i, j)) return `No way through for the ${kind} there: it runs only through open cave`;
      if (kind === 'pipe' && this.walled(cellIndex(i, j)) && !nearPort(p.x, p.y)) return 'A pipe can\'t run through a building on the wall: take it round';
    }
    for (const s of this.spans.values()) if (s.kind === kind && ((s.a === a.node && s.b === b.node) || (s.a === b.node && s.b === a.node))) return `There's a ${kind} there already`;
    return null;
  }

  /** Lay a span from `a` to `b` (checked first), joining or splitting what they snapped to. */
  add(kind: ServiceKind, a: LineEnd, b: LineEnd) {
    const node = (e: LineEnd) => {
      if (e.node !== undefined && this.nodes.has(e.node)) return e.node;
      const n = this.newNode(kind, e.x, e.y);
      const s = e.span !== undefined ? this.spans.get(e.span) : undefined;
      if (s) { this.spans.delete(s.id); this.newSpan(kind, s.a, n); this.newSpan(kind, n, s.b); }
      return n;
    };
    const span = this.newSpan(kind, node(a), node(b));
    this.version++;
    return span;
  }

  /** Take a span down, and any node it leaves with nothing on it. */
  remove(id: number) {
    const s = this.spans.get(id);
    if (!s) return;
    this.spans.delete(id);
    for (const n of [s.a, s.b]) if (!this.spansAt(n).length) this.nodes.delete(n);
    this.version++;
  }

  /**
   * Cut every span through `cells` there: what's left either side of them stays up, as spans
   * ending where they were cut. Returns how many spans were cut.
   */
  cut(cells: Set<number>) {
    let cut = 0;
    for (const s of [...this.spans.values()]) {
      const [a, b] = this.ends(s), pts = samples(a.x, a.y, b.x, b.y);
      const keep = pts.map((p) => !cells.has(cellAt(p.x, p.y)));
      if (keep.every(Boolean)) continue;
      cut++;
      this.spans.delete(s.id);
      for (let i = 0; i < pts.length;) {
        if (!keep[i]) { i++; continue; }
        let j = i;
        while (j + 1 < pts.length && keep[j + 1]) j++;
        const p = pts[i], q = pts[j];
        if (Math.hypot(q.x - p.x, q.y - p.y) >= CELL / 2) {
          const na = i === 0 ? s.a : this.newNode(s.kind, p.x, p.y), nb = j === pts.length - 1 ? s.b : this.newNode(s.kind, q.x, q.y);
          this.newSpan(s.kind, na, nb);
        }
        i = j + 1;
      }
      for (const n of [s.a, s.b]) if (!this.spansAt(n).length) this.nodes.delete(n);
    }
    if (cut) this.version++;
    return cut;
  }

  private newNode(kind: ServiceKind, x: number, y: number) {
    const id = this.nextId++;
    this.nodes.set(id, { id, kind, x, y });
    return id;
  }

  private newSpan(kind: ServiceKind, a: number, b: number) {
    const s = { id: this.nextId++, kind, a, b };
    this.spans.set(s.id, s);
    return s;
  }
}

/**
 * Where pipes and wires meet the buildings, from the building's origin. Pipes come out of the
 * building's back plate (on the wall), where a pipe meeting one bends back into it: the pump's
 * beside its barrel, the base's high on its plate between the drone pad and the stack, above the
 * cells it stands in, where nothing of the base hides it. The pump's wire goes to a terminal on
 * its bracket; the base's comes out of the wall over its plate, over the face's left end.
 */
export const PORTS: Record<'pump' | 'base', Record<ServiceKind, { x: number; y: number; dx: number; dy: number }>> = {
  pump: { pipe: { x: 0.17, y: -0.04, dx: 1, dy: 0 }, wire: { x: -0.12, y: 0.05, dx: -1, dy: 0 } },
  base: { pipe: { x: 0.88, y: 1.32, dx: 0, dy: 1 }, wire: { x: -0.95, y: 1.78, dx: 0, dy: 1 } },
};
