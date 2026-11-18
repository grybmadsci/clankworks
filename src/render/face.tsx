import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { FACE } from '../game/base';
import type { Mood } from '../game/defs';
import type { Game } from '../game/Game';
import { ELECTRO, Finial } from './electro';
import { rustMaterial } from './materials';
import { view } from './Scene';

/**
 * The base's face: a screen on its landing deck, left of the pad, through which it talks to the
 * player in kaomoji, each mood a little looping act (see ANTICS). It reads the mood of the line
 * it's saying (see Game.voice), flaps its mouth while it says it, glances toward the cursor, and
 * shakes when alarmed or bounces when elated. It can be shown on any of several displays
 * (FACE_DISPLAYS, cycled with C), each with its own housing and screen. Origin on the deck under
 * the screen's centre.
 */

// ------------------------------------------------------------------ the rig

/** What every style reads each frame, its motions eased toward the mood's (see MOODS). */
interface Rig {
  mood: Mood;
  /** Shaking (alarmed) and bouncing (elated), 0-1. */
  shake: number; bounce: number;
  /** Where it glances (-1..1 each way), toward the cursor. */
  lookX: number; lookY: number;
  /** While talking, whether the mouth is open this instant; and 0 mid-blink, else 1. */
  talk: number; blink: number;
  t: number; dt: number;
}

const MOODS: Record<Mood, { shake: number; bounce: number }> = {
  neutral: { shake: 0, bounce: 0 }, happy: { shake: 0, bounce: 0 }, elated: { shake: 0, bounce: 1 }, puzzled: { shake: 0, bounce: 0 },
  worried: { shake: 0.15, bounce: 0 }, alarmed: { shake: 1, bounce: 0 }, sleepy: { shake: 0, bounce: 0 },
};

/** What the base feels and whether it's mid-sentence: its line's mood, else neutral, else sleepy. */
function moodOf(game: Game): { mood: Mood; talking: boolean } {
  if (game.intro.phase === 'drill') return { mood: 'worried', talking: false };
  const v = game.voice;
  if (v) return { mood: v.mood, talking: game.time < v.talkUntil };
  return { mood: game.time - game.lastSpoke > 40 ? 'sleepy' : 'neutral', talking: false };
}

/** The rig, eased toward the base's mood every frame. */
function useRig(game: Game) {
  const rig = useRef<Rig>({ mood: 'neutral', shake: 0, bounce: 0, lookX: 0, lookY: 0, talk: 0, blink: 1, t: 0, dt: 0 }).current;
  const blink = useRef({ next: 2, at: -1 }).current;
  const world = useMemo(() => new THREE.Vector3(), []);
  const ref = useRef<THREE.Group>(null!);
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    rig.t = t; rig.dt = dt;
    const { mood, talking } = moodOf(game);
    rig.mood = mood;
    const k = Math.min(1, dt * 7);
    rig.shake += (MOODS[mood].shake - rig.shake) * k;
    rig.bounce += (MOODS[mood].bounce - rig.bounce) * k;
    // Syllables: the mouth flaps open and shut, a little unevenly, while it talks.
    rig.talk = talking && Math.sin(t * 13) * (0.6 + 0.4 * Math.sin(t * 3.1)) > 0.1 ? 1 : 0;
    // Blink every few seconds, now and then twice (not while asleep: its eyes are shut).
    if (t > blink.next) { blink.at = t; blink.next = t + (Math.random() < 0.2 ? 0.25 : 2 + Math.random() * 3.5); }
    rig.blink = mood !== 'sleepy' && t - blink.at < 0.12 ? 0 : 1;
    // Glance at the cursor, else idly about the cavern.
    ref.current?.getWorldPosition(world);
    const c = view.cursor;
    const lx = c ? (c.x - world.x) / 2.5 : Math.sin(t * 0.37) * 0.6 + Math.sin(t * 0.13) * 0.3;
    const ly = c ? (c.y - world.y - 0.2) / 2 : Math.sin(t * 0.29) * 0.3 - 0.15;
    rig.lookX += (Math.max(-1, Math.min(1, lx)) - rig.lookX) * Math.min(1, dt * 5);
    rig.lookY += (Math.max(-1, Math.min(1, ly)) - rig.lookY) * Math.min(1, dt * 5);
  });
  return { rig, ref };
}

