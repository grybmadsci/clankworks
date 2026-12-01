import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BOARD, CHIPS, RAIL, RAIL_PINS, SIGNAL_NAMES, chipLabel, type Chip, type ChipKind, type Jumper, type Program, type Signal } from '../game/program';
import type { HudState } from '../worker/protocol';
import { routeWires } from './breadboardRoute';
import { sim } from './sim';

/** A breadboard's hole pitch (px), and where the first hole sits from the board's corner. */
const P = 12, O = 12;
const hx = (i: number) => O + i * P, hy = (j: number) => O + j * P;
type Pt = { x: number; y: number };
/**
 * What a wire can come from: a chip's or the interrupt rail's signal, or the rail's Start, which
 * is the program's `start` drawn as a wire (it marks the chip a program starts on).
 */
type Pin = Signal | 'start';
const RAIL_UI: Pin[] = ['start', ...RAIL_PINS];
const PIN_NAMES: Record<Pin, string> = { ...SIGNAL_NAMES, start: 'Start' };
/**
 * The board in holes: the interrupt rail along the top (each signal's label, then a hole to plug
 * its wire into), then rows of chip sockets. Above each row of sockets run a Vcc and a GND rail.
 * A chip is a DIP package straddling `h` rows, with `legs` legs in the holes along its top and
 * bottom edges: the bottom-left one is its input, the rightmost bottom ones its signals, the
 * top-left Vcc and the top-right GND. Over its top legs is a row of holes for its power jumpers,
 * and under its bottom legs `plug` rows, joined to the legs, so each wire to or from a leg has a
 * hole of its own. Under a chip there are no holes; between the sockets is bare board, where the
 * wires run (`routeWires`), keeping a column clear either side of a chip.
 */
const G = { railRow: 0, top: 7, rowP: 18, h: 7, plug: 3, gut: 6, colP: 20, legs: 14 };
const chipCol0 = (col: number) => G.gut + col * G.colP, chipTop = (row: number) => G.top + row * G.rowP;
const chipBottom = (row: number) => chipTop(row) + G.h;
/** A row of sockets' power rails, over it, a row clear of the holes for its chips' top legs. */
const vccRow = (row: number) => chipTop(row) - 4, gndRow = (row: number) => chipTop(row) - 3;
/** The hole grid the wires are routed over, and the row the column numbers are printed along. */
const COLS = chipCol0(BOARD.cols - 1) + G.legs + 1, ROWS = chipBottom(BOARD.rows - 1) + G.plug + 3, NUM_ROW = ROWS;
const RAIL_I0 = 2, RAIL_I1 = COLS - 2;
const WIDTH = hx(COLS - 1) + O, HEIGHT = hy(NUM_ROW) + 4;
/** A chip's box (px): from the hole centres of its first column and top row of legs. */
const socketAt = (col: number, row: number) => ({ x: hx(chipCol0(col)) - P / 2, y: hy(chipTop(row)) });
const CHIP_W = G.legs * P, CHIP_H = G.h * P;
/** Which bottom leg a signal comes out of: the chip's signals take every other leg from the right, in order (room for their labels). */
const pinLeg = (kind: ChipKind, pin: Signal) => G.legs - 1 - 2 * (CHIPS[kind].pins.length - 1 - CHIPS[kind].pins.indexOf(pin));
const cell = (i: number, j: number) => j * COLS + i;
const cellPt = (c: number): Pt => ({ x: hx(c % COLS), y: hy((c / COLS) | 0) });
/** The holes a wire to or from a chip's leg can plug into: the column under it. */
const legHoles = (c: { col: number; row: number }, leg: number) => [...Array(G.plug)].map((_, k) => cell(chipCol0(c.col) + leg, chipBottom(c.row) + 1 + k));
/** Where each interrupt's label is printed, and its hole after it. */
const railLabel = (pin: Pin) => 8 + RAIL_UI.indexOf(pin) * 8;
const railHole = (pin: Pin) => cell(railLabel(pin) + 4, G.railRow);
/** A jumper's colour, by what its signal means. */
const WIRE_COLOUR: Record<Pin, string> = { arrived: '#3fae2e', full: '#f08a1a', empty: '#2a72e0', dry: '#20b8b0', timer: '#e8e4dc', stuck: '#e0301e', start: '#e8c830' };
/**
 * A chip's power jumpers, as hole cells: its top-left leg's column up to the Vcc rail, and its
 * top-right one's to GND. Only for show: the chips need no power.
 */
