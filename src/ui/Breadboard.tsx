import { useEffect, useRef, useState } from 'react';
import { BOARD, CHIPS, RAIL, RAIL_PINS, SIGNAL_NAMES, chipLabel, type Chip, type ChipKind, type Jumper, type Program, type Signal } from '../game/program';
import type { HudState } from '../worker/protocol';
import { sim } from './sim';

/**
 * Board layout (px): the interrupt rail along the top, then a grid of chip sockets. A chip's input
 * terminal is on its left; its pins are down its right side.
 */
const L = { pad: 28, railY: 18, railH: 34, top: 82, sw: 212, sh: 124, cw: 168, ch: 100, pinY: 34, pinStep: 22, inY: 50 };
const WIDTH = L.pad * 2 + BOARD.cols * L.sw - (L.sw - L.cw) + 30, HEIGHT = L.top + BOARD.rows * L.sh - (L.sh - L.ch) + 18;
const socketAt = (col: number, row: number) => ({ x: L.pad + col * L.sw, y: L.top + row * L.sh });
const pinAt = (c: Chip, pin: Signal) => { const s = socketAt(c.col, c.row); return { x: s.x + L.cw + 9, y: s.y + L.pinY + CHIPS[c.kind].pins.indexOf(pin) * L.pinStep }; };
const railPinAt = (pin: Signal) => ({ x: L.pad + 150 + RAIL_PINS.indexOf(pin) * 120, y: L.railY + L.railH + 8 });
const inputAt = (c: Chip) => { const s = socketAt(c.col, c.row); return { x: s.x - 9, y: s.y + L.inY }; };
/** A jumper's colour, by what its signal means. */
const WIRE_COLOUR: Record<Signal, string> = { arrived: '#6fd04a', full: '#f0a030', empty: '#4aa8ff', dry: '#5fe0d8', timer: '#e8e0d0', stuck: '#ff5a3a' };
/**
 * A jumper's path: out of the pin, sagging a little, into the input terminal. One running back to
 * a chip to the left of it goes round under the row (`under`: the gap below the lower chip's row).
 */
function wirePath(a: { x: number; y: number }, b: { x: number; y: number }, under?: number) {
  if (under !== undefined && b.x < a.x - 10) {
    const r = 26;
    return `M${a.x} ${a.y} C${a.x + r * 2} ${a.y}, ${a.x + r * 2} ${under}, ${a.x} ${under} L${b.x} ${under} C${b.x - r * 2} ${under}, ${b.x - r * 2} ${b.y}, ${b.x} ${b.y}`;
  }
  const dx = Math.max(16, Math.abs(b.x - a.x) * 0.45), sag = 10 + Math.abs(b.x - a.x) * 0.05;
  return `M${a.x} ${a.y} C${a.x + dx} ${a.y + sag}, ${b.x - dx} ${b.y + sag}, ${b.x} ${b.y}`;
}
/** The gap under the lower of two rows of chips, where wires running back go. */
const underRows = (r0: number, r1: number) => socketAt(0, Math.max(r0, r1)).y + L.ch + (L.sh - L.ch) / 2;
const TRAY: ChipKind[] = ['drive', 'dig', 'home', 'unload', 'fill', 'wait', 'halt', 'resume'];

/**
 * The breadboard (Game.programming): a depot's vehicle program, laid out as bakelite chips plugged
 * into a wooden board and joined with jumper wires (see program.ts). Click a part in the tray to
 * plug it in; drag a chip by its label to move it; click a pin, then a chip, to wire it up (click
 * a wire to pull it out); ★ marks the chip to start on. Each edit goes to the game at once.
 */
