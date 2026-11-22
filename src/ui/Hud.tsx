import { useEffect, useRef, useState } from 'react';
import { MATERIALS, type Resource, metres } from '../config';
import { ALERTS, COST, LINE_COST, MATERIAL_KEY, TUTORIAL, type AlertKind, type Overlay, type Tool } from '../game/defs';
import { DEPOT, GIRDER, OUTPOST, POWER_DRAW, PUMP, TECHS, VEHICLE, researchTime, techTier, type Cost, type Tech } from '../game/tech';
import type { Inspection } from '../game/inspect';
import type { HudState, Ndc } from '../worker/protocol';
import { Icon, MouseRight, cursorFor, iconSvg } from './icons';
import { Designer } from './Designer';
import { Chips, RESOURCES, RESOURCE_COLOR, RESOURCE_ICON, RESOURCE_NAME, affords } from './resources';
import { setVolume, unlockAudio } from '../game/audio';
import { sim } from './sim';

/** The latest state from the game worker (always there once the HUD is up; see App). */
const live = () => sim.state!;
/** A projected position (see HudState) in px within a `w` × `h` area. */
const toScreen = (p: Ndc, w: number, h: number) => ({ x: (p.nx * 0.5 + 0.5) * w, y: (-p.ny * 0.5 + 0.5) * h });

interface ToolDef { id: Tool; key: string; label: string; hint: string }
const ORDERS: ToolDef[] = [
  { id: 'select', key: 'RMB', label: 'Select', hint: 'Plain cursor: right-click anywhere to get back to it. Esc opens the menu' },
  { id: 'info', key: 'I', label: 'Info', hint: 'Hover anything in the world to see what it is' },
  { id: 'dig', key: '1', label: 'Dig', hint: 'Paint rock for the drones to mine, inside the dashed range ring. Amber hatching: drones can reach it. Red: no access yet' },
  { id: 'level', key: 'L', label: 'Level', hint: 'Dig everything in the brush down to the lowest ground under it when you click: drag to carve a level floor at that height' },
  { id: 'cancel', key: '2', label: 'Cancel', hint: 'Erase dig designations' },
  { id: 'scrap', key: 'X', label: 'Scrap', hint: 'Take down a strut (1 scrap back) or a girder (half its plates back), or scrap a vehicle for its full cost; its bucket spills onto the ground' },
];
const BUILDINGS: ToolDef[] = [
  { id: 'strut', key: '3', label: 'Strut', hint: 'Floor-to-ceiling steel support up to 4m; stretches when its ends are dug out; braces cracking rock (2 scrap, 1 with Pressed struts)' },
  { id: 'girder', key: '6', label: 'Girder', hint: `Click and drag sideways: a flat steel floor to build and drive on, through the whole depth of the cave. Up to 4m (research for longer); each end must rest on rock. ${GIRDER.platesPerMetre} copper plate per metre` },
  { id: 'pipe', key: '8', label: 'Pipe', hint: `Click and drag: a copper pipe along the back wall, routed through open cave from where you press to where you let go. It carries water between pumps, tanks and the boiler. ${LINE_COST.pipe} copper plate a metre` },
  { id: 'wire', key: '9', label: 'Wire', hint: `Click and drag: an electrical wire pinned to the back wall, routed through open cave, carrying the boiler's power out to machines. ${LINE_COST.wire} copper plate a metre` },
  { id: 'pump', key: '0', label: 'Pump', hint: `Hang a pump on the wall over water: its intake drops straight down into it. Run a pipe from it to the base and a wire from the base to it, and it pumps water into the boiler, drawing ${POWER_DRAW.pump} kW. It lifts water about 4m; a pipe that climbs higher needs another pump along it` },
  { id: 'outpost', key: '5', label: 'Outpost', hint: `A satellite base with two landing pads and its own 11m dig range. Needs 2m of flat ground, at least ${OUTPOST.minDistance}m from any other base.` },
];
const TOOLS = [...ORDERS, ...BUILDINGS];
/** The base's upgrades: wings that unfold from its sides, bought with a press rather than placed. */
const WINGS = [
  { id: 'furnace', call: 'deployFurnace', key: '4', label: 'Furnace', icon: 'smelter',
    hint: 'Unfolds a furnace left of the stockpile racks, beside the base. It smelts ore from the stockpile into plates and bars, whichever ore there is most of' },
  { id: 'depot', call: 'deployDepot', key: '7', label: 'Depot', icon: 'depot',
    hint: 'Unfolds a vehicle depot from the base\'s right side, ramped down to the floor. It builds one mining vehicle at a time, which unloads its bucket here' },
] as const;
const LAYERS = [
  { label: 'Normal', icon: 'normal', hint: 'Plain view' },
  { label: 'Heat', icon: 'heat', hint: 'Temperature: blue freezing, green comfortable, red hot' },
  { label: 'Oxygen', icon: 'oxygen', hint: 'Breathable air in blue, none in red, toxic gas in green' },
  { label: 'Integrity', icon: 'integrity', hint: 'Structural stress: green sound, yellow to red near its limit, flashing when cracking' },
  { label: 'Material', icon: 'material', hint: 'What the ground is made of, in high-contrast colours. Click the key to show or hide each material' },
];

/**
 * DOM overlay: resources, tools, the status log, and emote speech bubbles. It shows the state the
 * game worker sends every frame (see ui/sim), and sends actions back.
 */
