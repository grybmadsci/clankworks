import { CELL, FLUID_STEPS_PER_SECOND, H, MAX_PORTS, PORT_SCALE, W } from '../config';
import type { GpuSim } from '../gpu/GpuSim';

/** Fluid channels of the GPU fluid field. */
export const enum Fluid { Water = 0, Magma = 1, Oxygen = 2, Toxic = 3 }

/**
 * A built source or sink of one fluid: a pump intake, a vehicle's hose, later a fissure. It acts
 * on a set of cells at a rate per second (negative drains), and the fluid step counts what it
 * actually moved, so `taken`/`given` (in full cells of fluid) are exact rather than estimated.
 */
export interface FluidPort {
  readonly slot: number;
  readonly fluid: Fluid;
  /** Cell indices it acts on. */
  cells: number[];
  /** Per second, per cell: negative drains, positive fills. */
  rate: number;
  /** Fluid it has drained, and added, in full cells (credited as readbacks land). */
  taken: number;
  given: number;
  /** Credited since the owner last called `collect`. */
  pendingTaken: number;
  pendingGiven: number;
  /** Counter values at the last readback. */
  last: [number, number];
  closed: boolean;
}

/** The cells within `radius` (world units) of (x, y), as indices; at least the one it's in. */
export function discCells(x: number, y: number, radius: number) {
  const cells: number[] = [];
  const r = radius / CELL, ci = x / CELL - 0.5, cj = y / CELL - 0.5;
  for (let j = Math.max(0, Math.floor(cj - r)); j <= Math.min(H - 1, Math.ceil(cj + r)); j++) {
    for (let i = Math.max(0, Math.floor(ci - r)); i <= Math.min(W - 1, Math.ceil(ci + r)); i++) {
      if ((i - ci) ** 2 + (j - cj) ** 2 <= r * r) cells.push(j * W + i);
    }
  }
  if (!cells.length) cells.push(Math.floor(y / CELL) * W + Math.floor(x / CELL));
  return cells;
}

/**
 * The fluid ports in play, and their GPU slots. A closed port keeps its slot, and keeps being
 * credited, until a couple of readbacks after its cells were cleared: flow counted before then is
 * still its own, and must not be credited to whatever port takes the slot next.
 */
export class FluidPorts {
  private readonly ports: FluidPort[] = [];
  private readonly retiring: { port: FluidPort; until: number }[] = [];
  private readonly free: number[] = [];
  /** Which port holds each cell: the GPU keeps one port per cell, so where two overlap, the first keeps it. */
  private readonly owner = new Map<number, FluidPort>();
  private seen = 0;

  constructor(private readonly gpu: () => GpuSim | null) {
    for (let s = MAX_PORTS - 1; s >= 1; s--) this.free.push(s);
  }

  get all(): readonly FluidPort[] { return this.ports; }

  /** A new port, acting on nothing yet; null when every slot is taken. */
  open(fluid: Fluid): FluidPort | null {
    const slot = this.free.pop();
    if (slot === undefined) return null;
    const snap = this.gpu()?.portFlowSnapshot;
    const port: FluidPort = {
      slot, fluid, cells: [], rate: 0, taken: 0, given: 0, pendingTaken: 0, pendingGiven: 0,
      last: [snap?.[slot * 2] ?? 0, snap?.[slot * 2 + 1] ?? 0], closed: false,
    };
    this.ports.push(port);
    return port;
  }

  /** Point the port at the cells within `radius` (world units) of (x, y), at `rate` per second per cell. */
  setDisc(port: FluidPort, x: number, y: number, radius: number, rate: number) {
    this.set(port, discCells(x, y, radius), rate);
  }

  /**
   * Point the port at `cells` (indices) at `rate` per second per cell; 0 stops it. Cells another
   * port already holds stay that port's.
   */
  set(port: FluidPort, cells: number[], rate: number) {
    if (port.closed) return;
    const gpu = this.gpu();
    const same = rate === port.rate && cells.length === port.cells.length && cells.every((k, n) => k === port.cells[n]);
    if (same) return;
    const keep = new Set(cells);
    const perStep = rate / FLUID_STEPS_PER_SECOND;
    for (const k of port.cells) {
      if (keep.has(k) || this.owner.get(k) !== port) continue;
      this.owner.delete(k);
      gpu?.setPortCell(k % W, Math.floor(k / W), port.fluid, 0, 0);
    }
    for (const k of cells) {
      const held = this.owner.get(k);
      if (held && held !== port) continue;
      if (rate === 0) { if (held) { this.owner.delete(k); gpu?.setPortCell(k % W, Math.floor(k / W), port.fluid, 0, 0); } continue; }
      this.owner.set(k, port);
      gpu?.setPortCell(k % W, Math.floor(k / W), port.fluid, perStep, port.slot);
    }
    port.cells = cells;
    port.rate = rate;
  }

  /** Stop a port for good and let its slot go. */
  close(port: FluidPort) {
    if (port.closed) return;
    this.set(port, [], 0);
    port.closed = true;
    this.ports.splice(this.ports.indexOf(port), 1);
    this.retiring.push({ port, until: this.seen + 2 });
  }

  /** What the port has moved since the last call, in full cells of fluid. */
  collect(port: FluidPort) {
    const out = { taken: port.pendingTaken, given: port.pendingGiven };
    port.pendingTaken = 0;
    port.pendingGiven = 0;
    return out;
  }

  /** Credit each port with what the GPU counted since the last readback. Call every frame. */
  update() {
    const gpu = this.gpu();
    if (!gpu || gpu.readbackCount === this.seen) return;
    this.seen = gpu.readbackCount;
    const snap = gpu.portFlowSnapshot;
    for (const p of [...this.ports, ...this.retiring.map((r) => r.port)]) {
      const out = snap[p.slot * 2], inn = snap[p.slot * 2 + 1];
      // Counters wrap at 2^32; the difference does too.
      const dOut = ((out - p.last[0]) >>> 0) / PORT_SCALE, dIn = ((inn - p.last[1]) >>> 0) / PORT_SCALE;
      p.last = [out, inn];
      p.taken += dOut; p.pendingTaken += dOut;
      p.given += dIn; p.pendingGiven += dIn;
    }
    for (let n = this.retiring.length - 1; n >= 0; n--) {
      if (this.retiring[n].until <= this.seen) { this.free.push(this.retiring[n].port.slot); this.retiring.splice(n, 1); }
    }
  }
}