const powerWires = (c: Chip) => {
  const i0 = chipCol0(c.col), i1 = i0 + G.legs - 1, t = chipTop(c.row);
  return { vcc: [cell(i0, t - 1), cell(i0, vccRow(c.row))], gnd: [cell(i1, t - 1), cell(i1, gndRow(c.row))] };
};
/** Every hole on the board, as hole-grid cells (for the router: lying over one costs a little). */
function holeCells() {
  const out: number[] = RAIL_UI.map(railHole);
  for (let row = 0; row < BOARD.rows; row++) {
    for (let i = RAIL_I0; i <= RAIL_I1; i++) out.push(cell(i, vccRow(row)), cell(i, gndRow(row)));
    for (let col = 0; col < BOARD.cols; col++) {
      const i0 = chipCol0(col), t = chipTop(row), b = chipBottom(row);
      for (let i = i0; i < i0 + G.legs; i++) {
        out.push(cell(i, t - 1), cell(i, t));
        for (let j = b; j <= b + G.plug; j++) out.push(cell(i, j));
      }
    }
  }
  return out;
}
const HOLES = holeCells();
/** A wire as the player made it: from a signal (or Start) to a chip, and how to pull it out. */
interface Run { from: number; pin: Pin; to: number }
/**
 * Lay every wire (see routeWires): chips' bodies and a column either side, their power jumpers and
 * the rail's printing are off limits, free holes cost a little to lie over.
 */
