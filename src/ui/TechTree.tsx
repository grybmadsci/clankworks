import { useEffect, useMemo, useRef, useState } from 'react';
import { CONDITIONS, RINGS, TECHS, gateOf, researchTime, techNeeds, techRing, type Tech } from '../game/tech';
import type { HudState } from '../worker/protocol';
import { Chips, affords } from './resources';
import { sim } from './sim';

/**
 * The research tree's layout (px, before zoom): rings round the quantum core, each with two tracks
 * of projects, and a barrier between rings that its gate sits on. Ring r's tracks are at
 * `first + r * ring` and that plus `track`; the barrier opening ring r is `gap` inside it.
 */
const TREE = { first: 140, ring: 260, track: 92, gap: 84, node: 86, gateNode: 100, core: 58, margin: 60 };
const barrierR = (r: number) => TREE.first + r * TREE.ring - TREE.gap;
const OUTER = barrierR(RINGS.length - 1);
const SIZE = 2 * (OUTER + TREE.margin), C = SIZE / 2;
const nodeR = (t: Tech) => (t.gate ? barrierR(t.ring) : TREE.first + t.ring * TREE.ring + (t.track ?? 0) * TREE.track);
/** A point `r` from the core, `deg` clockwise from the top. */
const polar = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return { x: C + r * Math.sin(a), y: C - r * Math.cos(a) };
};
const pt = (r: number, deg: number) => { const p = polar(r, deg); return `${p.x.toFixed(1)} ${p.y.toFixed(1)}`; };
/** An arc at radius r from a to b (degrees), the short way round. */
const arc = (r: number, a: number, b: number) => {
  const d = ((b - a + 540) % 360) - 180;
  return Math.abs(d) < 0.5 ? '' : ` A${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${pt(r, b)}`;
};
/** A path along a circle for curved text, centred on `deg`, reading upright whichever side it's on. */
const textArc = (r: number, deg: number, span: number) => {
  const bottom = deg > 90 && deg < 270;
  const [a, b] = bottom ? [deg + span, deg - span] : [deg - span, deg + span];
  return `M${pt(r, a)} A${r} ${r} 0 0 ${bottom ? 0 : 1} ${pt(r, b)}`;
};
/** The branches' sectors, clockwise from where each starts, and where its name sits. */
const SECTORS = [
  { name: 'Base', from: 352, label: 22 },
  { name: 'Vehicles', from: 45, label: 112 },
  { name: 'Drones', from: 200, label: 246 },
  { name: 'Engineering', from: 292, label: 322 },
];
const PIPE_ORDER = ['cold', 'primed', 'live'];

/**
 * The circuit etched into the plate behind the tree: short traces running out and round from the
 * core, each ending in a via, laid out the same every time (a fixed seed). Some carry a spark.
 */
const TRACES = (() => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const out: { d: string; end: { x: number; y: number } }[] = [];
  for (let n = 0; n < 90; n++) {
    const a = rnd() * 360, r0 = TREE.core + 20 + rnd() * (OUTER - TREE.core - 40), out1 = 14 + rnd() * 50, turn = (rnd() - 0.5) * 24;
    const r1 = Math.min(OUTER - 6, r0 + out1), b = a + turn, r2 = Math.min(OUTER - 6, r1 + rnd() * 30);
    out.push({ d: `M${pt(r0, a)} L${pt(r1, a)}${arc(r1, a, b)} L${pt(r2, b)}`, end: polar(r2, b) });
  }
  return out;
})();

/**
 * The research tree, drawn as a circuit etched on an iron plate round the quantum core: projects
 * are round gauges on concentric rings, one ring per phase of the game, joined by copper traces
 * from what they need; traces out of finished projects carry sparks. A riveted barrier seals each
 * ring until its gate, the project on the barrier, is researched. A pilot lamp shows each
 * project's state (green done, amber ready, dark locked). Drag to pan, scroll to zoom; click a
 * project to read it on the plaque below, and research it from there.
 */