export function Breadboard({ game, onClose }: { game: HudState; onClose: () => void }) {
  const view = game.program!;
  const [prog, setProg] = useState<Program>(view.program);
  const [pending, setPending] = useState<{ from: number; pin: Signal } | null>(null);
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [moving, setMoving] = useState<{ id: number; dx: number; dy: number; x: number; y: number } | null>(null);
  const boardRef = useRef<HTMLDivElement>(null);
  // A new depot's program: start from what the game has.
  const depot = useRef(view.depotId);
  useEffect(() => { if (depot.current !== view.depotId) { depot.current = view.depotId; setProg(view.program); } }, [view.depotId, view.program]);
  const edit = (p: Program) => { setProg(p); sim.call('setProgram', view.depotId, p); };
  const beacons = [...game.beacons].sort((a, b) => a.n - b.n), numbers = new Map(beacons.map((b) => [b.id, b.n]));
  const v = view.vehicle;

  const free = () => {
    for (let row = 0; row < BOARD.rows; row++) for (let col = 0; col < BOARD.cols; col++) if (!prog.chips.some((c) => c.col === col && c.row === row)) return { col, row };
    return null;
  };
  const add = (kind: ChipKind) => {
    const at = free();
    if (!at) return;
    const id = Math.max(0, ...prog.chips.map((c) => c.id)) + 1, def = CHIPS[kind];
    const chip: Chip = { id, kind, ...at, ...(def.setting === 'beacon' && beacons[0] ? { beacon: beacons[0].id } : {}), ...(def.setting === 'secs' ? { secs: 5 } : {}), ...(def.setting === 'dig' ? { dir: 1, aim: 0 } : {}) };
    edit({ ...prog, chips: [...prog.chips, chip], start: prog.start ?? id });
  };
  const change = (id: number, patch: Partial<Chip>) => edit({ ...prog, chips: prog.chips.map((c) => (c.id === id ? { ...c, ...patch } : c)) });
  const remove = (id: number) => edit({ chips: prog.chips.filter((c) => c.id !== id), wires: prog.wires.filter((w) => w.from !== id && w.to !== id), start: prog.start === id ? null : prog.start });
  const connect = (to: number) => {
    if (!pending) return;
    const wires = prog.wires.filter((w) => !(w.from === pending.from && w.pin === pending.pin));
    edit({ ...prog, wires: [...wires, { ...pending, to }] });
    setPending(null);
  };
  const unwire = (w: Jumper) => edit({ ...prog, wires: prog.wires.filter((o) => o !== w) });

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
    const p = local(e), col = Math.round((p.x - moving.dx - L.pad) / L.sw), row = Math.round((p.y - moving.dy - L.top) / L.sh);
    setMoving(null);
    if (col < 0 || row < 0 || col >= BOARD.cols || row >= BOARD.rows || prog.chips.some((c) => c.col === col && c.row === row)) return;
    change(moving.id, { col, row });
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
  const pendingFrom = pending && (pending.from === RAIL ? railPinAt(pending.pin) : (() => { const c = prog.chips.find((o) => o.id === pending.from); return c && pinAt(c, pending.pin); })());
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
              <button key={kind} className={`part${unfit ? ' unfit' : ''}`} disabled={!free()} onClick={() => add(kind)}
                title={`${def.blurb}${unfit ? ` (needs a vehicle with a ${def.needs})` : ''}`}>
                <b>{def.name}</b>
                <span>{def.pins.map((p) => SIGNAL_NAMES[p]).join(' · ') || (kind === 'halt' ? 'stops' : 'returns')}</span>
              </button>
            );
          })}
          <p className="hint">Beacons: {beacons.length ? beacons.map((b) => `B${b.n}`).join(', ') : <>none yet (<kbd>N</kbd>)</>}</p>
        </div>
        <div className={`board${pending ? ' wiring' : ''}`} ref={boardRef} style={{ width: WIDTH, height: HEIGHT }}
          onPointerMove={onMove} onPointerUp={onUp} onClick={(e) => { if (e.target === e.currentTarget) setPending(null); }}>
          <div className="rail" style={{ left: L.pad, top: L.railY, width: WIDTH - L.pad * 2, height: L.railH }}>
            <span>Interrupts</span>
          </div>
          {[...Array(BOARD.cols * BOARD.rows)].map((_, n) => {
            const s = socketAt(n % BOARD.cols, Math.floor(n / BOARD.cols));
            return <div key={n} className="socket" style={{ left: s.x, top: s.y, width: L.cw, height: L.ch }} />;
          })}
          <svg width={WIDTH} height={HEIGHT}>
            {prog.wires.map((w, n) => {
              const to = prog.chips.find((c) => c.id === w.to), src = prog.chips.find((o) => o.id === w.from);
              const from = w.from === RAIL ? railPinAt(w.pin) : src && pinAt(src, w.pin);
              if (!to || !from) return null;
              const d = wirePath(from, inputAt(to), src ? underRows(src.row, to.row) : undefined);
              return (
                <g key={n} className="jumper" onClick={() => unwire(w)}>
                  <path className="hit" d={d} />
                  <path className="shadow" d={d} />
                  <path d={d} stroke={WIRE_COLOUR[w.pin]} />
                </g>
              );
            })}
            {pending && pendingFrom && <path className="pending" d={wirePath(pendingFrom, mouse)} stroke={WIRE_COLOUR[pending.pin]} />}
            {RAIL_PINS.map((pin) => {
              const p = railPinAt(pin);
              return (
                <g key={pin} className={`terminal rail-pin${pending?.from === RAIL && pending.pin === pin ? ' armed' : ''}`} onClick={() => setPending({ from: RAIL, pin })}>
                  <line x1={p.x} y1={L.railY + L.railH - 4} x2={p.x} y2={p.y} />
                  <circle cx={p.x} cy={p.y} r={6} fill={WIRE_COLOUR[pin]} />
                  <text x={p.x + 10} y={L.railY + L.railH / 2 + 4}>{SIGNAL_NAMES[pin]}</text>
                </g>
              );
            })}
          </svg>
          {prog.chips.map((c) => {
            const def = CHIPS[c.kind], s = socketAt(c.col, c.row), drag = moving?.id === c.id;
            const pos = drag ? { left: moving.x - moving.dx, top: moving.y - moving.dy } : { left: s.x, top: s.y };
            const lit = v?.running && v.chip === c.id, held = v?.running && v.resume === c.id;
            return (
              <div key={c.id} className={`chip ${c.kind}${lit ? ' lit' : ''}${held ? ' held' : ''}${drag ? ' moving' : ''}${pending ? ' target' : ''}`}
                style={{ ...pos, width: L.cw, height: L.ch }} onClick={() => connect(c.id)}>
                <i className="in" title="Input: wire a pin here" />
                <header onPointerDown={(e) => { if (pending) return; const p = local(e); setMoving({ id: c.id, dx: p.x - s.x, dy: p.y - s.y, x: p.x, y: p.y }); }}>
                  <i className="led" />
                  <b>{def.name}</b>
                  <button className={`star${prog.start === c.id ? ' on' : ''}`} title="Start here" onClick={(e) => { e.stopPropagation(); edit({ ...prog, start: c.id }); }}>★</button>
                  <button className="x" title="Pull it out" onClick={(e) => { e.stopPropagation(); remove(c.id); }}>×</button>
                </header>
                <div className="setting" onClick={(e) => e.stopPropagation()}>
                  {def.setting === 'beacon' && (
                    <select value={c.beacon ?? ''} onChange={(e) => change(c.id, { beacon: Number(e.target.value) })}>
                      {c.beacon === undefined || !numbers.has(c.beacon) ? <option value="">no beacon</option> : null}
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
                {def.pins.map((pin, n) => (
                  <span key={pin} className={`pin${pending?.from === c.id && pending.pin === pin ? ' armed' : ''}`} style={{ top: L.pinY + n * L.pinStep - 8 }}
                    onClick={(e) => { e.stopPropagation(); setPending({ from: c.id, pin }); }}>
                    {SIGNAL_NAMES[pin]}<i style={{ background: WIRE_COLOUR[pin] }} />
                  </span>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      <p className={`board-foot${view.error ? ' bad' : ''}`}>
        {pending ? `Wiring ${SIGNAL_NAMES[pending.pin]}: click the chip it leads to (Esc to drop it)`
          : view.error ? `Can't run yet: ${view.error}.` : 'Ready to run. Click a wire to pull it out; drag a chip by its label to move it.'}
      </p>
    </div>
  );
}