function layWires(chips: Chip[], runs: Run[]) {
  const blocked = new Uint8Array(COLS * ROWS), penalty = new Float32Array(COLS * ROWS);
  for (let j = 0; j <= G.railRow; j++) for (let i = 0; i < COLS; i++) blocked[cell(i, j)] = 1;
  for (const pin of RAIL_UI) blocked[railHole(pin)] = 0;
  // The power rails' VCC and GND, printed at their left ends.
  for (let row = 0; row < BOARD.rows; row++) for (let i = 0; i < RAIL_I0; i++) blocked[cell(i, vccRow(row))] = blocked[cell(i, gndRow(row))] = 1;
  for (const c of HOLES) penalty[c] = 3;
  for (const c of chips) {
    const i0 = chipCol0(c.col), t = chipTop(c.row);
    for (let j = t; j <= t + G.h; j++) for (let i = i0; i < i0 + G.legs; i++) blocked[cell(i, j)] = 1;
    // A column clear either side of the chip and its holes, so wires don't crowd its sides.
    for (let j = t - 1; j <= t + G.h + G.plug; j++) blocked[cell(i0 - 1, j)] = blocked[cell(i0 + G.legs, j)] = 1;
    const { vcc, gnd } = powerWires(c);
    for (const [a, b] of [vcc, gnd]) for (let k = Math.min(a, b); k <= Math.max(a, b); k += COLS) blocked[k] = 1;
  }
  const ends = runs.map((w) => {
    const to = chips.find((c) => c.id === w.to), src = chips.find((c) => c.id === w.from);
    if (!to || (w.from !== RAIL && !src)) return null;
    return { sources: src ? legHoles(src, pinLeg(src.kind, w.pin as Signal)) : [railHole(w.pin)], targets: legHoles(to, 0) };
  });
  const live = ends.map((e, n) => n).filter((n) => ends[n]);
  const { paths } = routeWires({ cols: COLS, rows: ROWS, blocked, penalty }, live.map((n) => ends[n]!));
  const out: (Pt[] | null)[] = runs.map(() => null);
  live.forEach((n, k) => { out[n] = (paths[k] ?? [ends[n]!.sources[0], ends[n]!.targets[0]]).map(cellPt); });
  return out;
}
/** Points with repeats and straight-through corners dropped. */
function clean(pts: Pt[]) {
  const out: Pt[] = [];
  for (const q of pts) if (!out.length || Math.hypot(q.x - out[out.length - 1].x, q.y - out[out.length - 1].y) > 0.5) out.push(q);
  return out.filter((q, n) => n === 0 || n === out.length - 1 || (out[n - 1].x - q.x) * (out[n + 1].y - q.y) !== (out[n - 1].y - q.y) * (out[n + 1].x - q.x));
}
/** A path through square corners, each bent round with radius `r` (less where a leg is short). */
function bent(pts: Pt[], r = 5) {
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let n = 1; n < pts.length - 1; n++) {
    const a = pts[n - 1], q = pts[n], b = pts[n + 1];
    const la = Math.hypot(q.x - a.x, q.y - a.y), lb = Math.hypot(b.x - q.x, b.y - q.y), k = Math.min(r, la / 2, lb / 2);
    d += ` L${q.x + ((a.x - q.x) / la) * k} ${q.y + ((a.y - q.y) / la) * k} Q${q.x} ${q.y} ${q.x + ((b.x - q.x) / lb) * k} ${q.y + ((b.y - q.y) / lb) * k}`;
  }
  const e = pts[pts.length - 1];
  return `${d} L${e.x} ${e.y}`;
}
/** Pull an end `by` px back along its segment: where the insulation stops and the bare lead shows. */
const pull = (end: Pt, next: Pt, by: number) => { const l = Math.hypot(next.x - end.x, next.y - end.y) || 1; return { x: end.x + ((next.x - end.x) / l) * by, y: end.y + ((next.y - end.y) / l) * by }; };
/** A jumper, drawn as insulated solid-core wire with its bare leads in the holes at either end. */
function Wire({ pts, colour, className, onClick }: { pts: Pt[]; colour: string; className?: string; onClick?: () => void }) {
  const p = clean(pts);
  if (p.length < 2) return null;
  const a = pull(p[0], p[1], 3.5), b = pull(p[p.length - 1], p[p.length - 2], 3.5);
  const d = bent([a, ...p.slice(1, -1), b]);
  return (
    <g className={`jumper${className ? ` ${className}` : ''}`} onClick={onClick}>
      {onClick && <path className="hit" d={d} />}
      <path className="shadow" d={d} />
      <path className="lead" d={`M${p[0].x} ${p[0].y} L${a.x} ${a.y} M${p[p.length - 1].x} ${p[p.length - 1].y} L${b.x} ${b.y}`} />
      <path className="edge" d={d} />
      <path className="wire" d={d} stroke={colour} />
      <path className="shine" d={d} />
    </g>
  );
}
/** A block of holes, from hole (i0, j0) to (i1, j1), on a slightly sunken strip. */
function Holes({ i0, j0, i1, j1 }: { i0: number; j0: number; i1: number; j1: number }) {
  const x = hx(i0) - P / 2, y = hy(j0) - P / 2, w = (i1 - i0 + 1) * P, h = (j1 - j0 + 1) * P;
  return (
    <>
      <rect className="strip" x={x + 1} y={y + 1} width={w - 2} height={h - 2} rx={2} />
      <rect x={x} y={y} width={w} height={h} fill="url(#bb-holes)" />
    </>
  );
}
/** A leg's centre across its chip's box. */
const legX = (n: number) => P / 2 + n * P;
/** Each chip's part number, printed on its body. */
const PART_NO: Record<ChipKind, string> = { drive: '01', dig: '02', unload: '04', fill: '05', wait: '06', halt: '07', resume: '08' };
const TRAY: ChipKind[] = ['drive', 'dig', 'unload', 'fill', 'wait', 'halt', 'resume'];
/** The socket a chip centred at `p` (board px) would drop into, if it's near enough one. */
function socketNear(p: Pt) {
  const o = socketAt(0, 0), col = Math.round((p.x - CHIP_W / 2 - o.x) / (G.colP * P)), row = Math.round((p.y - CHIP_H / 2 - o.y) / (G.rowP * P));
  if (col < 0 || row < 0 || col >= BOARD.cols || row >= BOARD.rows) return null;
  const s = socketAt(col, row);
  return Math.abs(p.x - s.x - CHIP_W / 2) < CHIP_W * 0.75 && Math.abs(p.y - s.y - CHIP_H / 2) < CHIP_H ? { col, row } : null;
}