export function Hud() {
  const [, force] = useState(0);
  const game = live();
  // Main menu / settings dialog. The game is paused while either is open.
  const [menuState, setMenuState] = useState<null | 'main' | 'settings' | 'debug'>(null);
  const menu = useRef(menuState);
  const setMenu = (m: null | 'main' | 'settings' | 'debug') => { menu.current = m; sim.set({ paused: m !== null }); setMenuState(m); };
  useEffect(() => { applySettings(loadSettings()); }, []);
  const [tech, setTechState] = useState(false);
  const techRef = useRef(false);
  const setTech = (v: boolean) => { techRef.current = v; setTechState(v); };
  useEffect(() => {
    const id = setInterval(() => force((n) => n + 1), 200);
    const key = (e: KeyboardEvent) => {
      unlockAudio();
      // Typing in a text box (the design panel's name) isn't a command, bar Esc.
      if (e.target instanceof HTMLInputElement && e.target.type === 'text' && e.key !== 'Escape') return;
      // Esc: the main menu (over anything else open); from the menu it backs out again. The
      // vehicle design panel it just closes.
      if (e.key === 'Escape' && !menu.current && live().designer) {
        sim.set({ designing: null });
        force((n) => n + 1);
        return;
      }
      if (e.key === 'Escape') {
        if (menu.current) setMenu(menu.current === 'main' ? null : 'main');
        else { setTech(false); setMenu('main'); }
        force((n) => n + 1);
        return;
      }
      if (menu.current) return;
      const game = live();
      if (game.intro.phase !== 'done') {
        if (e.key === ' ') sim.call('skipIntro');
        return;
      }
      const tool = TOOLS.find((t) => t.key.toLowerCase() === e.key.toLowerCase());
      if (tool) sim.set({ tool: tool.id });
      const wing = WINGS.find((w) => w.key === e.key);
      if (wing) sim.call(wing.call);
      if (e.key === 'b') sim.call('buildBot');
      if (e.key === 'v') sim.call('openDesigner');
      if (game.driving && e.key === 'g') sim.call('callDrone');
      if (game.driving && e.key === 'h') sim.call('toggleWinch');
      if (game.driving && e.key === 'e') sim.call('dumpBucket');
      // Q turns the vehicle round (F too, as it used to); driving the other way reverses.
      if (game.driving && (e.key === 'q' || e.key === 'f')) sim.call('turnVehicle');
      if (game.driving && e.key === 'p') sim.call('requestPickup');
      // Space toggles the drill while driving; keep it from pressing the focused button.
      if (game.driving && e.key === ' ') e.preventDefault();
      if (e.key === 'r') setTech(!techRef.current);
      if (e.key === 't') sim.set({ overlay: ((game.overlay + 1) % LAYERS.length) as Overlay });
      force((n) => n + 1);
    };
    window.addEventListener('keydown', key);
    return () => { clearInterval(id); window.removeEventListener('keydown', key); };
  }, []);

  const r = game.resources;
  const fmt = (v: number) => (v < 10 ? v.toFixed(1) : Math.floor(v).toString());
  return (
    <div className="hud">
      <header className="topbar" onMouseEnter={() => sim.call('tutorialNote', 'hover:topbar')}>
        <div className="title">CLANKWORKS <span>Rustbucket Logistics</span></div>
        <i className="sep" aria-hidden="true" />
        {RESOURCES.map((res) => <Res key={res.key} res={res.key} label={res.short} value={fmt(r[res.key])} />)}
        <Res res="drone" label="Drones" value={`${game.drones.alive}/${game.drones.capacity}`} />
        <i className="sep push" aria-hidden="true" />
        <div className="gauges">
          <BoilerGauge boiler={game.boiler} />
          <div className="quota">
            <div className="row"><span>Quota</span><b>{game.platesMade}/{game.quota} plates</b></div>
            <div className="bar"><div style={{ width: `${Math.min(100, (game.platesMade / game.quota) * 100)}%` }} /></div>
          </div>
        </div>
      </header>

      {game.intro.phase !== 'done' ? (
        <div className="intro">
          <div>{game.intro.phase === 'drill' ? `Drilling to the dig site — ${metres(game.intro.offset).toFixed(0)}m to go` : 'Touchdown. Deploying the base…'}</div>
          <button onClick={() => { unlockAudio(); sim.call('skipIntro'); force((n) => n + 1); }}><kbd>Space</kbd>Skip</button>
        </div>
      ) : (
        <nav className="tools">
          <ToolGroup title="Orders">
            {ORDERS.map((t) => <ToolButton key={t.id} t={t} game={game} onPick={() => force((n) => n + 1)} />)}
          </ToolGroup>
          <ToolGroup title="Buildings">
            {BUILDINGS.map((t) => <ToolButton key={t.id} t={t} game={game} onPick={() => force((n) => n + 1)} />)}
            {WINGS.map((w) => {
              const out = game.wings[w.id];
              return (
                <button key={w.id} className={`build${out ? ' done' : ''}`} disabled={out} onClick={() => { unlockAudio(); sim.call(w.call); force((n) => n + 1); }}
                  onMouseEnter={(e) => costCard.show(e.currentTarget, w.id, out ? `${w.label} (deployed)` : w.label, w.hint)} onMouseLeave={() => costCard.hide()}>
                  <Icon name={w.icon} /><span>{w.label}</span><kbd>{w.key}</kbd>
                </button>
              );
            })}
            <button className={tech ? 'active' : ''} data-tip="Research tree: upgrades for the drones, the base, girders and struts, and the vehicles" onClick={() => setTech(!tech)}>
              <Icon name="research" /><span>Research</span><kbd>R</kbd>
            </button>
            <button className="build" onClick={() => { unlockAudio(); sim.call('buildBot'); force((n) => n + 1); }}
              onMouseEnter={(e) => costCard.show(e.currentTarget, 'drone', 'Drone', 'A mining drone, to replace one lost or to crew an outpost or a vehicle\'s drone bay. The base itself keeps one, on its single landing pad.')} onMouseLeave={() => costCard.hide()}>
              <Icon name="drone" /><span>Drone</span><kbd>B</kbd>
            </button>
            <button className="build" onClick={() => { unlockAudio(); sim.call('openDesigner'); force((n) => n + 1); }}
              onMouseEnter={(e) => costCard.show(e.currentTarget, 'vehicle', 'Mining vehicle', 'Opens the design panel at a vehicle depot (or click the depot): pick a chassis, bin, drill, engine and drone bay, then build it (one per depot) and drive it. If every depot has its vehicle out, this takes the wheel of one.')} onMouseLeave={() => costCard.hide()}>
              <Icon name="vehicle" /><span>Vehicle</span><kbd>V</kbd>
            </button>
          </ToolGroup>
        </nav>
      )}

      {game.intro.phase === 'done' && (
        <aside className="panel layers">
          <h3>Layers <span>T cycles</span></h3>
          {LAYERS.map((l, n) => (
            <button key={l.label} data-tip={l.hint} className={game.overlay === n ? 'active' : ''} onClick={() => { sim.set({ overlay: n as Overlay }); force((k) => k + 1); }}>
              <Icon name={l.icon} />{l.label}
            </button>
          ))}
          {game.overlay === 4 && (
            <div className="legend">
              {MATERIAL_KEY.map((m) => {
                const on = (game.materialMask >> m.id) & 1;
                return (
                  <button key={m.id} className={on ? 'on' : 'off'} data-tip={`${on ? 'Hide' : 'Show'} ${m.name.toLowerCase()}`}
                    onClick={() => { sim.set({ materialMask: live().materialMask ^ (1 << m.id) }); force((k) => k + 1); }}>
                    <i style={{ background: m.color }} />{m.name}
                  </button>
                );
              })}
            </div>
          )}
          <p className="help">Left-click: use tool · Right-click: plain cursor · Right-drag / WASD: pan · Wheel: zoom · Click a vehicle to drive it</p>
        </aside>
      )}

      {game.collapses.length > 0 && game.alerts.caveIn && (
        <div className="alerts">
          {game.collapses.slice(0, 3).map((p) => (
            <button key={p.id} onClick={() => sim.goto(p.x, p.y)} className={p.left < 5 ? 'urgent' : ''}>
              ⚠ CAVE-IN in {p.left.toFixed(0)}s — place a strut under the cracking rock
            </button>
          ))}
        </div>
      )}

      <aside className="panel log">
        {game.log.slice(-8).map((l) => <div key={l.id} className={l.kind}>{l.text}</div>)}
      </aside>
      {game.driving && (
        <aside className="panel driving">
          <h3>Driving {game.driving.name}</h3>
          {game.driving.tank ? (
            <div className="bucket tank">
              <span>Tank</span>
              <div className="bar"><div style={{ width: `${Math.min(100, (game.driving.tank.water / game.driving.tank.cap) * 100)}%` }} /></div>
              <b>{Math.round(game.driving.tank.water * game.driving.tank.litres).toLocaleString()} L</b>
            </div>
          ) : (
            <>
              <div className="bucket">
                <span>Bucket</span>
                <div className="bar"><div style={{ width: `${Math.min(100, (game.driving.load / game.driving.cap) * 100)}%` }} /></div>
                <b>{game.driving.load.toFixed(0)}/{game.driving.cap}</b>
              </div>
              <BucketContents bucket={game.driving.bucket} />
            </>
          )}
          {game.driving.pickup && <p className="pickup">Pickup requested: {game.driving.pickupDrones} drones on the way</p>}
          {game.driving.bay && (
            <p className="pickup">Drone bay: {game.driving.bay.drone ? `${game.driving.bay.drone} ${game.driving.bay.aboard ? 'aboard' : 'out working'} · ` : 'empty · '}
              <kbd>G</kbd> {game.driving.bay.drone ? 'send it home to a base' : 'call the nearest drone'}</p>
          )}
          <p>
            <kbd>A</kbd><kbd>D</kbd> drive (or reverse)
            {game.driving.hasDrill && <> · <kbd>W</kbd><kbd>S</kbd> aim drill · <kbd>Space</kbd> drill {game.driving.drill ? <b className="on">on</b> : 'off'}</>}
            {game.driving.tank && <> · <kbd>Space</kbd> hose {game.driving.tank.hose === 'up' ? 'up' : <b className="on">{game.driving.tank.hose}</b>}</>}
            {game.driving.canTip && <> · <kbd>E</kbd> tip out the bin</>}
            {' '}· <kbd>H</kbd> winch {game.driving.winch.state === 'off' ? '' : game.driving.winch.state === 'aim'
              ? <b className="on">ready: click to fire</b>
              : <b className="on">on a {game.driving.winch.anchor}: <kbd>W</kbd><kbd>S</kbd> wind</b>}
            {!game.driving.tank && <> · <kbd>P</kbd> {game.driving.pickup ? 'call off pickup' : 'request pickup'}</>}
            {' '}· <kbd>Q</kbd> turn around · <kbd className="mouse"><MouseRight /></kbd> get out
          </p>
          <p className="sub">{game.driving.tank
            ? 'Back the tank up to water and lower the hose (Space) to fill it. Park on the depot to empty it into the boiler.'
            : 'The bucket empties into the stockpiles when you park at the depot, or drones fetch it (P) while you\'re within a base\'s range.'}</p>
        </aside>
      )}
      {game.strutConfirm && <StrutConfirm onDone={() => force((n) => n + 1)} />}
      {tech && <TechPanel game={game} onClose={() => setTech(false)} />}
      {game.designer && !tech && <Designer game={game} onClose={() => { sim.set({ designing: null }); force((n) => n + 1); }} />}
      {menuState === 'main' && <MainMenu onResume={() => setMenu(null)} onSettings={() => setMenu('settings')} onDebug={() => setMenu('debug')} />}
      {menuState === 'debug' && <DebugTools hitboxes={game.hitboxes} directDeposit={game.directDeposit} fillBoiler={game.fillBoiler} onBack={() => setMenu('main')} />}
      {menuState === 'settings' && <Settings onBack={() => setMenu('main')} />}

      {/* Top left: the hitbox key while the debug hitboxes are drawn, over the tutorial */}
      <div className="topleft">
        {game.hitboxes && <HitboxKey />}
      </div>

      <Bubbles />
      <Koi game={game} onChange={() => force((n) => n + 1)} />
      <Inspector />
      <GirderLabel />
      <CostCard game={game} />
    </div>
  );
}

