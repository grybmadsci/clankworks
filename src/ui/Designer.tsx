// The vehicle design panel, opened by clicking a depot (or Vehicle, V): a blueprint of the vehicle
// on a drafting sheet, redrawn as the parts are picked from the list beside it, with its figures
// along the bottom and the Build lever.
import { metres } from '../config';
import { useEffect, useState } from 'react';
import { BOILER, DEFAULT_DESIGN, VEHICLE, VEHICLE_PARTS, type VehicleDesign, type VehiclePart, type VehicleStats, axleY, partTech, refitCost, vehicleGeom, vehicleStats, wheelRadii } from '../game/tech';
import type { HudState } from '../worker/protocol';
import { Chips, affords } from './resources';
import { sim } from './sim';

type Slot = keyof VehicleDesign;
/** The parts list, in order: each slot's heading, its callout letter on the drawing, and its choices. */
const SLOTS: { slot: Slot; label: string; tag: string; choices: { value: VehicleDesign[Slot]; part: VehiclePart }[] }[] = [
  { slot: 'length', label: 'Chassis', tag: 'A', choices: [{ value: 'short', part: VEHICLE_PARTS.length.short }, { value: 'long', part: VEHICLE_PARTS.length.long }] },
  { slot: 'frame', label: 'Frame', tag: 'B', choices: [{ value: 'light', part: VEHICLE_PARTS.frame.light }, { value: 'heavy', part: VEHICLE_PARTS.frame.heavy }] },
  { slot: 'cargo', label: 'Cargo', tag: 'C', choices: [{ value: 'small', part: VEHICLE_PARTS.cargo.small }, { value: 'large', part: VEHICLE_PARTS.cargo.large }, { value: 'tank', part: VEHICLE_PARTS.cargo.tank }] },
  { slot: 'drill', label: 'Drill', tag: 'D', choices: [{ value: 'none', part: VEHICLE_PARTS.drill.none }, { value: 'light', part: VEHICLE_PARTS.drill.light }, { value: 'heavy', part: VEHICLE_PARTS.drill.heavy }] },
  { slot: 'engine', label: 'Engine', tag: 'E', choices: [{ value: 'light', part: VEHICLE_PARTS.engine.light }, { value: 'heavy', part: VEHICLE_PARTS.engine.heavy }] },
  { slot: 'droneBay', label: 'Drone bay', tag: 'F', choices: [{ value: false, part: VEHICLE_PARTS.droneBay.false }, { value: true, part: VEHICLE_PARTS.droneBay.true }] },
];
/** The slope a vehicle cuts aiming its drill fully up (degrees): it has to climb that to follow its own ramp. */
const RAMP = 26;

/** A drawing number for the title block, from the design: e.g. CW-SL-1L1L0. */
const drawingNo = (d: VehicleDesign) =>
  `CW-${d.length[0].toUpperCase()}${d.frame[0].toUpperCase()}-${d.cargo === 'large' ? 2 : d.cargo === 'tank' ? 'T' : 1}${d.drill[0].toUpperCase()}${d.engine === 'heavy' ? 2 : 1}${d.engine[0].toUpperCase()}${d.droneBay ? 1 : 0}`;

/** Whether the design panel offers a part yet: the ones that need research are hidden until it's done. */
const offered = (game: HudState, slot: Slot, value: VehicleDesign[Slot]) => {
  const id = partTech(slot, value);
  return !id || game.researched.includes(id);
};
/** A depot's last design, with any part not (or no longer) offered put back to the default. */
const startFrom = (game: HudState, d: VehicleDesign): VehicleDesign => {
  const out = { ...DEFAULT_DESIGN, ...d };
  for (const s of Object.keys(out) as Slot[]) if (!offered(game, s, out[s])) (out as Record<Slot, unknown>)[s] = DEFAULT_DESIGN[s];
  return out;
};