// ------------------------------------------------------------------ the antics

type Ctx = OffscreenCanvasRenderingContext2D;

/** Monospace first; the full-width glyphs fall back to a font that has them. */
const FONT = '"Courier New", "MS Gothic", "Yu Gothic", "Segoe UI Symbol", monospace';

/** Each mood a little looping act, a frame every `beat` seconds. */
const ANTICS: Record<Mood, { beat: number; frames: string[] }> = {
  neutral: { beat: 1.1, frames: ['( •_•)', '( •_•)', '( •_•)>⌐■-■', '(⌐■_■)', '(⌐■_■)'] },
  happy: { beat: 0.5, frames: ['(^_^)/', '(^_^)ノ'] },
  elated: { beat: 0.25, frames: ['\\(^o^)/', '_(^o^)_', '\\(^o^)/', '~(^o^)~'] },
  puzzled: { beat: 0.7, frames: ['(・・ )?', '( ・・)?', '(・・ )??'] },
  worried: { beat: 0.6, frames: ['(・_・;)', '(・_・;;)', '(・_・;;;)'] },
  alarmed: { beat: 0.12, frames: ['ヽ(°〇°)ﾉ', 'ヽ(°□°)ﾉ'] },
  sleepy: { beat: 0.8, frames: ['(-_-) z', '(-_-) zZ', '(-_-) zZz', '(-.-) zZ'] },
};

/** The act's frame now, its mouth open when it's mid-syllable and its eyes shut mid-blink. */
function antic(rig: Rig) {
  const act = ANTICS[rig.mood];
  let text = act.frames[Math.floor(rig.t / act.beat) % act.frames.length];
  if (rig.talk) text = text.replace(/[_.]/, 'o');
  if (!rig.blink) text = text.replace(/[•^・°]/g, '-');
  return text;
}

/**
 * The frame in bold, `px` tall (shrunk to fit `maxW`), centred on the canvas and nudged by
 * glancing, shaking and bouncing.
 */