/**
 * K.O.I., the base's helper AI, talking from its face: a speech bubble pinned over the face (to
 * the screen's edge, with an arrow, when the face is out of view; clicking it then jumps there).
 * It types out what K.O.I. is saying; while the tutorial runs it holds the step's line, its
 * checklist and the skip buttons, with lines out to the part of the HUD the step is about; in a
 * conversation, clicking it moves on; and an offer waits in it to be taken up.
 */
function Koi({ game, onChange }: { game: HudState; onChange: () => void }) {
  const step = game.intro.phase === 'done' ? TUTORIAL[game.tutorial.step] : undefined;
  const focus = step?.focus;
  const box = useRef<HTMLDivElement>(null);
  const say = useRef<HTMLParagraphElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const off = useRef(false);
  // Placed, and its line typed out, every frame.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const g = live(), el = box.current, k = g.koi;
      if (!el || !k) return;
      const W = innerWidth, H = innerHeight, w = el.offsetWidth, h = el.offsetHeight;
      const p = toScreen(k, W, H), st = TUTORIAL[g.tutorial.step];
      const text = g.voice ? g.voice.text.slice(0, g.voice.shown) : g.koi?.offer?.text ?? g.koi?.talk?.text ?? st?.text ?? '';
      if (say.current && say.current.dataset.said !== text) { say.current.dataset.said = text; say.current.textContent = text; }
      el.classList.remove('neutral', 'happy', 'elated', 'puzzled', 'worried', 'alarmed', 'sleepy');
      el.classList.add(g.voice?.mood ?? (k.offer ? 'worried' : 'neutral'));
      el.style.display = text || st ? '' : 'none';
      // Over the face, kept on screen: pinned to the nearest edge, pointing back at it, when it's out of view.
      const top = 60, bottom = 120, x = Math.min(W - w / 2 - 8, Math.max(w / 2 + 8, p.x)), y = Math.min(H - bottom, Math.max(top + h, p.y - 8));
      off.current = Math.abs(x - p.x) > 2 || Math.abs(y - (p.y - 8)) > 2;
      el.classList.toggle('offscreen', off.current);
      el.style.transform = `translate(-50%, -100%) translate(${x}px, ${y}px)`;
      el.dataset.arrow = off.current ? ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'][(Math.round(Math.atan2(p.y - y, p.x - x) / (Math.PI / 4)) + 8) % 8] : '';
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  // Lines from the bubble to each part of the HUD the tutorial step is about.
  useEffect(() => {
    if (!focus) return;
    const els = [...document.querySelectorAll(focus)];
    els.forEach((e) => e.classList.add('tut-focus'));
    let raf = 0;
    const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const svg = lines.current, p = box.current?.getBoundingClientRect();
      if (!svg || !p) return;
      const pc = { x: p.left + p.width / 2, y: p.top + p.height / 2 };
      svg.innerHTML = els.map((e) => {
        const r = e.getBoundingClientRect();
        const tc = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        // From the bubble's edge nearest the target to the target's edge nearest the bubble.
        const a = { x: clamp(tc.x, p.left, p.right), y: clamp(tc.y, p.top, p.bottom) };
        const b = { x: clamp(pc.x, r.left - 6, r.right + 6), y: clamp(pc.y, r.top - 6, r.bottom + 6) };
        return `<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" marker-end="url(#tut-arrow)" /><circle cx="${a.x}" cy="${a.y}" r="3.5" />`;
      }).join('') + '<defs><marker id="tut-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" /></marker></defs>';
    };
    draw();
    return () => { cancelAnimationFrame(raf); els.forEach((e) => e.classList.remove('tut-focus')); if (lines.current) lines.current.innerHTML = ''; };
  }, [focus]);
  if (!game.koi) return null;
  const k = game.koi, t = game.tutorial;
  const tour = step && !step.objective;
  const objectives = TUTORIAL.filter((o) => o.objective);
  const complete = t.doneAt !== null;
  // Off screen, a click brings the face into view; on it, a click takes up an offer or moves a conversation on.
  const click = () => {
    if (off.current) sim.goto(k.x, k.y - 0.6);
    else if (k.offer || k.talk) { sim.call('koiClick'); onChange(); }
  };
  return (
    <>
      <svg ref={lines} className="tut-lines" />
      <div ref={box} className={`koi bubble voice${step && !k.talk && !k.offer ? ` tutorial ${tour ? 'tour' : 'quest'}` : ''}${complete ? ' complete' : ''}${k.offer || k.talk ? ' clickable' : ''}`} onClick={click}>
        <div className="koi-name">K.O.I.{step && !k.talk && !k.offer && <h3>{tour ? `Tutorial ${t.step + 1} / ${TUTORIAL.length - objectives.length}` : `Objective ${objectives.indexOf(step) + 1} / ${objectives.length}`}</h3>}</div>
        <p ref={say} className="say" />
        {step && !k.talk && !k.offer && (
          <>
            <h4>{step.title}</h4>
            {/* Items tick themselves as you do them; the step moves on once they're all ticked. */}
            <ul className="checklist">
              {step.items.map((item, n) => (
                <li key={n} className={t.checked[n] ? 'done' : ''}>
                  <i aria-hidden="true" />
                  <span>{item.label}</span>
                  {t.progress[n] && !t.checked[n] && <em>{t.progress[n]}</em>}
                </li>
              ))}
            </ul>
            {tour && (
              <div className="buttons">
                <button className="quiet" onClick={(e) => { e.stopPropagation(); sim.call('tutorialNext'); onChange(); }}>Skip step</button>
                <button className="quiet" onClick={(e) => { e.stopPropagation(); sim.call('skipTutorial'); onChange(); }}>Skip tutorial</button>
              </div>
            )}
          </>
        )}
        {k.offer && (
          <div className="buttons">
            <button onClick={(e) => { e.stopPropagation(); sim.call('koiClick'); onChange(); }}>Yes, please</button>
            <button className="quiet" onClick={(e) => { e.stopPropagation(); sim.call('koiDismiss'); onChange(); }}>No thanks</button>
          </div>
        )}
        {k.talk && (
          <div className="buttons">
            <span className="status">{k.talk.n + 1} / {k.talk.of}</span>
            <button onClick={(e) => { e.stopPropagation(); sim.call('koiNext'); onChange(); }}>{k.talk.n + 1 < k.talk.of ? 'Next ▸' : 'Got it'}</button>
          </div>
        )}
      </div>
    </>
  );
}