/**
 * The breadboard (Game.programming): a depot's vehicle program, laid out as DIP chips plugged
 * into a breadboard and joined with jumper wires (see program.ts). Drag a part from the tray onto
 * a socket to plug it in (or click it, for the first free one); drag a chip by its label to move
 * it; drag from a pin onto a chip to wire it up (click a wire to pull it out). The Start interrupt's
 * wire marks the chip to start on. Each edit goes to the game at once.
 */
export function Breadboard({ game, onClose }: { game: HudState; onClose: () => void }) {
  const view = game.program!;
  const [prog, setProg] = useState<Program>(view.program);
  const [pending, setPending] = useState<{ from: number; pin: Pin } | null>(null);
  /** The chip under a wire being dragged, which it would plug into if let go. */
  const [over, setOver] = useState<number | null>(null);
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [moving, setMoving] = useState<{ id: number; dx: number; dy: number; x: number; y: number } | null>(null);
  /** A part being dragged in from the tray, where the pointer is (client px). */
  const [placing, setPlacing] = useState<{ kind: ChipKind; x: number; y: number } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  // A new depot's program: start from what the game has.
  const depot = useRef(view.depotId);
  useEffect(() => { if (depot.current !== view.depotId) { depot.current = view.depotId; setProg(view.program); } }, [view.depotId, view.program]);
  const edit = (p: Program) => { setProg(p); sim.call('setProgram', view.depotId, p); };
  const beacons = [...game.beacons].sort((a, b) => a.n - b.n), numbers = new Map(beacons.map((b) => [b.id, b.n]));
  const v = view.vehicle;

  const taken = (col: number, row: number) => prog.chips.some((c) => c.col === col && c.row === row);
  const free = () => {
    for (let row = 0; row < BOARD.rows; row++) for (let col = 0; col < BOARD.cols; col++) if (!taken(col, row)) return { col, row };
    return null;
  };
  const add = (kind: ChipKind, at = free()) => {
    if (!at || taken(at.col, at.row)) return;
    const id = Math.max(0, ...prog.chips.map((c) => c.id)) + 1, def = CHIPS[kind];
    const chip: Chip = { id, kind, ...at, ...(def.setting === 'beacon' ? (beacons[0] ? { beacon: beacons[0].id } : { home: true }) : {}), ...(def.setting === 'secs' ? { secs: 5 } : {}), ...(def.setting === 'dig' ? { dir: 1, aim: 0 } : {}) };
    edit({ ...prog, chips: [...prog.chips, chip], start: prog.start ?? id });
  };
  const change = (id: number, patch: Partial<Chip>) => edit({ ...prog, chips: prog.chips.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const remove = (id: number) => edit({ chips: prog.chips.filter((c) => c.id !== id), wires: prog.wires.filter((w) => w.from !== id && w.to !== id), start: prog.start === id ? null : prog.start });
  const connect = (to: number) => {
    if (!pending) return;
    if (pending.pin === 'start') edit({ ...prog, start: to });
    else {
      const wire = { from: pending.from, pin: pending.pin, to };
      edit({ ...prog, wires: [...prog.wires.filter((w) => !(w.from === wire.from && w.pin === wire.pin)), wire] });
    }
    setPending(null);
  };
  const unwire = (r: Run) => {
    if (r.pin === 'start') edit({ ...prog, start: null });
    else edit({ ...prog, wires: prog.wires.filter((o) => !(o.from === r.from && o.pin === r.pin)) });
  };

  const local = (e: { clientX: number; clientY: number }) => {
    const r = boardRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onMove = (e: React.PointerEvent) => {
    const p = local(e);
    setMouse(p);
    if (moving) setMoving({ ...moving, x: p.x, y: p.y });
  };
  const onUp = (e: React.PointerEvent) => {
    if (!moving) return;
    const p = local(e), at = socketNear({ x: p.x - moving.dx + CHIP_W / 2, y: p.y - moving.dy + CHIP_H / 2 });
    setMoving(null);
    if (at && !taken(at.col, at.row)) change(moving.id, at);
  };
  // Dragging a part in from the tray: it only becomes a drag once the pointer moves, so a plain
  // click still plugs it into the first free socket. The window's listeners call the latest
  // render's drop (the program may have changed since the press).
  const drop = useRef<(kind: ChipKind, e: PointerEvent) => void>(() => {});
  drop.current = (kind, e) => {
    const at = boardRef.current && socketNear(local(e));
    if (at) add(kind, at);
  };
  const dragged = useRef(false);
  const press = (kind: ChipKind, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    dragged.current = false;
    const move = (m: PointerEvent) => {
      if (!dragged.current && Math.hypot(m.clientX - x0, m.clientY - y0) < 5) return;
      dragged.current = true;
      setPlacing({ kind, x: m.clientX, y: m.clientY });
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (dragged.current) drop.current(kind, u);
      setPlacing(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  // Running a wire: press on a pin (or an interrupt) and drag; letting go over a chip plugs it in
  // there (a plain click, without dragging, drops it, even on its own chip), anywhere else drops
  // it. As with parts, the window's listeners call the latest render's drop.
  const chipUnder = (e: { clientX: number; clientY: number }) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.board .chip');
    return el ? Number(el.dataset.id) : null;
  };
  const wireDrop = useRef<(e: PointerEvent) => void>(() => {});
  wireDrop.current = (e) => { const to = chipUnder(e); if (to !== null) connect(to); else setPending(null); };
  const wireDragged = useRef(false);
  const startWire = (from: number, pin: Pin, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setPending({ from, pin });
    setMouse(local(e));
    setOver(null);
    const x0 = e.clientX, y0 = e.clientY;
    wireDragged.current = false;
    const move = (m: PointerEvent) => {
      if (Math.hypot(m.clientX - x0, m.clientY - y0) >= 5) wireDragged.current = true;
      setMouse(local(m));
      setOver(chipUnder(m));
    };
    const up = (u: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setOver(null);
      if (wireDragged.current) wireDrop.current(u); else setPending(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  // Esc drops a wire being run (before the HUD's own Esc, which closes the board).
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape' && pendingRef.current) { setPending(null); e.stopImmediatePropagation(); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const status = !v ? 'No vehicle out at this depot: the program runs on the next one built here'
    : v.driven ? 'Paused: you have the wheel. It carries on when you get out'
      : v.running ? `Running: ${(() => { const c = prog.chips.find((o) => o.id === v.chip); return c ? chipLabel(c, numbers) : '…'; })()}`
        : v.halted ? `Halted: ${v.halted}` : 'Stopped';
  // The player's wires, and the Start interrupt's (the program's start).
  const runs = useMemo<Run[]>(() => [...prog.wires, ...(prog.start !== null ? [{ from: RAIL, pin: 'start' as const, to: prog.start }] : [])], [prog]);
  const laid = useMemo(() => layWires(prog.chips, runs), [prog, runs]);
  // A wire being run starts from its pin's first hole (it's routed properly once it's plugged in).
  const pendingFrom = (() => {
    if (!pending) return null;
    if (pending.from === RAIL) return cellPt(railHole(pending.pin));
    const c = prog.chips.find((o) => o.id === pending.from);
    return c ? cellPt(legHoles(c, pinLeg(c.kind, pending.pin as Signal))[0]) : null;
  })();
  // The socket a chip being dragged would land in, lit on the board.
  const hot = (() => {
    if (placing && boardRef.current) return socketNear(local({ clientX: placing.x, clientY: placing.y }));
    if (moving) return socketNear({ x: moving.x - moving.dx + CHIP_W / 2, y: moving.y - moving.dy + CHIP_H / 2 });
    return null;
  })();
  const hotFree = hot && (!taken(hot.col, hot.row) || prog.chips.some((c) => c.id === moving?.id && c.col === hot.col && c.row === hot.row));
  return (
    <div className="board-panel panel">
      <div className="tech-head">
        <h3>Circuit board</h3>
        <span className="sub">{v ? v.name : 'Depot program'}</span>
        <span className={`status ${v?.running ? (v.driven ? 'paused' : 'running') : v?.halted ? 'halted' : ''}`}><i className="led" />{status}</span>
        {v && (v.running
          ? <button onClick={() => sim.call('runProgram', view.depotId, false)}>Stop</button>
          : <button className="run" disabled={!!view.error} title={view.error ?? undefined} onClick={() => sim.call('runProgram', view.depotId, true)}>Run</button>)}
        <button className="quiet" onClick={onClose}>Close</button>
      </div>
      <div className="board-body">
        <div className="tray">
          <h4>Parts</h4>
          {TRAY.map((kind) => {
            const def = CHIPS[kind], unfit = (def.needs === 'drill' && !view.fit.drill) || (def.needs === 'tank' && !view.fit.tank);
            return (
              <button key={kind} className={`part${unfit ? ' unfit' : ''}`} disabled={!free()} onPointerDown={(e) => press(kind, e)}
                onClick={() => { if (!dragged.current) add(kind); dragged.current = false; }}
                title={`${def.blurb}${unfit ? ` (needs a vehicle with a ${def.needs})` : ''}. Drag it onto a socket.`}>
                <b>{def.name}</b>
                <span>{def.pins.map((p) => SIGNAL_NAMES[p]).join(' · ') || (kind === 'halt' ? 'stops' : 'returns')}</span>
              </button>
            );
          })}
          <p className="hint">Beacons: {beacons.length ? beacons.map((b) => `B${b.n}`).join(', ') : <>none yet (<kbd>N</kbd>)</>}</p>
        </div>
        <div className={`board${pending ? ' wiring' : ''}`} ref={boardRef} style={{ width: WIDTH, height: HEIGHT }}
          onPointerMove={onMove} onPointerUp={onUp}>
          <svg className="print" width={WIDTH} height={HEIGHT}>
            <defs>
              <pattern id="bb-holes" x={O - P / 2} y={O - P / 2} width={P} height={P} patternUnits="userSpaceOnUse">
                <rect x={P / 2 - 2.2} y={P / 2 - 2.2} width={4.4} height={4.4} rx={0.7} fill="#8c8273" />
                <rect x={P / 2 - 1.8} y={P / 2 - 2} width={3.6} height={3.6} rx={0.5} fill="#1c1814" />
              </pattern>
            </defs>
            {/* The interrupt rail: each signal's label, then the one hole its wire plugs into */}
            <text className="silk" x={hx(0) - 2} y={hy(G.railRow) + 3}>INTERRUPTS</text>
            {RAIL_UI.map((pin) => <Holes key={pin} i0={railLabel(pin) + 4} j0={G.railRow} i1={railLabel(pin) + 4} j1={G.railRow} />)}
            {[...Array(BOARD.rows)].map((_, row) => (
              <g key={row}>
                {/* The row's power rails: Vcc (red) over GND (blue) */}
                <line className="stripe red" x1={hx(RAIL_I0) - P / 2} x2={hx(RAIL_I1) + P / 2} y1={hy(vccRow(row)) - P / 2 - 1} y2={hy(vccRow(row)) - P / 2 - 1} />
                <line className="stripe blue" x1={hx(RAIL_I0) - P / 2} x2={hx(RAIL_I1) + P / 2} y1={hy(gndRow(row)) + P / 2 + 1} y2={hy(gndRow(row)) + P / 2 + 1} />
                <text className="silk rail-name red" x={hx(0) - 2} y={hy(vccRow(row)) + 3}>VCC</text>
                <text className="silk rail-name blue" x={hx(0) - 2} y={hy(gndRow(row)) + 3}>GND</text>
                <Holes i0={RAIL_I0} j0={vccRow(row)} i1={RAIL_I1} j1={gndRow(row)} />
                {/* Each socket: a strip for the chip's top legs and its power jumpers, and one for
                    its bottom legs and the rows its wires plug into; none under the chip */}
                {[...Array(BOARD.cols)].map((_, col) => {
                  const i0 = chipCol0(col), i1 = i0 + G.legs - 1, t = chipTop(row), b = chipBottom(row);
                  return (
                    <g key={col}>
                      <Holes i0={i0} j0={t - 1} i1={i1} j1={t} />
                      <Holes i0={i0} j0={b} i1={i1} j1={b + G.plug} />
                    </g>
                  );
                })}
              </g>
            ))}
            {hot && (() => { const s = socketAt(hot.col, hot.row); return <rect className={`hot${hotFree ? '' : ' bad'}`} x={s.x - 3} y={s.y - P - 3} width={CHIP_W + 6} height={CHIP_H + P + 6} rx={4} />; })()}
            {/* Column numbers, under every fifth column of holes (and the first) */}
            {[...Array(BOARD.cols * G.legs)].map((_, n) => {
              const at = n + 1, i = chipCol0(Math.floor(n / G.legs)) + (n % G.legs);
              return at === 1 || at % 5 === 0 ? <text key={n} className="silk num" x={hx(i)} y={hy(NUM_ROW) - 2}>{at}</text> : null;
            })}
          </svg>
          <svg width={WIDTH} height={HEIGHT}>
            {prog.chips.filter((c) => c.id !== moving?.id).map((c) => {
              const { vcc, gnd } = powerWires(c);
              return (
                <g key={c.id} className="power">
                  <Wire pts={vcc.map(cellPt)} colour="#d23a2a" />
                  <Wire pts={gnd.map(cellPt)} colour="#26262a" />
                </g>
              );
            })}
            {runs.map((r, n) => laid[n] && <Wire key={`${r.from}:${r.pin}`} pts={laid[n]!} colour={WIRE_COLOUR[r.pin]} onClick={() => unwire(r)} />)}
            {pending && pendingFrom && <Wire className="pending" pts={[pendingFrom, { x: pendingFrom.x, y: pendingFrom.y + P }, { x: mouse.x, y: pendingFrom.y + P }, mouse]} colour={WIRE_COLOUR[pending.pin]} />}
            {RAIL_UI.map((pin) => {
              const x = hx(railLabel(pin)), y = hy(G.railRow);
              return (
                <g key={pin} className={`terminal rail-pin${pending?.from === RAIL && pending.pin === pin ? ' armed' : ''}`} onPointerDown={(e) => startWire(RAIL, pin, e)}
                  aria-label={pin === 'start' ? 'Start: wire it to the chip to start on' : undefined}>
                  <rect className="hit" x={x - P / 2} y={y - P / 2 - 2} width={5.5 * P} height={P + 4} rx={3} />
                  <text x={x - 3} y={y + 3.5} fill={WIRE_COLOUR[pin]}>{PIN_NAMES[pin]}</text>
                </g>
              );
            })}
          </svg>
          {prog.chips.map((c) => {
            const def = CHIPS[c.kind], s = socketAt(c.col, c.row), drag = moving?.id === c.id;
            const pos = drag ? { left: moving.x - moving.dx, top: moving.y - moving.dy } : { left: s.x, top: s.y };
            const lit = v?.running && v.chip === c.id, held = v?.running && v.resume === c.id;
            return (
              <div key={c.id} className={`chip ${c.kind}${lit ? ' lit' : ''}${held ? ' held' : ''}${drag ? ' moving' : ''}${pending ? ' target' : ''}${over === c.id ? ' over' : ''}`}
                data-id={c.id} style={{ ...pos, width: CHIP_W, height: CHIP_H }}>
                {[...Array(G.legs)].map((_, n) => <i key={`t${n}`} className="leg top" style={{ left: legX(n) - 2.5 }} />)}
                {[...Array(G.legs)].map((_, n) => <i key={`b${n}`} className="leg bottom" style={{ left: legX(n) - 2.5 }} />)}
                <div className="body">
                  <span className="pwr" style={{ left: legX(0) }}>Vcc</span>
                  <span className="pwr last" style={{ left: legX(G.legs - 1) }}>GND</span>
                  <header onPointerDown={(e) => { if (pending) return; const p = local(e); setMoving({ id: c.id, dx: p.x - s.x, dy: p.y - s.y, x: p.x, y: p.y }); }}>
                    <b>{def.name}</b>
                    <button className="x" title="Pull it out" onClick={(e) => { e.stopPropagation(); remove(c.id); }}>×</button>
                  </header>
                  <div className="setting" onClick={(e) => e.stopPropagation()}>
                    {def.setting === 'beacon' && (
                      <select value={c.home ? 'home' : c.beacon ?? ''} title="Where to drive: a beacon, or home onto its depot"
                        onChange={(e) => change(c.id, e.target.value === 'home' ? { home: true, beacon: undefined } : { home: undefined, beacon: Number(e.target.value) })}>
                        {!c.home && (c.beacon === undefined || !numbers.has(c.beacon)) ? <option value="">no beacon</option> : null}
                        <option value="home">Home</option>
                        {beacons.map((b) => <option key={b.id} value={b.id}>Beacon {b.n}</option>)}
                      </select>
                    )}
                    {def.setting === 'secs' && (
                      <span className="secs">
                        <button onClick={() => change(c.id, { secs: Math.max(1, (c.secs ?? 5) - 1) })}>−</button>
                        <b>{c.secs ?? 5}s</b>
                        <button onClick={() => change(c.id, { secs: Math.min(60, (c.secs ?? 5) + 1) })}>+</button>
                      </span>
                    )}
                    {def.setting === 'dig' && (
                      <span className="dig">
                        <button title="Which way to dig" onClick={() => change(c.id, { dir: (c.dir ?? 1) > 0 ? -1 : 1 })}>{(c.dir ?? 1) > 0 ? 'right →' : '← left'}</button>
                        <button title="Level, or a gentle slope up or down" onClick={() => change(c.id, { aim: ((((c.aim ?? 0) + 2) % 3) - 1) as -1 | 0 | 1 })}>{['↘ down', '→ level', '↗ up'][(c.aim ?? 0) + 1]}</button>
                      </span>
                    )}
                    {!def.setting && <small>{def.blurb}</small>}
                  </div>
                  <span className="part-no">CK74{PART_NO[c.kind]}</span>
                  <i className="dot" />
                  <span className="in" title="Input: wire a signal here" style={{ left: legX(0) }}>IN</span>
                  {def.pins.map((pin, n) => (
                    <span key={pin} className={`pin${n === def.pins.length - 1 ? ' last' : ''}${pending?.from === c.id && pending.pin === pin ? ' armed' : ''}`}
                      style={{ left: legX(pinLeg(c.kind, pin)), color: WIRE_COLOUR[pin] }}
                      onPointerDown={(e) => startWire(c.id, pin, e)}>
                      {SIGNAL_NAMES[pin]}
                    </span>
                  ))}
                </div>
                {def.pins.map((pin) => (
                  <i key={pin} className={`pin-leg${pending?.from === c.id && pending.pin === pin ? ' armed' : ''}`} style={{ left: legX(pinLeg(c.kind, pin)) - 6 }}
                    onPointerDown={(e) => startWire(c.id, pin, e)} />
                ))}
              </div>
            );
          })}
        </div>
      </div>
      {/* On the page itself: the panel is transformed, which would make `fixed` relative to it. */}
      {placing && createPortal(<div className="chip-ghost" style={{ left: placing.x, top: placing.y }}><b>{CHIPS[placing.kind].name}</b></div>, document.body)}
      <p className={`board-foot${view.error ? ' bad' : ''}`}>
        {pending ? `Wiring ${PIN_NAMES[pending.pin]}: let go over the chip it leads to`
          : view.error ? `Can't run yet: ${view.error}.` : 'Ready to run. Drag from a pin to a chip to wire it; click a wire to pull it out; drag a chip by its label to move it.'}
      </p>
    </div>
  );
}