export function Designer({ game, onClose }: { game: HudState; onClose: () => void }) {
  const info = game.designer!;
  // Parked on the depot, its vehicle is refitted rather than a new one built.
  const refit = info.refit, job = info.job;
  const [design, setDesign] = useState<VehicleDesign>(() => startFrom(game, refit?.design ?? info.design));
  const [name, setName] = useState('');
  const [hover, setHover] = useState<Slot | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Another depot clicked while the panel is open: start from that depot's design.
  useEffect(() => { setDesign(startFrom(game, refit?.design ?? info.design)); }, [info.depotId, refit?.name]);
  const stats = vehicleStats(design, game.bucketSize);
  const change = refit ? refitCost(vehicleStats(refit.design, game.bucketSize).cost, stats.cost) : null;
  const same = !!refit && JSON.stringify(refit.design) === JSON.stringify(design);
  // Why the Build (or Refit) lever won't go, if it won't: shown beside it, so it never looks live when it isn't.
  const blocked = job ? 'Depot busy'
    : refit?.unloading ? 'Still unloading'
    : info.out && !refit ? `${info.out} is out`
    : stats.errors.length ? 'Design not valid'
    : refit && same ? 'Nothing changed'
    : !affords(game, refit ? change!.pay : stats.cost) ? 'Not enough materials'
    : null;
  const can = !blocked;
  // The parts a fault is between, marked on the drawing and in the list.
  const bad = new Set(stats.faults.flatMap((f) => f.slots));
  const pick = (slot: Slot, value: VehicleDesign[Slot]) => setDesign((d) => ({ ...d, [slot]: value }));
  const build = () => {
    if (!can) return;
    if (refit) sim.call('refitVehicle', design, info.depotId);
    else sim.call('buildVehicle', design, info.depotId, name.trim() || undefined);
    onClose();
  };
  return (
    <div className="designer panel">
      <div className="tech-head">
        <h3>Vehicle Design Bureau</h3>
        <span className="sub">{refit ? `Refit ${refit.name}: change its parts, paying for what's added and getting back what comes off` : 'Draw up a vehicle, then build it at this depot'}</span>
        {game.researched.includes('programming') && <button className="quiet" onClick={() => sim.call('openProgram', info.depotId)}>Program</button>}
        <button className="quiet" onClick={onClose}>Close <kbd>Esc</kbd></button>
      </div>
      <div className="designer-body">
        <div className="sheet">
          <Blueprint design={design} stats={stats} hover={hover} bad={bad} />
          <p className="note">{note ?? (stats.errors[0] ? <b>{stats.errors[0]}</b> : 'Pick the parts from the list. Hover one to see it on the drawing.')}</p>
          <div className="title-block">
            <div className="tb-firm">Clankworks · Rustbucket Logistics<small>Vehicle division</small></div>
            <label className="tb-name"><small>Name</small>
              <input value={refit ? refit.name : name} disabled={!!refit} maxLength={20} placeholder={info.nextName} spellCheck={false} onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') build(); if (e.key !== 'Escape') e.stopPropagation(); }} />
            </label>
            <div><small>Dwg no.</small>{drawingNo(design)}</div>
            <div><small>Scale</small>1 : 20</div>
            <div><small>Sheet</small>1 of 1</div>
          </div>
          {job ? <div className="stamp">{job.kind === 'build' ? 'Building' : job.kind === 'refit' ? 'Refitting' : 'Recovering'} {job.name}<small>{Math.floor(job.progress * 100)}% done</small></div>
            : info.out && !refit ? <div className="stamp">{info.out} is out<small>One vehicle per depot: park it here to refit it, recover it, or scrap it to build another</small></div>
            : stats.faults.length > 0 && (
              <div className="stamp reject">Won't build
                {stats.faults.map((f) => <small key={f.text}>{f.text}</small>)}
              </div>
            )}
        </div>
        <div className="parts">
          {SLOTS.map(({ slot, label, tag, choices }) => (
            <section key={slot} onMouseEnter={() => setHover(slot)} onMouseLeave={() => { setHover(null); setNote(null); }}>
              <h4><i>{tag}</i>{label}</h4>
              <div className="choices">
                {choices.filter(({ value }) => offered(game, slot, value)).map(({ value, part }) => (
                  <button key={String(value)} className={design[slot] === value ? (bad.has(slot) ? 'on bad' : 'on') : ''} onClick={() => pick(slot, value)}
                    onMouseEnter={() => setNote(`${part.name}: ${part.blurb}`)}>
                    <strong>{part.name}</strong>
                    <span className="part-cost">{Object.keys(part.cost).length ? <Chips game={game} cost={part.cost} /> : <em>—</em>}</span>
                    <span className="mass">{part.payload ? `rated ${part.payload} t` : part.deckSpace ? `${part.deckSpace} deck slots` : `${part.mass.toFixed(1)} t`}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
      <Specs stats={stats} />
      <div className="tech-detail designer-act">
        <div>
          <h4>{refit?.name ?? (name.trim() || info.nextName)} <small>{stats.wheels} axles · {stats.mass.toFixed(1)} t</small></h4>
          <p>{job ? `The depot is ${job.kind === 'build' ? 'building' : job.kind === 'refit' ? 'refitting' : 'recovering'} ${job.name}.`
            : refit?.unloading ? `${refit.name} is still unloading.`
            : info.out && !refit ? `${info.out} is out from this depot.`
            : stats.errors.length ? stats.errors.join(' ')
            : refit && same ? `Pick the parts to change on ${refit.name}.`
            : blocked ? `Not enough materials: the ${refit ? 'refit' : 'vehicle'} needs what's marked red.`
            : climbNote(stats)}</p>
        </div>
        <div className="act">
          {change ? (
            <span className="cost">
              {Object.keys(change.pay).length ? <Chips game={game} cost={change.pay} /> : <em>—</em>}
              {Object.keys(change.back).length > 0 && <span className="refund">back <Chips game={game} cost={change.back} /></span>}
            </span>
          ) : <span className="cost"><Chips game={game} cost={stats.cost} /></span>}
          {info.recoverable && info.out && (
            <button title={`Bring ${info.out} home: whatever it's carrying is dumped where it stands`}
              onClick={() => { sim.call('recoverVehicle', info.depotId); onClose(); }}>Recover {info.out}</button>
          )}
          <button className="go" disabled={!can} title={blocked ?? undefined} onClick={build}>{refit ? 'Refit' : 'Build'}{blocked && <small>{blocked}</small>}</button>
        </div>
      </div>
    </div>
  );
}

/** A line on how it will cope with the ramps it cuts, empty and fully laden. */
function climbNote(s: VehicleStats) {
  const full = s.tank ? 'a full tank' : 'a full bin';
  if (s.climb.full >= RAMP) return `Climbs ${Math.round(s.climb.empty)}° empty and ${Math.round(s.climb.full)}° with ${full}: up the ramps a drill cuts (${RAMP}°) even fully laden.`;
  if (s.climb.empty >= RAMP) return `Underpowered when full: it climbs only ${Math.round(s.climb.full)}° with ${full}, short of the ${RAMP}° ramps a drill cuts. A heavy engine, or a lighter build, would help.`;
  return `Underpowered: it climbs only ${Math.round(s.climb.empty)}° even empty.`;
}

/** The figures along the bottom of the sheet, as gauges against the best any design reaches. */
function Specs({ stats }: { stats: VehicleStats }) {
  const top = vehicleStats({ length: 'long', frame: 'heavy', cargo: 'large', drill: 'heavy', engine: 'heavy', droneBay: true }, 1);
  const rows: { label: string; value: string; f: number; marks?: { f: number; label: string }[]; warn?: boolean; f2?: number }[] = [
    { label: 'Torque', value: `${(stats.torque * 10).toFixed(0)} kN·m`, f: stats.torque / top.torque },
    {
      label: 'Climb', value: `${Math.round(stats.climb.empty)}° / ${Math.round(stats.climb.full)}° full`, f: stats.climb.empty / 35, f2: stats.climb.full / 35,
      marks: [{ f: RAMP / 35, label: 'cut ramp' }], warn: stats.climb.full < RAMP,
    },
    { label: 'Drill', value: `×${stats.drillRate.toFixed(2)}${stats.hardExp < 1 ? ', hard rock less' : ''}`, f: stats.drillRate / top.drillRate },
    stats.tank
      ? { label: 'Tank', value: `${(stats.tank * BOILER.litres).toLocaleString()} L`, f: stats.tank / (VEHICLE.bucket[2] * 1.75) }
      : { label: 'Bin', value: `${stats.holds} cells`, f: stats.holds / (VEHICLE.bucket[2] * 1.75) },
    { label: 'Payload', value: `${stats.payload.used.toFixed(1)} / ${stats.payload.max} t`, f: stats.payload.used / 3.5, marks: [{ f: stats.payload.max / 3.5, label: 'rating' }], warn: stats.payload.used > stats.payload.max + 1e-6 },
    { label: 'Deck', value: `${stats.deck.used} / ${stats.deck.max} slots`, f: stats.deck.used / 3, marks: [{ f: stats.deck.max / 3, label: 'room' }], warn: stats.deck.used > stats.deck.max },
  ];
  return (
    <div className="specs">
      {rows.map((r) => (
        <div key={r.label} className={`spec${r.warn ? ' warn' : ''}`}>
          <span>{r.label}</span>
          <div className="gauge">
            <i style={{ width: `${Math.min(100, r.f * 100)}%` }} />
            {r.f2 !== undefined && <i className="full" style={{ width: `${Math.min(100, r.f2 * 100)}%` }} />}
            {r.marks?.map((m) => <em key={m.label} style={{ left: `${Math.min(100, m.f * 100)}%` }} title={m.label} />)}
          </div>
          <b>{r.value}</b>
        </div>
      ))}
    </div>
  );
}

/** The light-duty frame's side truss, as the model builds it (TrussFrame in Entities.tsx). */
function Truss({ hw }: { hw: number }) {
  const len = 2 * hw + 0.02, n = Math.max(2, Math.round(len / 0.09)), pw = len / n, top = -0.003, bottom = 0.063;
  const zig = Array.from({ length: n + 1 }, (_, k) => [-len / 2 + k * pw, k % 2 ? top : bottom]);
  return (
    <>
      <rect x={-len / 2} y={top - 0.007} width={len} height={0.014} />
      <rect x={-len / 2} y={bottom - 0.007} width={len} height={0.014} />
      <polyline className="thin" points={zig.map(([x, y]) => `${x.toFixed(3)},${y.toFixed(3)}`).join(' ')} />
    </>
  );
}

/**
 * The side elevation, drawn from the same geometry the game builds (see vehicleGeom), in metres
 * with y up: hull and frame, boiler and stacks, wheels, drill, bin and bay, each a group the
 * parts list can highlight, with callout letters and dimension lines. Each group is keyed by
 * its part, so a changed part is redrawn (its lines ink in again).
 */
function Blueprint({ design: d, stats, hover, bad }: { design: VehicleDesign; stats: VehicleStats; hover: Slot | null; bad: Set<Slot> }) {
  const g = vehicleGeom(d), hw = g.hw, radii = wheelRadii(g, 1);
  const heavyEngine = d.engine === 'heavy';
  const grow = d.cargo === 'large' ? 1.3 : 1, tank = d.cargo === 'tank';
  // The bin hangs off the back of the short chassis, and rides on the long one's frame.
  const bx = -(g.bucketX + (g.binOnDeck ? 0 : (grow - 1) * 0.12)), by = g.bucketY + 0.01;
  const tub = [[-0.1, 0], [0.1, 0], [0.1, 0.2], [-0.17, 0.2]].map(([x, y]) => [bx + x * grow, by + y * grow]);
  const bodyBack = g.binOnDeck ? -0.13 : -(hw - 0.14);
  const bit = d.drill === 'heavy' ? 1.18 : 1;
  // With no drill, the boom ends at its pivot.
  const tip = d.drill === 'none' ? g.pivotX + 0.04 : g.pivotX + g.drillLen * bit * 0.86;
  const stacks = g.stacks;
  const ground = g.wheelY - g.wheelR, back = Math.min(tub[3][0], -hw - 0.01);
  const bw = heavyEngine ? 0.216 : 0.175, br = 0.09 * (heavyEngine ? 1.2 : 1);
  const cls = (slot: Slot | Slot[]) => {
    const slots = Array.isArray(slot) ? slot : [slot];
    return `part${slots.includes(hover!) ? ' hot' : ''}${slots.some((s) => bad.has(s)) ? ' bad' : ''}`;
  };
  const pts = (p: number[][]) => p.map(([x, y]) => `${x.toFixed(3)},${(-y).toFixed(3)}`).join(' ');
  // Callout balloons: a letter in a circle, with a leader line to the part.
  const callouts: { tag: string; slot: Slot; at: [number, number]; to: [number, number] }[] = [
    { tag: 'A', slot: 'length', at: [0.75, -0.53], to: [g.wheelXs[g.wheelXs.length - 1] + 0.1, g.wheelY - 0.1] },
    { tag: 'B', slot: 'frame', at: [-0.75, -0.53], to: [-hw + 0.03, d.frame === 'heavy' ? -0.085 : -0.05] },
    { tag: 'C', slot: 'cargo', at: [bx - 0.18, 0.55], to: [bx - 0.05, by + 0.17 * grow] },
    ...(d.drill !== 'none' ? [{ tag: 'D', slot: 'drill' as Slot, at: [tip + 0.02, 0.42] as [number, number], to: [tip - 0.12, g.pivotY + 0.03] as [number, number] }] : []),
    { tag: 'E', slot: 'engine', at: [-0.42, 0.62], to: [stacks[stacks.length - 1], 0.38] },
    ...(d.droneBay ? [{ tag: 'F', slot: 'droneBay' as Slot, at: [0.4, 0.66] as [number, number], to: [g.bayX + 0.12, g.bayY + 0.01] as [number, number] }] : []),
  ];
  const span = (x0: number, x1: number, y: number, label: string) => (
    <g className="dim">
      <line x1={x0} y1={-y} x2={x1} y2={-y} markerStart="url(#bp-arrow)" markerEnd="url(#bp-arrow)" />
      <line x1={x0} y1={-y + 0.03} x2={x0} y2={-y - 0.03} /><line x1={x1} y1={-y + 0.03} x2={x1} y2={-y - 0.03} />
      <text x={(x0 + x1) / 2} y={-y + 0.013}>{label}</text>
    </g>
  );
  return (
    <svg className="blueprint" viewBox="-1.3 -0.85 2.6 1.45" preserveAspectRatio="xMidYMid meet">
      <defs>
        <marker id="bp-arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 1 L10 5 L0 9 z" /></marker>
        <pattern id="bp-hatch" width="0.04" height="0.04" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="0.04" /></pattern>
      </defs>
      {/* The ground it stands on, hatched */}
      <rect className="ground" x={-1.25} y={-ground} width={2.5} height={0.05} />
      <line className="ground-line" x1={-1.25} y1={-ground} x2={1.25} y2={-ground} />
      {/* A: chassis and wheels */}
      <g key={`w${d.length}`} className={cls('length')}>
        {g.wheelXs.map((wx, n) => {
          const k = radii[n] / g.wheelR, wy = axleY(g, radii[n]), gr = 0.168 * k;
          // The long chassis's mudguards are shorter, so its double rear axle's pair clear each other.
          const ga = g.wheelXs.length > 2 ? Math.PI * 0.23 : 0.5;
          return (
            <g key={wx}>
              <circle cx={wx} cy={-wy} r={radii[n]} />
              <circle cx={wx} cy={-wy} r={0.075 * k} />
              <circle className="thin dashed" cx={wx} cy={-wy} r={0.057 * k} />
              <path className="thin" d={`M${wx - gr * Math.cos(ga)} ${-wy - gr * Math.sin(ga)} A${gr} ${gr} 0 0 1 ${wx + gr * Math.cos(ga)} ${-wy - gr * Math.sin(ga)}`} />
              <line className="center" x1={wx} y1={-wy - gr} x2={wx} y2={-wy + gr} />
            </g>
          );
        })}
        <polyline points={pts([[bodyBack, 0], [bodyBack, 0.04], [hw - 0.1, 0.04], [hw - 0.1, 0]])} />
        {/* The circuit panel on its cabinet, behind the boiler */}
        <rect x={g.panelX - 0.06} y={-0.21} width={0.12} height={0.17} />
        <rect className="thin" x={g.panelX - 0.055} y={-0.195} width={0.11} height={0.11} />
        <rect className="thin" x={g.panelX - 0.012} y={-0.15} width={0.024} height={0.02} />
      </g>
      {/* B: the frame: the light-duty truss, or the heavy-duty beam with its I-beam under it */}
      <g key={`f${d.length}${d.frame}`} className={cls('frame')}>
        {d.frame === 'light' && <Truss hw={hw} />}
        {d.frame === 'heavy' && (
          <>
            <rect x={-hw - 0.01} y={-0.01} width={2 * hw + 0.02} height={0.08} />
            <rect x={-hw + 0.04} y={0.07} width={2 * hw - 0.08} height={0.03} />
            {Array.from({ length: Math.round(hw * 20) }, (_, n) => <circle key={n} className="rivet" cx={-hw + 0.06 + (n * (2 * hw - 0.12)) / (Math.round(hw * 20) - 1)} cy={0.03} r={0.008} />)}
          </>
        )}
      </g>
      {/* E: boiler, stacks and the heavy engine's flywheel */}
      <g key={`e${d.engine}${d.droneBay}`} className={cls('engine')}>
        <rect x={g.boilerX - bw} y={-0.19 - br} width={2 * bw} height={2 * br} rx={0.02} />
        {[-1, 1].map((s) => <line key={s} className="thin" x1={g.boilerX + s * (bw - 0.012)} y1={-0.19 - br} x2={g.boilerX + s * (bw - 0.012)} y2={-0.19 + br} />)}
        {/* The quantum core's window in the boiler's side, and its flange */}
        <circle className="thin" cx={g.coreX} cy={-0.19} r={0.036 * (br / 0.09)} />
        <circle className="thin dashed" cx={g.coreX} cy={-0.19} r={0.049 * (br / 0.09)} />
        {stacks.map((x) => <polyline key={x} points={pts([[x - 0.028, 0.25], [x - 0.024, 0.365], [x - 0.042, 0.405], [x + 0.042, 0.405], [x + 0.024, 0.365], [x + 0.028, 0.25]])} />)}
        {heavyEngine && (
          <g>
            {/* The flywheel on the frame: rim, six spokes and hub */}
            <circle cx={g.flywheelX} cy={-0.04} r={0.075} />
            <circle className="thin" cx={g.flywheelX} cy={-0.04} r={0.06} />
            <circle className="thin" cx={g.flywheelX} cy={-0.04} r={0.016} />
            {Array.from({ length: 6 }, (_, n) => {
              const a = (n / 6) * Math.PI * 2;
              return <line key={n} className="thin" x1={g.flywheelX + 0.016 * Math.cos(a)} y1={-0.04 - 0.016 * Math.sin(a)} x2={g.flywheelX + 0.06 * Math.cos(a)} y2={-0.04 - 0.06 * Math.sin(a)} />;
            })}
          </g>
        )}
      </g>
      {/* D: the drill on its boom, drawn level */}
      <g key={`d${d.drill}${d.length}`} className={cls('drill')}>
        <polyline points={pts([[g.pivotX - 0.36, g.pivotY - 0.05], [g.pivotX, g.pivotY - 0.01], [g.pivotX, g.pivotY + 0.035], [g.pivotX - 0.36, g.pivotY - 0.005]])} />
        <circle cx={g.pivotX} cy={-g.pivotY} r={0.04} />
        {d.drill !== 'none' && <>
        <rect x={g.pivotX + 0.04 * bit} y={-g.pivotY - 0.07 * bit} width={0.04 * bit} height={0.14 * bit} />
        {d.drill === 'heavy' && <rect className="thin" x={g.pivotX + 0.005} y={-g.pivotY - 0.062 * bit} width={0.03} height={0.124 * bit} />}
        {d.drill === 'heavy' ? (
          <>
            {/* The tricone: its body and legs, the cones within */}
            <polyline points={pts([[g.pivotX + 0.08 * bit, g.pivotY + 0.1 * bit], [g.pivotX + 0.2 * bit, g.pivotY + 0.105 * bit], [tip, g.pivotY], [g.pivotX + 0.2 * bit, g.pivotY - 0.105 * bit], [g.pivotX + 0.08 * bit, g.pivotY - 0.1 * bit]])} />
            {[0.13, 0.19, 0.25].map((x) => <line key={x} className="thin" x1={g.pivotX + x * bit} y1={-g.pivotY - 0.09 * bit} x2={g.pivotX + (x + 0.04) * bit} y2={-g.pivotY + 0.09 * bit} />)}
          </>
        ) : (
          <>
            {/* The single studded cone, and its rows of buttons */}
            <polyline points={pts([[g.pivotX + 0.16, g.pivotY + 0.088], [g.pivotX + 0.176, g.pivotY + 0.098], [g.pivotX + 0.25, g.pivotY + 0.078], [g.pivotX + 0.38, g.pivotY + 0.024], [g.pivotX + 0.396, g.pivotY], [g.pivotX + 0.38, g.pivotY - 0.024], [g.pivotX + 0.25, g.pivotY - 0.078], [g.pivotX + 0.176, g.pivotY - 0.098], [g.pivotX + 0.16, g.pivotY - 0.088]])} />
            {[0.205, 0.24, 0.275, 0.31, 0.345].map((x) => {
              const r = 0.098 - (x - 0.176) * 0.39;
              return <line key={x} className="thin dashed" x1={g.pivotX + x} y1={-g.pivotY - r} x2={g.pivotX + x} y2={-g.pivotY + r} />;
            })}
          </>
        )}
        <line className="center" x1={g.pivotX - 0.05} y1={-g.pivotY} x2={tip + 0.06} y2={-g.pivotY} />
        </>}
      </g>
      {/* C: the bin, its near side cut away (hatched where the load would show) */}
      <g key={`c${d.cargo}${d.length}`} className={cls('cargo')}>
        {tank ? (
          <>
            {/* The water tank: a riveted drum on its side, its hose coiled on a reel at the back */}
            <rect x={bx - 0.15} y={-(by + 0.2)} width={0.26} height={0.19} rx={0.07} />
            {[-0.08, 0.04].map((x) => <line key={x} className="thin" x1={bx + x} y1={-(by + 0.195)} x2={bx + x} y2={-(by + 0.015)} />)}
            {/* Its sight window, and the water line in it */}
            <rect className="thin" x={bx - 0.05} y={-(by + 0.16)} width={0.06} height={0.11} />
            <line className="thin dashed" x1={bx - 0.05} y1={-(by + 0.12)} x2={bx + 0.01} y2={-(by + 0.12)} />
            <circle className="thin" cx={bx - 0.19} cy={-(by + 0.09)} r={0.045} />
            <circle className="thin dashed" cx={bx - 0.19} cy={-(by + 0.09)} r={0.028} />
          </>
        ) : (
          <>
            <polygon points={pts(tub)} />
            <polygon className="fill" points={pts([tub[0], tub[1], [tub[1][0], tub[1][1] + 0.12 * grow], [tub[0][0] + (tub[3][0] - tub[0][0]) * 0.6, tub[1][1] + 0.12 * grow]])} />
            <circle className="thin" cx={bx - 0.1 * grow} cy={-(by - 0.005)} r={0.014} />
          </>
        )}
      </g>
      {/* The deck stand every design carries over the boiler */}
      <g className="part">
        <rect x={g.bayX - 0.15} y={-g.bayY - 0.007} width={0.3} height={0.014} />
        {[-0.125, 0.125].map((x) => <line key={x} x1={g.bayX + x} y1={-0.04} x2={g.bayX + x} y2={-g.bayY + 0.007} />)}
      </g>
      {/* F: the drone bay: a landing ring on the stand, with a phantom drone over it */}
      {d.droneBay && (
        <g key="bay" className={cls('droneBay')}>
          <line x1={g.bayX - 0.09} y1={-g.bayY - 0.012} x2={g.bayX + 0.09} y2={-g.bayY - 0.012} />
          <g className="phantom">
            <ellipse cx={g.bayX} cy={-g.bayY - 0.1} rx={0.09} ry={0.05} />
            {[-1, 1].map((s) => <line key={s} x1={g.bayX + s * 0.04} y1={-g.bayY - 0.13} x2={g.bayX + s * 0.13} y2={-g.bayY - 0.16} />)}
            {[-1, 1].map((s) => <line key={`r${s}`} x1={g.bayX + s * 0.2} y1={-g.bayY - 0.165} x2={g.bayX + s * 0.06} y2={-g.bayY - 0.165} />)}
          </g>
        </g>
      )}
      {/* Dimensions: overall length, wheelbase and height */}
      {span(back, tip, ground - 0.18, `${metres(tip - back).toFixed(2)} m`)}
      {span(g.wheelXs[0], g.wheelXs[g.wheelXs.length - 1], ground - 0.09, `wheelbase ${metres(g.wheelXs[g.wheelXs.length - 1] - g.wheelXs[0]).toFixed(2)} m`)}
      <g className="dim">
        <line x1={1.12} y1={-ground} x2={1.12} y2={-(d.droneBay ? g.bayY + 0.007 : 0.405)} markerStart="url(#bp-arrow)" markerEnd="url(#bp-arrow)" />
        <text x={1.15} y={-(ground + (d.droneBay ? g.bayY : 0.405)) / 2} className="side">{metres((d.droneBay ? g.bayY + 0.007 : 0.405) - ground).toFixed(2)} m</text>
      </g>
      {callouts.map((c) => (
        <g key={c.tag} className={`callout${hover === c.slot ? ' hot' : ''}${bad.has(c.slot) ? ' bad' : ''}`}>
          <line x1={c.at[0]} y1={-c.at[1]} x2={c.to[0]} y2={-c.to[1]} />
          <circle cx={c.at[0]} cy={-c.at[1]} r={0.045} />
          <text x={c.at[0]} y={-c.at[1] + 0.017}>{c.tag}</text>
        </g>
      ))}
      <text className="caption" x={-1.25} y={-0.74}>Side elevation · {stats.wheels} axles · {stats.mass.toFixed(1)} t empty</text>
    </svg>
  );
}