/**
 * The "this dig would undermine a strut" question, pinned to the held dig orders in the world
 * (it follows them as the camera moves, and points at them).
 */
function StrutConfirm({ onDone }: { onDone: () => void }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const c = live().strutConfirm, box = el.current;
      if (!c || !box) return;
      const W = innerWidth, H = innerHeight, w = box.offsetWidth, h = box.offsetHeight;
      const { x: px, y: py } = toScreen(c, W, H);
      // Sit above the orders (below them if there's no room), kept on screen.
      const above = py - h - 24 > 50;
      const x = Math.min(W - w - 8, Math.max(8, px - w / 2));
      const y = above ? py - h - 24 : Math.min(H - h - 8, py + 24);
      box.style.transform = `translate(${x}px, ${y}px)`;
      box.style.setProperty('--tip-x', `${Math.min(w - 16, Math.max(16, px - x))}px`);
      box.classList.toggle('below', !above);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div ref={el} className="confirm panel">
      <h3>⚠ This dig would undermine a strut</h3>
      <p>A strut can only stretch to 4m. Dig here and it stops holding up the ceiling. The drones are holding off on these orders until you decide.</p>
      <div>
        <button className="danger" onClick={() => { sim.call('resolveStrutConfirm', true); onDone(); }}>Dig anyway</button>
        <button onClick={() => { sim.call('resolveStrutConfirm', false); onDone(); }}>Cancel these digs</button>
      </div>
    </div>
  );
}

/** Settings kept in the browser between sessions. */
interface SettingsData { volume: number; alerts: Record<AlertKind, boolean> }
const SETTINGS_KEY = 'clankworks-settings';
function loadSettings(): SettingsData {
  const defaults: SettingsData = { volume: 0.8, alerts: Object.fromEntries(Object.keys(ALERTS).map((k) => [k, true])) as Record<AlertKind, boolean> };
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<SettingsData> | null;
    return { volume: saved?.volume ?? defaults.volume, alerts: { ...defaults.alerts, ...saved?.alerts } };
  } catch {
    return defaults;
  }
}
function applySettings(s: SettingsData) {
  setVolume(s.volume);
  sim.set({ alerts: { ...s.alerts } });
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* storage unavailable: settings last this session */ }
}