function drawAntic(g: Ctx, rig: Rig, w: number, h: number, px: number, maxW: number) {
  const x = w / 2 + rig.lookX * h * 0.05 + rig.shake * (Math.random() - 0.5) * h * 0.05;
  const y = h / 2 - rig.lookY * h * 0.04 - rig.bounce * Math.abs(Math.sin(rig.t * 7)) * h * 0.06;
  g.font = `bold ${px}px ${FONT}`;
  const tw = g.measureText(antic(rig)).width;
  if (tw > maxW) g.font = `bold ${Math.floor((px * maxW) / tw)}px ${FONT}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(antic(rig), x, y);
}

// ------------------------------------------------------------------ screens

/**
 * How a display's screen is drawn: its canvas size, background and ink (with a glow), how fast the
 * glow fades (1: at once), the text's height and widest it may run (shares of the canvas), the
 * screen material's brightness, and its finish: a graticule, a fluorescent tube's grid, dot-matrix
 * bulbs, or scanlines.
 */
interface Screen {
  w: number; h: number; bg: string; ink: string; glow: string; fade: number; text: number; fit: number;
  bright: [number, number, number]; finish: 'graticule' | 'grid' | 'dots' | 'scanlines';
}
const GREEN = { bg: '2,10,4', ink: '#d8ffd8', glow: 'rgba(120,255,140,0.9)', bright: [0.7, 1.6, 0.8] as [number, number, number] };
const AMBER = { bg: '12,6,2', ink: '#ffcf80', glow: 'rgba(255,170,60,0.9)', bright: [1.7, 1.05, 0.45] as [number, number, number] };
const SCREENS: Screen[] = [
  { w: 256, h: 256, ...GREEN, fade: 0.35, text: 0.26, fit: 0.86, finish: 'graticule' },
  { w: 512, h: 192, ...GREEN, fade: 0.35, text: 0.6, fit: 0.9, finish: 'graticule' },
  { w: 512, h: 96, bg: '0,10,10', ink: '#c8fff4', glow: 'rgba(80,255,225,0.9)', bright: [0.6, 1.7, 1.6], fade: 0.5, text: 0.85, fit: 0.92, finish: 'grid' },
  { w: 512, h: 128, ...AMBER, fade: 1, text: 0.8, fit: 0.96, finish: 'dots' },
  { w: 512, h: 192, ...AMBER, fade: 0.4, text: 0.6, fit: 0.9, finish: 'scanlines' },
];

/** The dot-matrix marquee's bulbs across and down. */
const DOTS = { cols: 96, rows: 24 };

/** A screen's canvas, redrawn every frame with the face, and the material that shows it. */
function useScreen(rig: Rig, n: number) {
  const sc = SCREENS[n];
  const s = useMemo(() => {
    // OffscreenCanvases: the renderer runs in a worker, which has no document.
    const canvas = new OffscreenCanvas(sc.w, sc.h), g = canvas.getContext('2d')!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    const small = new OffscreenCanvas(DOTS.cols, DOTS.rows), sg = small.getContext('2d', { willReadFrequently: true })!;
    g.fillStyle = `rgb(${sc.bg})`; g.fillRect(0, 0, sc.w, sc.h);
    return { g, tex, sg, material: new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(...sc.bright) }) };
  }, [n]);
  useFrame(() => {
    const { g, sg } = s, { w, h } = sc;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    // Phosphor persistence: fade the last frame rather than clear it.
    g.fillStyle = `rgba(${sc.bg},${sc.fade})`;
    g.fillRect(0, 0, w, h);
    if (sc.finish === 'graticule') {
      g.strokeStyle = 'rgba(60,140,80,0.35)'; g.lineWidth = 1;
      for (let x = 32; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
      for (let y = 32; y < h; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    }
    if (sc.finish === 'dots') {
      // The face drawn small, one pixel a bulb; each bulb lit or dim by it.
      sg.clearRect(0, 0, DOTS.cols, DOTS.rows);
      sg.fillStyle = '#fff';
      drawAntic(sg, rig, DOTS.cols, DOTS.rows, DOTS.rows * sc.text, DOTS.cols * sc.fit);
      const px = sg.getImageData(0, 0, DOTS.cols, DOTS.rows).data, pw = w / DOTS.cols, ph = h / DOTS.rows, r = Math.min(pw, ph) * 0.38;
      for (const lit of [false, true]) {
        g.fillStyle = lit ? sc.ink : 'rgba(90,50,20,0.55)';
        g.beginPath();
        for (let k = 0; k < DOTS.cols * DOTS.rows; k++) {
          if ((px[k * 4 + 3] > 100) !== lit) continue;
          const cx = ((k % DOTS.cols) + 0.5) * pw, cy = (Math.floor(k / DOTS.cols) + 0.5) * ph;
          g.moveTo(cx + r, cy); g.arc(cx, cy, r, 0, Math.PI * 2);
        }
        g.fill();
      }
    } else {
      g.shadowColor = sc.glow; g.shadowBlur = 10;
      g.fillStyle = sc.ink;
      drawAntic(g, rig, w, h, h * sc.text, w * sc.fit);
      g.shadowBlur = 0;
    }
    if (sc.finish === 'grid') {
      // A vacuum-fluorescent tube's fine control grid over the glow.
      g.fillStyle = 'rgba(0,20,18,0.45)';
      for (let x = 0; x < w; x += 5) g.fillRect(x, 0, 1, h);
      for (let y = 0; y < h; y += 5) g.fillRect(0, y, w, 1);
    }
    if (sc.finish === 'scanlines') {
      g.fillStyle = 'rgba(0,0,0,0.3)';
      for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
      const v = g.createRadialGradient(w / 2, h / 2, h * 0.4, w / 2, h / 2, w * 0.6);
      v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.6)');
      g.fillStyle = v; g.fillRect(0, 0, w, h);
    }
    s.tex.needsUpdate = true;
  });
  return s.material;
}

/** A rounded rectangle `w` × `h` with corner radius `r`, its UVs spanning it. */
function roundedRect(w: number, h: number, r: number) {
  const s = new THREE.Shape(), x = w / 2, y = h / 2;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.quadraticCurveTo(x, -y, x, -y + r); s.lineTo(x, y - r); s.quadraticCurveTo(x, y, x - r, y);
  s.lineTo(-x + r, y); s.quadraticCurveTo(-x, y, -x, y - r); s.lineTo(-x, -y + r); s.quadraticCurveTo(-x, -y, -x + r, -y);
  const g = new THREE.ShapeGeometry(s, 6), pos = g.getAttribute('position'), uv = new Float32Array(pos.count * 2);
  for (let k = 0; k < pos.count; k++) { uv[k * 2] = (pos.getX(k) + x) / w; uv[k * 2 + 1] = (pos.getY(k) + y) / h; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

// ------------------------------------------------------------------ housings

const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const M = {
  iron: rustMaterial('#2c2724', 0.4),
  dark: std('#0b0c0e', 0.3, 0.7),
  bakelite: std('#2a1a12', 0.15, 0.45),
  brass: ELECTRO.brass,
  glass: ELECTRO.glass,
};

/** A brass knob with a pointer, facing the viewer. */
function Knob({ position, r = 0.022, turn = 0 }: { position: [number, number, number]; r?: number; turn?: number }) {
  return (
    <group position={position} rotation={[Math.PI / 2, 0, turn]}>
      <mesh material={M.brass}><cylinderGeometry args={[r, r * 1.1, r * 0.8, 14]} /></mesh>
      <mesh position={[0, r * 0.45, -r * 0.5]} material={M.dark}><boxGeometry args={[r * 0.25, 0.004, r * 0.9]} /></mesh>
    </group>
  );
}

/** Riveted brass corner brackets on a box's front corners, `w` × `h`, at depth z. */
function Corners({ w, h, z, y }: { w: number; h: number; z: number; y: number }) {
  return (
    <>
      {[-1, 1].flatMap((sx) => [-1, 1].map((sy) => (
        <group key={`${sx}${sy}`} position={[sx * (w / 2 - 0.018), y + sy * (h / 2 - 0.018), z]}>
          <mesh material={M.brass}><boxGeometry args={[0.04, 0.04, 0.008]} /></mesh>
          <mesh position={[0, 0, 0.006]} material={M.brass}><sphereGeometry args={[0.007, 6, 4]} /></mesh>
        </group>
      )))}
    </>
  );
}

/** 1. A round scope behind a riveted brass porthole in an iron box, two knobs under it. */
function Porthole({ rig }: { rig: Rig }) {
  const screen = useScreen(rig, 0);
  const box = useMemo(() => new RoundedBoxGeometry(0.46, 0.46, 0.15, 3, 0.03), []);
  return (
    <>
      <mesh geometry={box} position={[0, 0.24, 0]} material={M.iron} />
      <group position={[0, 0.27, 0.076]}>
        <mesh material={M.dark}><circleGeometry args={[0.165, 32]} /></mesh>
        <mesh position={[0, 0, 0.002]} material={screen}><circleGeometry args={[0.155, 40]} /></mesh>
        <mesh position={[0, 0, 0.012]} material={M.glass}><sphereGeometry args={[0.16, 24, 8, 0, Math.PI * 2, 0, 0.5]} /></mesh>
        <mesh material={M.brass}><torusGeometry args={[0.172, 0.018, 8, 40]} /></mesh>
        {Array.from({ length: 10 }, (_, n) => <mesh key={n} position={[Math.cos(n * 0.628) * 0.172, Math.sin(n * 0.628) * 0.172, 0.016]} material={M.brass}><sphereGeometry args={[0.007, 6, 4]} /></mesh>)}
      </group>
      <Knob position={[-0.12, 0.06, 0.08]} turn={0.6} />
      <Knob position={[0.12, 0.06, 0.08]} turn={-1.1} />
      <mesh position={[0, 0.06, 0.077]} material={M.brass}><boxGeometry args={[0.1, 0.022, 0.004]} /></mesh>
      <Corners w={0.46} h={0.46} z={0.077} y={0.24} />
    </>
  );
}

/** 2. A wide green scope in a long riveted iron box, a brass bezel round it, knobs either side. */
function Widescreen({ rig }: { rig: Rig }) {
  const screen = useScreen(rig, 1);
  const geo = useMemo(() => ({ box: new RoundedBoxGeometry(0.88, 0.36, 0.14, 3, 0.03), face: roundedRect(0.62, 0.2325, 0.04), rim: roundedRect(0.66, 0.27, 0.05) }), []);
  return (
    <>
      <mesh geometry={geo.box} position={[0, 0.2, 0]} material={M.iron} />
      <group position={[0, 0.21, 0.071]}>
        <mesh geometry={geo.rim} material={M.brass} />
        <mesh position={[0, 0, 0.002]} geometry={geo.face} material={screen} />
        <mesh position={[0, 0, 0.006]} geometry={geo.face} material={M.glass} />
      </group>
      {[-1, 1].map((s) => (
        <group key={s}>
          <Knob position={[s * 0.38, 0.27, 0.075]} turn={s * 0.7} />
          <Knob position={[s * 0.38, 0.15, 0.075]} r={0.016} turn={-s * 1.2} />
        </group>
      ))}
      <Corners w={0.88} h={0.36} z={0.072} y={0.2} />
    </>
  );
}

/**
 * 3. A vacuum-fluorescent tube: a long glass capsule lying on brass saddles on a bakelite plinth,
 * the glowing anode inside behind its fine grid, a getter flash silvering one end, its pins
 * wired down into the plinth.
 */
function Tube({ rig }: { rig: Rig }) {
  const screen = useScreen(rig, 2);
  return (
    <>
      <mesh position={[0, 0.04, 0]} material={M.bakelite}><boxGeometry args={[0.9, 0.06, 0.16]} /></mesh>
      {[0.022, 0.07].map((y) => <mesh key={y} position={[0, y, 0.081]} material={M.brass}><boxGeometry args={[0.9, 0.008, 0.004]} /></mesh>)}
      {[-0.33, 0.33].map((x) => <mesh key={x} position={[x, 0.11, 0]} material={M.brass}><boxGeometry args={[0.04, 0.08, 0.13]} /></mesh>)}
      <group position={[0, 0.2, 0]}>
        <mesh rotation={[0, 0, Math.PI / 2]} material={M.glass}><capsuleGeometry args={[0.085, 0.72, 6, 20]} /></mesh>
        <mesh position={[0, 0, -0.03]} material={M.dark}><planeGeometry args={[0.74, 0.15]} /></mesh>
        <mesh position={[0, 0, -0.025]} material={screen}><planeGeometry args={[0.7, 0.13125]} /></mesh>
        {/* The getter's silvered end, and the exhaust tip */}
        <mesh position={[0.43, 0, 0]} material={ELECTRO.chrome}><sphereGeometry args={[0.07, 12, 8, 0, Math.PI]} /></mesh>
        <mesh position={[-0.48, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={M.glass}><coneGeometry args={[0.015, 0.05, 8]} /></mesh>
      </group>
      {[-0.25, -0.12, 0.12, 0.25].map((x) => <mesh key={x} position={[x, 0.1, 0.02]} material={ELECTRO.copper}><cylinderGeometry args={[0.003, 0.003, 0.06, 4]} /></mesh>)}
      {[-1, 1].map((s) => <Finial key={s} height={0.06} position={[s * 0.42, 0.07, 0.03]} />)}
    </>
  );
}

const CHASERS = 26;
const BULB_ON = new THREE.Color(3, 1.6, 0.4), BULB_OFF = new THREE.Color(0.12, 0.06, 0.02);

/** 4. An amber dot-matrix strip in a riveted iron frame, chaser bulbs running round its rim. */
function Marquee({ rig }: { rig: Rig }) {
  const screen = useScreen(rig, 3);
  const w = 0.8, h = 0.2;
  const rim = useMemo(() => {
    const m = new THREE.InstancedMesh(new THREE.SphereGeometry(0.012, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffffff' }), CHASERS);
    const hw = w / 2 + 0.035, hh = h / 2 + 0.035, per = 4 * (hw + hh), at = new THREE.Matrix4();
    for (let k = 0; k < CHASERS; k++) {
      let d = (k / CHASERS) * per, x = 0, y = 0;
      if (d < 2 * hw) { x = -hw + d; y = hh; } else if ((d -= 2 * hw) < 2 * hh) { x = hw; y = hh - d; } else if ((d -= 2 * hh) < 2 * hw) { x = hw - d; y = -hh; } else { x = -hw; y = -hh + d - 2 * hw; }
      m.setMatrixAt(k, at.makeTranslation(x, y, 0));
      m.setColorAt(k, BULB_OFF);
    }
    return m;
  }, []);
  useFrame(() => {
    // Faster when it's talking or alarmed.
    const step = Math.floor(rig.t * (7 + rig.talk * 8 + rig.shake * 10));
    for (let k = 0; k < CHASERS; k++) rim.setColorAt(k, (k + step) % 3 === 0 ? BULB_ON : BULB_OFF);
    rim.instanceColor!.needsUpdate = true;
  });
  return (
    <>
      <group position={[0, 0.06 + h / 2 + 0.05, 0]}>
        <mesh position={[0, 0, -0.035]} material={M.iron}><boxGeometry args={[w + 0.12, h + 0.12, 0.09]} /></mesh>
        <mesh position={[0, 0, 0.011]} material={screen}><planeGeometry args={[w, h]} /></mesh>
        <group position={[0, 0, 0.018]}><primitive object={rim} /></group>
        <Corners w={w + 0.12} h={h + 0.12} z={0.012} y={0} />
      </group>
      {[-0.3, 0.3].map((x) => <mesh key={x} position={[x, 0.03, -0.035]} material={M.iron}><boxGeometry args={[0.05, 0.06, 0.08]} /></mesh>)}
    </>
  );
}

/**
 * 5. A wide amber monochrome screen in a bakelite cabinet: a brass bezel, vent slots and a
 * nameplate beneath, a power lamp that flickers with its voice.
 */
function Terminal({ rig }: { rig: Rig }) {
  const screen = useScreen(rig, 4);
  const lamp = useMemo(() => new THREE.MeshBasicMaterial({ color: '#000' }), []);
  useFrame(() => { const k = 0.6 + rig.talk * 0.8; lamp.color.setRGB(2.5 * k, 0.7 * k, 0.1 * k); });
  const geo = useMemo(() => ({ box: new RoundedBoxGeometry(0.86, 0.42, 0.18, 4, 0.05), face: roundedRect(0.62, 0.2325, 0.05), rim: roundedRect(0.67, 0.28, 0.06) }), []);
  return (
    <>
      <mesh geometry={geo.box} position={[0, 0.22, 0]} material={M.bakelite} />
      <group position={[-0.04, 0.25, 0.091]}>
        <mesh geometry={geo.rim} material={M.brass} />
        <mesh position={[0, 0, 0.002]} geometry={geo.face} material={screen} />
        <mesh position={[0, 0, 0.006]} geometry={geo.face} material={M.glass} />
      </group>
      {/* Vents down the right of the screen, a lamp and a knob */}
      {Array.from({ length: 6 }, (_, n) => <mesh key={n} position={[0.35, 0.36 - n * 0.03, 0.091]} material={M.dark}><boxGeometry args={[0.07, 0.01, 0.004]} /></mesh>)}
      <mesh position={[0.35, 0.13, 0.092]} material={lamp}><sphereGeometry args={[0.012, 10, 8]} /></mesh>
      <Knob position={[0.35, 0.07, 0.095]} r={0.018} turn={0.5} />
      <mesh position={[-0.04, 0.07, 0.091]} material={M.brass}><boxGeometry args={[0.16, 0.026, 0.004]} /></mesh>
      {[-0.36, 0.3].map((x) => <mesh key={x} position={[x, 0.006, 0]} material={M.brass}><boxGeometry args={[0.06, 0.012, 0.12]} /></mesh>)}
    </>
  );
}

// ------------------------------------------------------------------ the face on the base

/** The base's face, on the display `game.faceDisplay` picks, standing on the deck at FACE.x. */
export function FaceScreen({ game, y, z }: { game: Game; y: number; z: number }) {
  const { rig, ref } = useRig(game);
  // Switching displays (C) swaps the housing: re-render when it changes.
  const shown = useRef(game.faceDisplay);
  useFrame(() => { if (game.faceDisplay !== shown.current) { shown.current = game.faceDisplay; game.entityVersion++; } });
  const d = game.faceDisplay;
  return (
    <group ref={ref} position={[FACE.x, y, z]} scale={FACE.scale}>
      <group key={d}>
        {d === 1 && <Porthole rig={rig} />}
        {d === 2 && <Widescreen rig={rig} />}
        {d === 3 && <Tube rig={rig} />}
        {d === 4 && <Marquee rig={rig} />}
        {d === 5 && <Terminal rig={rig} />}
      </group>
    </group>
  );
}