export function TechPanel({ game, onClose }: { game: HudState; onClose: () => void }) {
  const [, force] = useState(0);
  const has = (id: string) => game.researched.includes(id);
  const met = (t: Tech) => !t.condition || game.conditions.includes(t.condition);
  const isReady = (t: Tech) => techNeeds(t).every(has) && met(t);
  const open = (ring: number) => ring === 0 || has(gateOf(ring - 1)?.id ?? '');
  // It opens on the project under way; else, once the depot is out, the water tank (the way on);
  // else the first one ready.
  const [selId, setSel] = useState(() => game.researching?.id ?? (game.wings.depot && !has('tank') ? 'tank' : (TECHS.find((t) => !has(t.id) && isReady(t)) ?? TECHS[0]).id));
  const sel = TECHS.find((t) => t.id === selId)!;

  // The view: the plate's offset and zoom, starting centred between the core and the selection.
  const mapRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, s: 0.8 });
  const drag = useRef<{ x: number; y: number; vx: number; vy: number; moved: boolean } | null>(null);
  const fit = (w: number, h: number) => Math.min(1, Math.min(w, h) / SIZE);
  useEffect(() => {
    const el = mapRef.current!, { width: w, height: h } = el.getBoundingClientRect();
    const p = polar(nodeR(sel) * 0.6, sel.angle), s = 0.8;
    setView({ x: w / 2 - p.x * s, y: h / 2 - p.y * s, s });
    // Zooming round the cursor; React's wheel listener is passive, so this one is added by hand.
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top;
      setView((v) => {
        const s = Math.max(fit(r.width, r.height) * 0.9, Math.min(1.4, v.s * Math.exp(-e.deltaY * 0.0015)));
        return { s, x: mx - ((mx - v.x) * s) / v.s, y: my - ((my - v.y) * s) / v.s };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, moved: false };
    const move = (m: PointerEvent) => {
      const d = drag.current!;
      if (Math.hypot(m.clientX - d.x, m.clientY - d.y) > 4) d.moved = true;
      if (d.moved) setView((v) => ({ ...v, x: d.vx + m.clientX - d.x, y: d.vy + m.clientY - d.y }));
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); setTimeout(() => (drag.current = null)); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const wholeTree = () => {
    const { width: w, height: h } = mapRef.current!.getBoundingClientRect(), s = fit(w, h) * 0.98;
    setView({ s, x: w / 2 - C * s, y: h / 2 - C * s });
  };

  // Traces from each project to what needs it: out from the one needed, round at the radius just
  // inside the other's track, then in to it. Where traces share a run, the livelier one is on top.
  const pipes = useMemo(() => TECHS.flatMap((t) => (t.requires ?? []).map((id) => {
    const from = TECHS.find((o) => o.id === id)!, rc = nodeR(t), rm = rc - TREE.track / 2;
    return { key: `${id}>${t.id}`, from: id, to: t.id, d: `M${pt(nodeR(from), from.angle)} L${pt(rm, from.angle)}${arc(rm, from.angle, t.angle)} L${pt(rc, t.angle)}` };
  })), []);
  const wired = pipes.map((p) => ({ ...p, state: has(p.from) ? (has(p.to) ? 'live' : 'primed') : 'cold' }))
    .sort((a, b) => PIPE_ORDER.indexOf(a.state) - PIPE_ORDER.indexOf(b.state));
  const count = String(game.researched.length).padStart(2, '0') + '/' + String(TECHS.length).padStart(2, '0');
  const selDone = has(sel.id);
  const busy = game.researching, selBusy = busy?.id === sel.id;
  const research = (t: Tech) => sim.call('research', t.id);
  const numeral = (r: number) => ['I', 'II', 'III', 'IV', 'V'][r];
  return (
    <div className="tech panel">
      <div className="tech-head">
        <h3>Research &amp; Development</h3>
        <span className="nixies" title="Projects researched">{[...count].map((ch, n) => <span key={n} className={ch === '/' ? 'slash' : ''}>{ch}</span>)}</span>
        <button className="quiet" onClick={wholeTree} title="Zoom out to the whole tree (scroll to zoom, drag to pan)">Whole tree</button>
        <button className="quiet close" onClick={onClose}>Close <kbd>R</kbd></button>
      </div>
      <div className="tech-map" ref={mapRef} onPointerDown={onDown}>
        <div className="tech-canvas" style={{ width: SIZE, height: SIZE, transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})` }}>
          <svg width={SIZE} height={SIZE}>
            <defs>
              <radialGradient id="tt-core"><stop offset="0" stopColor="#f4e1ff" /><stop offset="0.35" stopColor="#b46cff" /><stop offset="1" stopColor="#3a1466" stopOpacity="0" /></radialGradient>
              <radialGradient id="tt-plate"><stop offset="0" stopColor="#2a2119" /><stop offset="1" stopColor="#120e0a" /></radialGradient>
              {RINGS.map((ring, r) => <path key={r} id={`tt-ring${r}`} d={textArc(r < RINGS.length - 1 ? barrierR(r + 1) - 24 : OUTER + 22, 0, 30)} />)}
              {SECTORS.map((s) => <path key={s.name} id={`tt-sec-${s.name}`} d={textArc(OUTER - 26, s.label, 20)} />)}
            </defs>
            <circle cx={C} cy={C} r={OUTER + 30} fill="url(#tt-plate)" className="plate" />
            {/* The etched circuit, the sector lines between branches, and a few stray sparks. */}
            <path className="trace" d={TRACES.map((t) => t.d).join(' ')} />
            {TRACES.map((t, n) => <circle key={n} className="via" cx={t.end.x} cy={t.end.y} r={2.6} />)}
            {TRACES.filter((_, n) => n % 9 === 0).map((t, n) => (
              <circle key={`s${n}`} className="spark stray" r={2}>
                <animateMotion dur="2.4s" begin={`${-n * 1.3}s`} repeatCount="indefinite" path={t.d} />
                <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.1;0.7;0.85;1" dur="2.4s" begin={`${-n * 1.3}s`} repeatCount="indefinite" />
              </circle>
            ))}
            {SECTORS.map((s) => <path key={s.name} className="sector" d={`M${pt(TREE.core + 26, s.from)} L${pt(OUTER, s.from)}`} />)}
            {SECTORS.map((s) => <text key={s.name} className="sector-name" textAnchor="middle"><textPath href={`#tt-sec-${s.name}`} startOffset="50%">{s.name}</textPath></text>)}
            {/* Barriers: riveted iron, sealed until their gate is researched, then live. */}
            {RINGS.slice(1).map((_, n) => {
              const r = n + 1, gate = gateOf(r - 1), live = gate && has(gate.id), R = barrierR(r);
              return (
                <g key={r} className={`barrier ${gate ? (live ? 'open' : 'sealed') : 'uncharted'}`}>
                  <circle cx={C} cy={C} r={R} className="band" />
                  <circle cx={C} cy={C} r={R} className="rivets" />
                  {live && <circle cx={C} cy={C} r={R} className="current" />}
                  {live && [0, 1, 2].map((k) => (
                    <circle key={k} className="spark" r={2.6}>
                      <animateMotion dur={`${7 + r * 2}s`} begin={`${-k * (7 + r * 2) / 3}s`} repeatCount="indefinite" path={`M${pt(R, 0)} A${R} ${R} 0 1 1 ${pt(R, 180)} A${R} ${R} 0 1 1 ${pt(R, 360)}`} />
                    </circle>
                  ))}
                </g>
              );
            })}
            {RINGS.map((ring, r) => (
              <text key={r} className={`ring-name ${open(r) ? 'open' : 'sealed'}`} textAnchor="middle">
                <textPath href={`#tt-ring${r}`} startOffset="50%">{numeral(r)} · {ring.name}{r > 0 && !open(r) && gateOf(r - 1) ? ' · sealed' : ''}</textPath>
              </text>
            ))}
            {wired.map((p) => <path key={`s${p.key}`} className="pipe-shell" d={p.d} />)}
            {wired.map((p) => <path key={p.key} className={`pipe ${p.state}`} d={p.d} />)}
            {wired.filter((p) => p.state === 'live').map((p, n) => (
              <g key={`c${p.key}`}>
                <path className="current" d={p.d} />
                <circle className="spark" r={2.4}><animateMotion dur="1.8s" begin={`${-(n % 7) * 0.26}s`} repeatCount="indefinite" path={p.d} /></circle>
              </g>
            ))}
            {/* The quantum core, humming in the middle. */}
            <g className="core">
              <circle cx={C} cy={C} r={TREE.core} className="housing" />
              <circle cx={C} cy={C} r={TREE.core - 12} fill="url(#tt-core)" className="glow" />
              <circle cx={C} cy={C} r={TREE.core - 6} className="spin" />
              <circle cx={C} cy={C} r={TREE.core + 8} className="spin slow" />
            </g>
          </svg>
          {TECHS.map((t) => {
            const { x, y } = polar(nodeR(t), t.angle), d = t.gate ? TREE.gateNode : TREE.node;
            const state = has(t.id) ? 'done' : busy?.id === t.id ? 'running' : isReady(t) ? (affords(game, t.cost) && !busy ? 'ready' : 'short') : 'locked';
            const sealed = !open(techRing(t));
            return (
              <button key={t.id} className={`tnode ${state}${t.gate ? ' gate' : ''}${sealed ? ' sealed' : ''}${t.id === selId ? ' sel' : ''}`}
                style={{ left: x - d / 2, top: y - d / 2, width: d, height: d }}
                onClick={() => { if (!drag.current?.moved) setSel(t.id); }} onDoubleClick={() => { research(t); force((k) => k + 1); }}>
                <i className="lamp" />
                <strong>{t.name}</strong>
                <span className="cost">{has(t.id) ? <em>Done</em> : busy?.id === t.id ? <em>{Math.floor(busy.progress * 100)}%</em> : <Chips game={game} cost={t.cost} />}</span>
                {busy?.id === t.id && <i className="progress" style={{ '--p': `${busy.progress * 100}%` } as React.CSSProperties} />}
              </button>
            );
          })}
        </div>
      </div>
      <div className="tech-detail">
        <div>
          <h4>{sel.name} <small>{sel.gate ? `Gate · opens ring ${numeral(sel.ring)}, ${RINGS[sel.ring].name}` : `${sel.branch} · ring ${numeral(sel.ring)}`}</small></h4>
          <p>{sel.effect}.</p>
          {(techNeeds(sel).length > 0 || sel.condition) && (
            <p className="needs">Needs {techNeeds(sel).map((id) => {
              const r = TECHS.find((o) => o.id === id)!;
              return <b key={id} className={has(id) ? 'met' : ''}>{has(id) ? '✓' : '✗'} {r.name}</b>;
            })}{sel.condition && <b className={met(sel) ? 'met' : ''}>{met(sel) ? '✓' : '✗'} {CONDITIONS[sel.condition]}</b>}</p>
          )}
        </div>
        <div className="act">
          {selDone ? <em>✓ Researched</em> : selBusy ? (
            <>
              <span className="cost">{Math.floor(busy.progress * 100)}% · {Math.ceil((1 - busy.progress) * busy.time / Math.max(game.boiler.ratio, 0.01))}s left{game.boiler.ratio < 0.999 ? ' (short of power)' : ''}</span>
              <button className="quiet" onClick={() => { sim.call('cancelResearch'); force((k) => k + 1); }}>Call off</button>
            </>
          ) : (
            <>
              <span className="cost"><Chips game={game} cost={sel.cost} /> · {researchTime(sel)}s</span>
              <button disabled={!isReady(sel) || !affords(game, sel.cost) || !!busy} onClick={() => { research(sel); force((k) => k + 1); }}
                title={busy ? `${TECHS.find((t) => t.id === busy.id)!.name} is under way: one project at a time` : undefined}>
                {!isReady(sel) ? 'Locked' : busy ? 'Busy' : 'Research'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