/** Reload the page into a level: the normal shift, the debug level, the vehicle showroom or the turn demo (see Game.create). */
function loadLevel(level: 'debug' | 'vehicles' | 'turns' | null) {
  const u = new URL(location.href);
  if (level) u.searchParams.set('level', level); else u.searchParams.delete('level');
  location.href = u.href;
}

/** Main menu: opened with Esc. The game is paused behind it. */
function MainMenu({ onResume, onSettings, onDebug }: { onResume: () => void; onSettings: () => void; onDebug: () => void }) {
  return (
    <div className="modal-backdrop">
      <div className="modal panel menu">
        <h2>Clankworks</h2>
        <p className="sub">Paused</p>
        <button autoFocus onClick={onResume}>Resume</button>
        <button onClick={onSettings}>Settings</button>
        <button onClick={onDebug}>Debug tools</button>
        <button className="quiet" onClick={() => loadLevel(null)}>Restart shift</button>
        <button className="quiet" onClick={() => loadLevel('debug')}>Load debug level</button>
        <button className="quiet" onClick={() => loadLevel('vehicles')}>Load vehicle showroom</button>
        <button className="quiet" onClick={() => loadLevel('turns')}>Load turn demo</button>
      </div>
    </div>
  );
}

/** What the debug hitboxes' colours mean (they match HITBOX in render/Entities.tsx). */
function HitboxKey() {
  return (
    <aside className="panel hitbox-key">
      <h3>Drill hitboxes</h3>
      <p><i style={{ borderColor: '#ffb31a' }} />Bore: cut above the floor line</p>
      <p><i style={{ borderColor: '#ff261a' }} />Bit clearance: cut round the drill bit</p>
      <p><i className="line" style={{ borderColor: '#33e6ff' }} />Floor line: the bore's floor is cut to it</p>
    </aside>
  );
}

/** Debug tools: a stock of everything, the drill hitboxes drawn over the rock, and digging straight into the stockpiles. */
function DebugTools({ hitboxes, directDeposit, fillBoiler, onBack }: { hitboxes: boolean; directDeposit: boolean; fillBoiler: boolean; onBack: () => void }) {
  return (
    <div className="modal-backdrop">
      <div className="modal panel menu">
        <h2>Debug tools</h2>
        <button autoFocus onClick={() => sim.call('giveResources')}>Give resources (+1000 each)</button>
        <button onClick={() => sim.call('toggleHitboxes')}>Drill hitboxes: {hitboxes ? 'on' : 'off'}</button>
        <button onClick={() => sim.call('toggleDirectDeposit')}>Dig straight to the stockpiles: {directDeposit ? 'on' : 'off'}</button>
        <button onClick={() => sim.call('toggleFillBoiler')}>Fill the boiler: {fillBoiler ? 'on' : 'off'}</button>
        <button className="quiet" onClick={onBack}>Back</button>
      </div>
    </div>
  );
}

/** Settings: master volume, and which kinds of alert to show. */
function Settings({ onBack }: { onBack: () => void }) {
  const [s, setS] = useState(loadSettings);
  const update = (next: SettingsData) => { setS(next); applySettings(next); };
  return (
    <div className="modal-backdrop">
      <div className="modal panel settings">
        <h2>Settings</h2>
        <label className="row">
          <span>Volume</span>
          <input type="range" min={0} max={100} value={Math.round(s.volume * 100)} onChange={(e) => update({ ...s, volume: Number(e.target.value) / 100 })} />
          <b>{Math.round(s.volume * 100)}%</b>
        </label>
        <h3>Alerts</h3>
        {(Object.keys(ALERTS) as AlertKind[]).map((k) => (
          <label key={k} className="row check">
            <input type="checkbox" checked={s.alerts[k]} onChange={(e) => update({ ...s, alerts: { ...s.alerts, [k]: e.target.checked } })} />
            <span>{ALERTS[k]}</span>
          </label>
        ))}
        <div className="buttons"><button onClick={onBack}>Back</button></div>
      </div>
    </div>
  );
}

/** Research tree layout (px): a grid cell per project, the node drawn inside it. */
const TREE = { colW: 118, rowH: 100, nodeW: 104, nodeH: 66, top: 30 };
const PIPE_ORDER = ['cold', 'primed', 'live'];
const TIERS = new Map(TECHS.map((t) => [t.id, techTier(t)]));
/** Where a project's node sits in the tree panel. */
const nodeAt = (t: Tech) => ({ x: t.col * TREE.colW + (TREE.colW - TREE.nodeW) / 2, y: TREE.top + TIERS.get(t.id)! * TREE.rowH });

/**
 * The research tree, drawn as an engineer's schematic on a riveted iron plate: projects are gauge
 * plates in tiers, joined by copper pipes from what they need; pipes out of finished projects
 * carry a live current. A pilot lamp shows each one's state (green done, amber ready, dark
 * locked). Click a project to read it on the plaque below, and research it from there.
 */
function TechPanel({ game, onClose }: { game: HudState; onClose: () => void }) {
  const [, force] = useState(0);
  const has = (id: string) => game.researched.includes(id);
  const isReady = (t: Tech) => (t.requires ?? []).every(has);
  // It opens on the project under way; else, once the depot is out, the water tank (the way on);
  // else the first one ready. Scrolled into view.
  const [selId, setSel] = useState(() => game.researching?.id ?? (game.wings.depot && !has('tank') ? 'tank' : (TECHS.find((t) => !has(t.id) && isReady(t)) ?? TECHS[0]).id));
  useEffect(() => { document.querySelector('.tech .tnode.sel')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, []);
  const sel = TECHS.find((t) => t.id === selId)!;
  const cols = Math.max(...TECHS.map((t) => t.col)) + 1, rows = Math.max(...TIERS.values()) + 1;
  const width = cols * TREE.colW, height = TREE.top + rows * TREE.rowH - (TREE.rowH - TREE.nodeH);
  const branches = [...new Set(TECHS.map((t) => t.branch))].map((name) => {
    const cs = TECHS.filter((t) => t.branch === name).map((t) => t.col);
    return { name, x0: Math.min(...cs) * TREE.colW, x1: (Math.max(...cs) + 1) * TREE.colW };
  });
  // Where pipes share a run, the livelier one is drawn on top.
  const pipes = TECHS.flatMap((t) => (t.requires ?? []).map((id) => {
    const from = TECHS.find((o) => o.id === id)!, a = nodeAt(from), b = nodeAt(t);
    const ax = a.x + TREE.nodeW / 2, ay = a.y + TREE.nodeH, bx = b.x + TREE.nodeW / 2, my = b.y - (TREE.rowH - TREE.nodeH) / 2;
    return { key: `${id}>${t.id}`, d: `M${ax} ${ay} V${my} H${bx} V${b.y}`, state: has(id) ? (has(t.id) ? 'live' : 'primed') : 'cold' };
  })).sort((a, b) => PIPE_ORDER.indexOf(a.state) - PIPE_ORDER.indexOf(b.state));
  const count = String(game.researched.length).padStart(2, '0') + '/' + String(TECHS.length).padStart(2, '0');
  const selDone = has(sel.id), selReady = isReady(sel);
  const busy = game.researching, selBusy = busy?.id === sel.id;
  const research = (t: Tech) => sim.call('research', t.id);
  return (
    <div className="tech panel">
      <div className="tech-head">
        <h3>Research &amp; Development</h3>
        <span className="nixies" title="Projects researched">{[...count].map((ch, n) => <span key={n} className={ch === '/' ? 'slash' : ''}>{ch}</span>)}</span>
        <button className="quiet" onClick={onClose}>Close <kbd>R</kbd></button>
      </div>
      <div className="tech-map">
        <div className="tech-canvas" style={{ width, height }}>
          {branches.map((b) => <div key={b.name} className="band" style={{ left: b.x0 + 6, width: b.x1 - b.x0 - 12 }}>{b.name}</div>)}
          <svg width={width} height={height}>
            {pipes.map((p) => <path key={`s${p.key}`} className="pipe-shell" d={p.d} />)}
            {pipes.map((p) => <path key={p.key} className={`pipe ${p.state}`} d={p.d} />)}
            {pipes.filter((p) => p.state === 'live').map((p) => <path key={`c${p.key}`} className="current" d={p.d} />)}
          </svg>
          {TECHS.map((t) => {
            const { x, y } = nodeAt(t);
            const state = has(t.id) ? 'done' : busy?.id === t.id ? 'running' : isReady(t) ? (affords(game, t.cost) && !busy ? 'ready' : 'short') : 'locked';
            return (
              <button key={t.id} className={`tnode ${state}${t.id === selId ? ' sel' : ''}`} style={{ left: x, top: y, width: TREE.nodeW, height: TREE.nodeH }}
                onClick={() => setSel(t.id)} onDoubleClick={() => { research(t); force((k) => k + 1); }}>
                <i className="lamp" />
                <strong>{t.name}</strong>
                <span className="cost">{has(t.id) ? <em>Researched</em> : busy?.id === t.id ? <em>{Math.floor(busy.progress * 100)}%</em> : <Chips game={game} cost={t.cost} />}</span>
                {busy?.id === t.id && <i className="progress" style={{ width: `${busy.progress * 100}%` }} />}
              </button>
            );
          })}
        </div>
      </div>
      <div className="tech-detail">
        <div>
          <h4>{sel.name} <small>{sel.branch}</small></h4>
          <p>{sel.effect}.</p>
          {sel.requires && (
            <p className="needs">Needs {sel.requires.map((id) => {
              const r = TECHS.find((o) => o.id === id)!;
              return <b key={id} className={has(id) ? 'met' : ''}>{has(id) ? '✓' : '✗'} {r.name}</b>;
            })}</p>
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
              <button disabled={!selReady || !affords(game, sel.cost) || !!busy} onClick={() => { research(sel); force((k) => k + 1); }}
                title={busy ? `${TECHS.find((t) => t.id === busy.id)!.name} is under way: one project at a time` : undefined}>
                {!selReady ? 'Locked' : busy ? 'Busy' : 'Research'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function ToolGroup({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="tool-group">
      <h4>{title}{hint && <span>{hint}</span>}</h4>
      <div>{children}</div>
    </section>
  );
}

/** What each priced tool costs (or refunds, for Scrap). */
const PRICES: Partial<Record<Tool | 'drone' | 'vehicle' | 'furnace' | 'depot', { cost: Record<string, number>; refund?: boolean }>> = {
  furnace: { cost: COST.smelter },
  drone: { cost: COST.bot },
  scrap: { cost: { scrap: 1 }, refund: true },
  outpost: { cost: OUTPOST.cost as Record<string, number> },
  girder: { cost: { plates: GIRDER.platesPerMetre } },
  pipe: { cost: { plates: LINE_COST.pipe } },
  wire: { cost: { plates: LINE_COST.wire } },
  pump: { cost: PUMP.cost as Record<string, number> },
  depot: { cost: DEPOT.cost as Record<string, number> },
  vehicle: { cost: VEHICLE.cost as Record<string, number> },
};

/**
 * Hover card for priced tools and buildings: a bar of resource chips across the top shows the
 * cost at a glance (red when you can't afford it, green for a refund), then the description.
 */
const costCard = { show: (_el: HTMLElement, _id: string, _title: string, _hint: string) => {}, hide: () => {} };
function CostCard({ game }: { game: HudState }) {
  const [card, setCard] = useState<{ rect: DOMRect; id: string; title: string; hint: string } | null>(null);
  costCard.show = (el, id, title, hint) => setCard({ rect: el.getBoundingClientRect(), id, title, hint });
  costCard.hide = () => setCard(null);
  if (!card) return null;
  const price = card.id === 'strut' ? { cost: game.strutCost as Record<string, number>, refund: false } : PRICES[card.id as keyof typeof PRICES];
  if (!price) return null;
  const r = game.resources as Record<string, number>;
  return (
    <div className="cost-card" style={{ left: card.rect.left, top: card.rect.top - 8 }}>
      <div className="cost-bar">
        <span>{price.refund ? 'Refund' : card.id === 'girder' ? 'Per metre' : card.id === 'vehicle' ? 'From' : 'Cost'}</span>
        {Object.entries(price.cost).map(([res, n]) => {
          const short = !price.refund && (r[res] ?? 0) < n;
          return (
            <b key={res} className={price.refund ? 'refund' : short ? 'short' : ''} style={{ color: price.refund || short ? undefined : RESOURCE_COLOR[res] }}>
              <Icon name={RESOURCE_ICON[res] ?? res} size={15} />{price.refund ? '+' : ''}{n}
            </b>
          );
        })}
      </div>
      <h4>{card.title}</h4>
      <p>{card.hint}</p>
    </div>
  );
}

function ToolButton({ t, game, onPick }: { t: ToolDef; game: HudState; onPick: () => void }) {
  const priced = !!PRICES[t.id];
  return (
    <button className={game.tool === t.id ? 'active' : ''} data-tip={priced ? undefined : t.hint} onClick={() => { sim.set({ tool: t.id }); onPick(); }}
      onMouseEnter={priced ? (e) => costCard.show(e.currentTarget, t.id, t.label, t.hint) : undefined} onMouseLeave={priced ? () => costCard.hide() : undefined}>
      <Icon name={t.id} /><span>{t.label}</span>{t.key === 'RMB' ? <kbd className="mouse"><MouseRight /></kbd> : <kbd>{t.key}</kbd>}
    </button>
  );
}

/**
 * Hover card for the plain cursor: what's under the pointer (a drone, a strut, the base, a
 * or the rock itself) with a few facts about it. Also keeps the canvas cursor matched
 * to the active tool.
 */
function Inspector() {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0, tool = '', shown: Inspection | null = null;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const game = live();
      const canvas = document.querySelector('canvas');
      if (canvas && tool !== game.tool) {
        tool = game.tool;
        // Strut and Girder show holograms; the rest get an icon cursor.
        canvas.style.cursor = tool === 'strut' || tool === 'girder' || tool === 'pipe' || tool === 'wire' || tool === 'pump' ? 'crosshair' : cursorFor(tool, tool === 'cancel' ? '#ff9a85' : tool === 'scrap' ? '#ffb38a' : '#ffe2a8');
      }
      const el = card.current, info = game.inspect;
      if (!el) return;
      if (!info) { el.style.display = 'none'; shown = null; return; }
      el.style.display = 'block';
      el.style.transform = `translate(${sim.pointer.x + 18}px, ${sim.pointer.y + 14}px)`;
      if (info !== shown) { shown = info; el.innerHTML = inspectorHtml(info); }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div ref={card} className="inspector" />;
}

/** While a girder is dragged out: its length and price beside the pointer (or why it can't go there). */
function GirderLabel() {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const box = el.current, game = live(), site = game.girder, line = game.line;
      if (!box) return;
      if (line) {
        box.style.display = 'block';
        box.style.transform = `translate(${sim.pointer.x + 18}px, ${sim.pointer.y + 14}px)`;
        box.className = `inspector girder-label${line.error ? ' bad' : ''}`;
        box.innerHTML = `<h4>${metres(line.length).toFixed(2).replace(/\.?0+$/, '')}m of ${line.kind}</h4>` +
          `<div><b style="color:${RESOURCE_COLOR.plates}">${iconSvg('plates', 14)}${line.cost}</b> copper plates</div>` +
          (line.error ? `<div class="err">${esc(line.error)}</div>` : '');
        return;
      }
      if (!site) { box.style.display = 'none'; return; }
      box.style.display = 'block';
      box.style.transform = `translate(${sim.pointer.x + 18}px, ${sim.pointer.y + 14}px)`;
      box.className = `inspector girder-label${site.error ? ' bad' : ''}`;
      box.innerHTML = `<h4>${metres(site.length).toFixed(2).replace(/\.?0+$/, '')}m of ${game.girderMax}m</h4>` +
        `<div><b style="color:${RESOURCE_COLOR.plates}">${iconSvg('plates', 14)}${site.cost}</b> copper plates</div>` +
        (site.error ? `<div class="err">${esc(site.error)}</div>` : '');
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div ref={el} className="inspector girder-label" />;
}


const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const RES_ICON: Record<string, string> = { ore: 'ore', ironOre: 'ore', tiOre: 'ore', plates: 'plates', ironBars: 'bar', tiBars: 'bar', scrap: 'nut' };

/**
 * The Info card's contents: title and facts, and for machines a progress ring for the current job
 * and the recipe (inputs → outputs, time per batch and rate).
 */
function inspectorHtml(info: Inspection) {
  let html = `<h4>${esc(info.title)}</h4>`;
  if (info.progress) {
    const r = 15, c = 2 * Math.PI * r, v = Math.min(1, Math.max(0, info.progress.value));
    html += `<div class="job"><svg class="ring" width="40" height="40" viewBox="0 0 40 40">` +
      `<circle cx="20" cy="20" r="${r}" class="track"/>` +
      `<circle cx="20" cy="20" r="${r}" class="fill" stroke-dasharray="${(c * v).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 20 20)"/>` +
      `<text x="20" y="24" text-anchor="middle">${Math.round(v * 100)}%</text></svg>` +
      `<span>${esc(info.progress.label)}</span></div>`;
  }
  if (info.recipe) {
    const items = (m: Record<string, number>) => Object.entries(m)
      .map(([res, n]) => `<b style="color:${RESOURCE_COLOR[res]}">${iconSvg(RES_ICON[res] ?? res, 15)}${n}</b>`).join(' ');
    const perMin = (60 / info.recipe.seconds) * Object.values(info.recipe.output)[0];
    html += `<div class="recipe">${items(info.recipe.input)}<i>→</i>${items(info.recipe.output)}` +
      `<span>${info.recipe.seconds}s each · ${Math.round(perMin)}/min</span></div>`;
  }
  return html + info.lines.map((l) => `<div>${esc(l)}</div>`).join('');
}

/**
 * What's in a vehicle's bucket, most first: each material's cells and share of the load, and what
 * it all comes to in the stockpiles once it's unloaded.
 */
function BucketContents({ bucket }: { bucket: Record<number, number> }) {
  const held = Object.entries(bucket).map(([m, n]) => [Number(m), n] as const).filter(([, n]) => n >= 0.05).sort((a, b) => b[1] - a[1]);
  if (!held.length) return <p className="contents empty">Empty. Space starts the drill; whatever it cuts lands here.</p>;
  const total = held.reduce((s, [, n]) => s + n, 0);
  const unloads: Record<string, number> = {};
  for (const [m, n] of held) for (const [res, per] of Object.entries(MATERIALS[m].yields)) unloads[res] = (unloads[res] ?? 0) + per * n;
  const worth = Object.entries(unloads).filter(([, n]) => n >= 0.05);
  return (
    <div className="contents">
      {held.map(([m, n]) => (
        <div key={m} className="row">
          <i style={{ background: MATERIAL_KEY.find((k) => k.id === m)?.color ?? '#888' }} />
          <span>{MATERIAL_KEY.find((k) => k.id === m)?.name ?? MATERIALS[m].name}</span>
          <b>{n.toFixed(1)}</b>
          <em>{Math.round((n / total) * 100)}%</em>
        </div>
      ))}
      <div className="yield">
        Unloads as{' '}
        {worth.length ? worth.map(([res, n]) => (
          <b key={res} style={{ color: RESOURCE_COLOR[res] }}><Icon name={RESOURCE_ICON[res]} size={13} />+{n.toFixed(1)} {RESOURCE_NAME[res]?.toLowerCase()}</b>
        )) : <span>nothing worth keeping: spoil only</span>}
      </div>
    </div>
  );
}

/**
 * The main boiler: a water gauge (litres left, the bar its share of a full boiler) and the power
 * it's making against what the base asks of it, red while it can't keep up.
 */
function BoilerGauge({ boiler: b }: { boiler: HudState['boiler'] }) {
  const level = b.water / b.capacity, short = b.ratio < 0.999;
  const litres = Math.round(b.water * b.litres);
  const title = `Main boiler: ${litres.toLocaleString()} of ${(b.capacity * b.litres).toLocaleString()} litres of water. `
    + `Making ${b.output.toFixed(0)} kW of the ${b.demand.toFixed(0)} kW the base asks for (${b.water > 0 ? `${b.maxOutput} kW at most` : 'dry: the core\'s trickle only'}).`
    + (short ? ` Every powered machine is running at ${Math.round(b.ratio * 100)}% speed.` : '')
    + (b.inflow > 0.01 ? ` Pumps are filling it at ${Math.round(b.inflow * b.litres * 60).toLocaleString()} litres a minute.` : '');
  return (
    <div className={`boiler${level < 0.25 ? ' low' : ''}${short ? ' short' : ''}`} title={title}>
      <div className="row"><span>Boiler</span><b>{litres.toLocaleString()} L · <span className="kw">{b.output.toFixed(0)}/{b.demand.toFixed(0)} kW</span></b></div>
      <div className="bar"><div style={{ width: `${Math.min(100, level * 100)}%` }} /></div>
    </div>
  );
}

function Res({ res, label, value }: { res: string; label: string; value: string }) {
  return (
    <div className="res" style={{ color: RESOURCE_COLOR[res] }} title={RESOURCE_NAME[res]}>
      <Icon name={RESOURCE_ICON[res]} size={15} /><span>{label}</span><b>{value}</b>
    </div>
  );
}

/** Floating emote speech bubbles and warning tags, placed every animation frame where the worker projected them. */
function Bubbles() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const els = new Map<number | string, HTMLDivElement>();
    let raf = 0;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const game = live(), host = root.current;
      if (!host) return;
      const W = host.clientWidth, H = host.clientHeight;
      const seen = new Set<number | string>();
      for (const b of game.bubbles) {
        seen.add(b.id);
        let el = els.get(b.id);
        if (!el) {
          el = document.createElement('div');
          el.className = 'bubble';
          el.textContent = b.text;
          host.appendChild(el);
          els.set(b.id, el);
        }
        const p = toScreen(b, W, H);
        el.style.transform = `translate(-50%, -100%) translate(${p.x}px, ${p.y}px)`;
        el.style.opacity = String(Math.min(1, b.ttl * 2));
      }
      // Countdown tags over rock that is cracking ahead of a cave-in. Off-screen ones stick to the
      // screen edge with an arrow pointing at the danger; clicking a tag jumps the camera there.
      for (const c of game.collapses) {
        const id = -c.id;
        seen.add(id);
        let el = els.get(id);
        if (!el) {
          el = document.createElement('div');
          el.className = 'bubble collapse';
          el.title = 'Jump to the cracking rock';
          el.onclick = () => sim.goto(c.x, c.y);
          host.appendChild(el);
          els.set(id, el);
        }
        let { x: sx, y: sy } = toScreen(c, W, H);
        const inset = { x: 90, top: 70, bottom: 110 };
        const off = sx < inset.x || sx > W - inset.x || sy < inset.top || sy > H - inset.bottom;
        let arrow = '⚠';
        if (off) {
          const cx = W / 2, cy = H / 2, dx = sx - cx, dy = sy - cy;
          const k = Math.min((W / 2 - inset.x) / Math.max(Math.abs(dx), 1e-3), (H / 2 - (dy < 0 ? inset.top : inset.bottom)) / Math.max(Math.abs(dy), 1e-3));
          sx = cx + dx * k; sy = cy + dy * k;
          arrow = ['→', '↘', '↓', '↙', '←', '↖', '↑', '↗'][(Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8];
        }
        el.textContent = `${arrow} Cave-in ${c.left.toFixed(1)}s`;
        el.classList.toggle('offscreen', off);
        el.classList.toggle('urgent', c.left < 5);
        el.style.transform = `translate(-50%, -50%) translate(${sx}px, ${sy}px)`;
      }
      // The vehicle showroom's tags: each vehicle's build, and each tier's chassis.
      for (const tg of game.tags) {
        seen.add(tg.id);
        let el = els.get(tg.id);
        if (!el) {
          el = document.createElement('div');
          el.className = `bubble tag${tg.text ? '' : ' tier'}${tg.bad ? ' bad' : ''}`;
          el.innerHTML = `<b>${esc(tg.title)}</b>${tg.text ? `<span>${esc(tg.text)}</span>` : ''}`;
          host.appendChild(el);
          els.set(tg.id, el);
        }
        const p = toScreen(tg, W, H);
        // Vehicles' tags centred over them; tiers' ending at the gallery's left wall.
        el.style.transform = `translate(${tg.text ? '-50%' : '-100%'}, -100%) translate(${p.x}px, ${p.y}px)`;
      }
      // Struts that were dug out, or would be by pending dig orders.
      for (const s of game.struts) {
        const id = `s${s.id}`;
        seen.add(id);
        let el = els.get(id);
        if (!el) {
          el = document.createElement('div');
          host.appendChild(el);
          els.set(id, el);
        }
        el.className = `bubble strut ${s.broken ? 'broken' : 'risk'}`;
        el.textContent = s.broken ? '⚠ Strut not supporting' : '⚠ Dig will undermine strut';
        const p = toScreen(s, W, H);
        el.style.transform = `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)`;
      }
      // Early warnings over ceilings close to their safe span.
      for (const u of game.unstable) {
        const id = 'u' + u.key;
        seen.add(id);
        let el = els.get(id);
        if (!el) {
          el = document.createElement('div');
          el.className = 'bubble unstable';
          host.appendChild(el);
          els.set(id, el);
        }
        el.textContent = `⚠ Unstable ${Math.round(u.ratio * 100)}%`;
        const p = toScreen(u, W, H);
        el.style.transform = `translate(-50%, -50%) translate(${p.x}px, ${p.y}px)`;
      }
      for (const [id, el] of els) if (!seen.has(id)) { el.remove(); els.delete(id); }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
  return <div ref={root} className="bubbles" />;
}
