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
 * player. Every design (FACE_STYLES) draws the same rig: eyes that blink, follow the cursor and
 * squeeze shut when it's pleased; brows; a mouth that moves while it says a line (see Game.voice);
 * all eased toward the mood of what it's saying. Origin on the deck under the screen's centre.
 */

// ------------------------------------------------------------------ the rig

/** The face's features, each eased toward its mood's value (see MOODS). */
interface Rig {
  /** Eyes: how open (1 normal, more when alarmed), and how far squeezed into happy arcs. */
  open: number; arc: number;
  /** Pupil size, and where the eyes look (-1..1 each way). */
  pupil: number; lookX: number; lookY: number;
  /** Brows: raised (+) or lowered, angled (+ cross, - worried), and one up, one down (puzzled). */
  browUp: number; browTilt: number; browAsym: number;
  /** Mouth: curve (+ smile), how far open, and a wobble along it. */
  curve: number; gape: number; wobble: number;
  /** Shaking (alarmed), bouncing (elated), and nodding off. */
  shake: number; bounce: number; sleep: number;
  /** While talking: how far the mouth is open this instant. */
  talk: number;
  blink: number;
  t: number;
}

type Target = Omit<Rig, 'lookX' | 'lookY' | 'talk' | 'blink' | 't'>;
const BASE: Target = { open: 1, arc: 0, pupil: 1, browUp: 0, browTilt: 0, browAsym: 0, curve: 0.15, gape: 0, wobble: 0, shake: 0, bounce: 0, sleep: 0 };
const MOODS: Record<Mood, Target> = {
  neutral: BASE,
  happy: { ...BASE, open: 0.95, arc: 0.25, browUp: 0.2, curve: 0.7 },
  elated: { ...BASE, open: 1, arc: 1, browUp: 0.6, curve: 1, gape: 0.45, bounce: 1 },
  puzzled: { ...BASE, open: 0.9, pupil: 0.85, browAsym: 1, curve: -0.1, wobble: 1 },
  worried: { ...BASE, open: 1.05, pupil: 0.75, browUp: 0.3, browTilt: -1, curve: -0.55, wobble: 0.4 },
  alarmed: { ...BASE, open: 1.35, pupil: 0.55, browUp: 1, browTilt: -0.4, curve: -0.3, gape: 0.8, shake: 1 },
  sleepy: { ...BASE, open: 0.12, pupil: 0.9, browUp: -0.3, curve: 0, gape: 0.12, sleep: 1 },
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
  const rig = useRef<Rig>({ ...BASE, lookX: 0, lookY: 0, talk: 0, blink: 1, t: 0 }).current;
  const blink = useRef({ next: 2, at: -1 }).current;
  const world = useMemo(() => new THREE.Vector3(), []);
  const ref = useRef<THREE.Group>(null!);
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    rig.t = t;
    const { mood, talking } = moodOf(game);
    const target = MOODS[mood], k = Math.min(1, dt * 7);
    for (const key of Object.keys(target) as (keyof Target)[]) rig[key] += (target[key] - rig[key]) * k;
    // Syllables: a quick flap, swelling and fading over each word or so.
    const syllable = Math.abs(Math.sin(t * 13)) * (0.55 + 0.45 * Math.sin(t * 3.1)) * (0.7 + 0.3 * Math.sin(t * 7.7));
    rig.talk += ((talking ? syllable : 0) - rig.talk) * Math.min(1, dt * 20);
    // Blink every few seconds (not while asleep), now and then twice.
    if (t > blink.next) { blink.at = t; blink.next = t + (Math.random() < 0.2 ? 0.25 : 2 + Math.random() * 3.5); }
    const b = (t - blink.at) / 0.14;
    rig.blink = b >= 0 && b < 1 ? Math.abs(b * 2 - 1) : 1;
    // Look at the cursor, else idly about the cavern.
    ref.current?.getWorldPosition(world);
    const c = view.cursor;
    const lx = c ? (c.x - world.x) / 2.5 : Math.sin(t * 0.37) * 0.6 + Math.sin(t * 0.13) * 0.3;
    const ly = c ? (c.y - world.y - 0.2) / 2 : Math.sin(t * 0.29) * 0.3 - 0.15;
    rig.lookX += (Math.max(-1, Math.min(1, lx)) - rig.lookX) * Math.min(1, dt * 5);
    rig.lookY += (Math.max(-1, Math.min(1, ly)) - rig.lookY) * Math.min(1, dt * 5);
  });
  return { rig, ref };
}

// ------------------------------------------------------------------ drawing the face

type Ctx = OffscreenCanvasRenderingContext2D;

/** A canvas and its texture, redrawn each frame. */
function useCanvas(w: number, h: number) {
  return useMemo(() => {
    // An OffscreenCanvas: the renderer runs in a worker, which has no document.
    const canvas = new OffscreenCanvas(w, h);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { g: canvas.getContext('2d')!, tex, w, h };
  }, [w, h]);
}

/**
 * Draw in face units on a `w` × `h` canvas: y up, 1 unit = half the canvas height (so x runs to
 * ±w/h), centred and nudged by the rig's shake and bounce.
 */
function faceSpace(g: Ctx, w: number, h: number, rig: Rig, scale = 1) {
  const s = (h / 2) * scale;
  const jx = rig.shake * (Math.random() - 0.5) * 0.05, jy = rig.shake * (Math.random() - 0.5) * 0.05 + rig.bounce * Math.abs(Math.sin(rig.t * 7)) * 0.06;
  g.setTransform(s, 0, 0, -s, w / 2 + jx * s, h / 2 - jy * s);
}

/** How open each eye is now: the mood's openness, the blink, and dozing. */
const eyeOpen = (rig: Rig) => Math.max(0.04, rig.open * rig.blink * (1 - rig.sleep * 0.85 * (0.85 + 0.15 * Math.sin(rig.t * 1.3))));

/**
 * One eye at (cx, cy), `side` -1 left / 1 right, `r` across: its outline (or a happy arc), its
 * pupil looking where the rig looks, and its brow. `fill` draws the eye white filled (cartoon).
 */
function drawEye(g: Ctx, rig: Rig, side: number, cx: number, cy: number, r: number, opts: { pupil?: boolean; brow?: boolean; fill?: string; ink?: string; lw: number }) {
  const open = eyeOpen(rig), ry = r * 1.25 * open;
  g.lineWidth = opts.lw;
  g.lineCap = 'round'; g.lineJoin = 'round';
  if (rig.arc > 0.55 && open > 0.3) {
    // Squeezed happy: an upturned arc.
    g.beginPath();
    g.arc(cx, cy - r * 0.35, r * 0.85, Math.PI * 0.15, Math.PI * 0.85);
    g.stroke();
  } else if (open < 0.2) {
    g.beginPath(); g.moveTo(cx - r, cy); g.quadraticCurveTo(cx, cy - r * 0.25, cx + r, cy); g.stroke();
  } else {
    g.beginPath();
    g.ellipse(cx, cy, r, ry, 0, 0, Math.PI * 2);
    if (opts.fill) { const s = g.strokeStyle; g.fillStyle = opts.fill; g.fill(); g.strokeStyle = s; }
    g.stroke();
    if (opts.pupil !== false) {
      const pr = r * 0.42 * rig.pupil, px = cx + rig.lookX * (r - pr) * 0.8, py = cy + rig.lookY * Math.max(0, ry - pr) * 0.8;
      g.save();
      g.beginPath(); g.ellipse(cx, cy, r, ry, 0, 0, Math.PI * 2); g.clip();
      g.fillStyle = opts.ink ?? (g.strokeStyle as string);
      g.beginPath(); g.arc(px, py, pr, 0, Math.PI * 2); g.fill();
      if (opts.fill) {
        // A cartoon's pie-cut glint.
        g.fillStyle = opts.fill;
        g.beginPath(); g.moveTo(px, py); g.arc(px, py, pr * 0.9, Math.PI * 0.15, Math.PI * 0.45); g.closePath(); g.fill();
      }
      g.restore();
    }
  }
  if (opts.brow !== false) {
    // Brows: inner end (toward the middle) up when worried, down when cross; one cocked when puzzled.
    const lift = r * (0.45 + rig.browUp * 0.35) + ry * 0.75 + rig.browAsym * side * r * 0.35;
    const inner = -rig.browTilt * r * 0.4, by = cy + lift;
    g.beginPath();
    g.moveTo(cx + side * r * 1.0, by - rig.browAsym * side * r * 0.1);
    g.quadraticCurveTo(cx, by + r * 0.2, cx - side * r * 0.9, by + inner);
    g.stroke();
  }
}

/** The mouth at (0, cy), `hw` half-wide: a curve that smiles or frowns, opening as it talks. */
function drawMouth(g: Ctx, rig: Rig, cy: number, hw: number, opts: { fill?: string; lw: number; wave?: boolean }) {
  const open = Math.min(1, rig.gape + rig.talk * 0.75), bend = -rig.curve * hw * 0.55, n = 24;
  const upper = (x: number) => cy + bend * (1 - (x / hw) ** 2) + Math.sin(x * 22 + rig.t * 6) * rig.wobble * hw * 0.05;
  const lower = (x: number) => upper(x) - open * hw * 0.5 * (1 - (x / hw) ** 2);
  g.lineWidth = opts.lw;
  g.lineCap = 'round'; g.lineJoin = 'round';
  if (opts.wave) {
    // The scope's mouth: a trace that rings with the voice.
    g.beginPath();
    for (let k = 0; k <= 48; k++) {
      const x = -hw + (k / 48) * 2 * hw, env = 1 - (x / hw) ** 2;
      const y = upper(x) + Math.sin(x * 40 - rig.t * 30) * rig.talk * hw * 0.35 * env + Math.sin(x * 13 + rig.t * 9) * rig.gape * hw * 0.2 * env;
      if (k) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
    return;
  }
  g.beginPath();
  for (let k = 0; k <= n; k++) { const x = -hw + (k / n) * 2 * hw; if (k) g.lineTo(x, upper(x)); else g.moveTo(x, upper(x)); }
  if (open > 0.06) {
    for (let k = n; k >= 0; k--) { const x = -hw + (k / n) * 2 * hw; g.lineTo(x, lower(x)); }
    g.closePath();
    if (opts.fill) { g.fillStyle = opts.fill; g.fill(); }
  }
  g.stroke();
}

/** Zs floating up from a dozing face, at (x, y) in face units. */
function drawZs(g: Ctx, rig: Rig, x: number, y: number, size: number, lw: number) {
  if (rig.sleep < 0.5) return;
  g.lineWidth = lw;
  for (let n = 0; n < 3; n++) {
    const f = (rig.t * 0.35 + n / 3) % 1, s = size * (0.5 + f), zx = x + f * size * 1.5 + Math.sin(f * 6 + n) * size * 0.3, zy = y + f * size * 3;
    g.globalAlpha = Math.sin(f * Math.PI);
    g.beginPath(); g.moveTo(zx, zy + s); g.lineTo(zx + s, zy + s); g.lineTo(zx, zy); g.lineTo(zx + s, zy); g.stroke();
  }
  g.globalAlpha = 1;
}

/** The whole face in outline, as the scope and the projection draw it. */
function drawLineFace(g: Ctx, rig: Rig, lw: number, scale = 1) {
  drawEye(g, rig, -1, -0.5 * scale, 0.18 * scale, 0.2 * scale, { lw });
  drawEye(g, rig, 1, 0.5 * scale, 0.18 * scale, 0.2 * scale, { lw });
  drawMouth(g, rig, -0.42 * scale, 0.36 * scale, { lw });
  drawZs(g, rig, 0.62 * scale, 0.45 * scale, 0.12 * scale, lw * 0.8);
}

// ------------------------------------------------------------------ shared housing parts

const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const M = {
  bakelite: std('#1a1210', 0.15, 0.5),
  iron: rustMaterial('#2c2724', 0.4),
  dark: std('#0b0c0e', 0.3, 0.7),
  wood: std('#6b3f1f', 0.05, 0.55),
  woodDark: std('#3d2412', 0.05, 0.7),
  brass: ELECTRO.brass,
  chrome: ELECTRO.chrome,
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

// ------------------------------------------------------------------ 1. nixie noggin

const NIXIE_GLOW = new THREE.Color(2.8, 0.75, 0.2);
const nixieMaterial = (map: THREE.Texture) => new THREE.MeshBasicMaterial({ map, color: NIXIE_GLOW, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });

/** Wire-stroke glow on a nixie canvas, with the unlit cathodes stacked faintly behind. */
function nixieStyle(g: Ctx, w: number, h: number, ghost: (g: Ctx) => void) {
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, w, h);
  g.shadowBlur = 0;
  g.strokeStyle = 'rgba(120,70,50,0.1)';
  ghost(g);
  g.shadowColor = 'rgba(255,80,30,0.9)'; g.shadowBlur = 7;
  g.strokeStyle = '#fff2e0';
}

/**
 * A bakelite head with three big nixie tubes behind its glass: an eye in each tall one, and the
 * mouth in a long one lying across beneath them, all in glowing orange wire.
 */
function NixieFace({ rig }: { rig: Rig }) {
  const eyes = [useCanvas(96, 128), useCanvas(96, 128)], mouth = useCanvas(192, 64);
  const mats = useMemo(() => ({ eyes: eyes.map((c) => nixieMaterial(c.tex)), mouth: nixieMaterial(mouth.tex), mesh: new THREE.MeshBasicMaterial({ color: '#3a2a1a', transparent: true, opacity: 0.45, wireframe: true }) }), []);
  useFrame(() => {
    eyes.forEach((c, n) => {
      nixieStyle(c.g, c.w, c.h, (g) => {
        g.lineWidth = 1.2;
        for (let k = 0; k < 3; k++) { g.beginPath(); g.ellipse(c.w / 2, c.h * 0.58, 18 + k * 7, 26 + k * 6, 0, 0, Math.PI * 2); g.stroke(); }
      });
      faceSpace(c.g, c.w, c.h, rig, 0.95);
      drawEye(c.g, rig, n ? 1 : -1, 0, -0.15, 0.42, { lw: 0.07 });
      if (n === 1) drawZs(c.g, rig, 0.35, 0.3, 0.16, 0.05);
      c.tex.needsUpdate = true;
    });
    nixieStyle(mouth.g, mouth.w, mouth.h, (g) => {
      g.lineWidth = 1.2;
      for (let k = 0; k < 3; k++) { g.beginPath(); g.moveTo(30, 20 + k * 12); g.quadraticCurveTo(96, 44 - k * 12, 162, 20 + k * 12); g.stroke(); }
    });
    faceSpace(mouth.g, mouth.w, mouth.h, rig, 0.95);
    drawMouth(mouth.g, { ...rig, curve: rig.curve * 0.8 }, 0.25, 1.9, { lw: 0.09 });
    mouth.tex.needsUpdate = true;
  });
  const box = useMemo(() => new RoundedBoxGeometry(0.56, 0.42, 0.1, 3, 0.03), []);
  return (
    <>
      {/* The head: a bakelite case open at the front, the tubes standing in it before a dark back */}
      <mesh geometry={box} position={[0, 0.22, -0.04]} material={M.bakelite} />
      <mesh position={[0, 0.22, 0.012]} material={M.dark}><boxGeometry args={[0.48, 0.34, 0.004]} /></mesh>
      {/* Brass bezel round the opening, feet */}
      {[0.4, 0.04].map((y) => <mesh key={y} position={[0, y, 0.016]} material={M.brass}><boxGeometry args={[0.52, 0.018, 0.016]} /></mesh>)}
      {[-0.252, 0.252].map((x) => <mesh key={x} position={[x, 0.22, 0.016]} material={M.brass}><boxGeometry args={[0.018, 0.37, 0.016]} /></mesh>)}
      {[-0.22, 0.22].map((x) => <mesh key={x} position={[x, 0.008, -0.04]} material={M.brass}><boxGeometry args={[0.07, 0.016, 0.1]} /></mesh>)}
      {/* The eye tubes standing up, the mouth tube lying across */}
      {[-0.11, 0.11].map((x, n) => (
        <group key={x} position={[x, 0.27, 0.075]}>
          <mesh material={M.glass}><capsuleGeometry args={[0.06, 0.1, 4, 16]} /></mesh>
          <mesh position={[0, 0, -0.01]} material={mats.mesh}><planeGeometry args={[0.09, 0.14, 4, 6]} /></mesh>
          <mesh position={[0, 0, 0.004]} material={mats.eyes[n]}><planeGeometry args={[0.105, 0.14]} /></mesh>
          <mesh position={[0, -0.12, 0]} material={M.dark}><cylinderGeometry args={[0.055, 0.06, 0.03, 14]} /></mesh>
        </group>
      ))}
      <group position={[0, 0.1, 0.075]}>
        <mesh rotation={[0, 0, Math.PI / 2]} material={M.glass}><capsuleGeometry args={[0.04, 0.24, 4, 16]} /></mesh>
        <mesh position={[0, 0, 0.004]} material={mats.mouth}><planeGeometry args={[0.27, 0.09]} /></mesh>
      </group>
      {[-1, 1].map((s) => <Finial key={s} height={0.07} position={[s * 0.24, 0.43, -0.04]} />)}
    </>
  );
}

// ------------------------------------------------------------------ 2. oscilloscope

/**
 * A round green phosphor scope in a riveted iron box behind a brass porthole, with a graticule,
 * trails as the trace fades, and a mouth that's a live waveform. Two knobs under it.
 */
function ScopeFace({ rig }: { rig: Rig }) {
  const c = useCanvas(256, 256);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: c.tex, color: new THREE.Color(0.7, 1.6, 0.8) }), [c]);
  useFrame(() => {
    const g = c.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    // Phosphor persistence: fade the last frame rather than clear it.
    g.fillStyle = 'rgba(2,10,4,0.35)';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = 'rgba(60,140,80,0.35)'; g.lineWidth = 1;
    for (let k = 1; k < 8; k++) { g.beginPath(); g.moveTo(k * 32, 0); g.lineTo(k * 32, 256); g.moveTo(0, k * 32); g.lineTo(256, k * 32); g.stroke(); }
    faceSpace(g, 256, 256, rig, 0.9);
    g.shadowColor = 'rgba(120,255,140,0.9)'; g.shadowBlur = 10;
    g.strokeStyle = '#d8ffd8'; g.fillStyle = '#d8ffd8';
    drawEye(g, rig, -1, -0.38, 0.22, 0.17, { lw: 0.045 });
    drawEye(g, rig, 1, 0.38, 0.22, 0.17, { lw: 0.045 });
    drawMouth(g, rig, -0.36, 0.5, { lw: 0.045, wave: true });
    drawZs(g, rig, 0.5, 0.5, 0.1, 0.035);
    c.tex.needsUpdate = true;
  });
  const box = useMemo(() => new RoundedBoxGeometry(0.46, 0.46, 0.15, 3, 0.03), []);
  return (
    <>
      <mesh geometry={box} position={[0, 0.24, 0]} material={M.iron} />
      <group position={[0, 0.27, 0.076]}>
        <mesh material={M.dark}><circleGeometry args={[0.165, 32]} /></mesh>
        <mesh position={[0, 0, 0.002]} material={mat}><circleGeometry args={[0.155, 40]} /></mesh>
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

// ------------------------------------------------------------------ 3 and 4: dot screens

/**
 * The face drawn small enough for a dot screen, `cols` × `rows`: which dots are lit. Bold
 * shapes, since each feature is only a few dots: eyes as filled blobs that shift as they look,
 * brows only when they say something, a one-dot-thick mouth.
 */
function rasterFace(cols: number, rows: number) {
  const canvas = new OffscreenCanvas(cols, rows), g = canvas.getContext('2d', { willReadFrequently: true })!;
  const out = new Uint8Array(cols * rows);
  return (rig: Rig) => {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cols, rows);
    faceSpace(g, cols, rows, rig, 0.95);
    g.strokeStyle = '#fff'; g.fillStyle = '#fff';
    const open = eyeOpen(rig), u = 2 / rows;
    [-1, 1].forEach((side) => {
      const cx = side * 0.42 + rig.lookX * 0.12, cy = 0.2 + rig.lookY * 0.1;
      if (rig.arc > 0.55 && open > 0.3) {
        g.lineWidth = u * 1.1;
        g.beginPath(); g.moveTo(cx - 0.2, cy - 0.05); g.lineTo(cx, cy + 0.15); g.lineTo(cx + 0.2, cy - 0.05); g.stroke();
      } else if (open < 0.3) {
        g.fillRect(cx - 0.2, cy - u / 2, 0.4, u);
      } else {
        g.beginPath(); g.ellipse(cx, cy, 0.19 + rig.pupil * 0.04, 0.27 * open, 0, 0, Math.PI * 2); g.fill();
      }
      if (Math.abs(rig.browTilt) > 0.3 || rig.browAsym > 0.3 || rig.browUp > 0.5) {
        g.lineWidth = u;
        const by = 0.55 + rig.browUp * 0.06 + rig.browAsym * side * 0.1;
        g.beginPath(); g.moveTo(side * 0.62, by); g.lineTo(side * 0.24, by - rig.browTilt * 0.12); g.stroke();
      }
    });
    drawMouth(g, { ...rig, wobble: rig.wobble * 0.5 }, -0.45, 0.42, { lw: u, fill: '#fff' });
    if (rig.sleep > 0.5) {
      const f = (rig.t * 0.5) % 1;
      g.lineWidth = u * 0.9;
      g.beginPath(); g.moveTo(0.7, 0.5 + f * 0.4); g.lineTo(0.85, 0.5 + f * 0.4); g.lineTo(0.7, 0.35 + f * 0.4); g.lineTo(0.85, 0.35 + f * 0.4); g.stroke();
    }
    const px = g.getImageData(0, 0, cols, rows).data;
    for (let k = 0; k < out.length; k++) out[k] = px[k * 4 + 3] > 110 ? 1 : 0;
    return out;
  };
}

const MQ = { cols: 15, rows: 10, pitch: 0.03, rim: 24 };
const BULB_ON = new THREE.Color(3, 1.45, 0.35), BULB_OFF = new THREE.Color(0.09, 0.05, 0.03);

/**
 * A theatre marquee: a grid of little amber bulbs in a riveted frame, lit to draw the face (each
 * fades up and down like a filament), with chaser bulbs running round the rim.
 */
function MarqueeFace({ rig }: { rig: Rig }) {
  const draw = useMemo(() => rasterFace(MQ.cols, MQ.rows), []);
  const { grid, rim, level } = useMemo(() => {
    const bulb = new THREE.SphereGeometry(0.0115, 8, 6), mat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    const grid = new THREE.InstancedMesh(bulb, mat, MQ.cols * MQ.rows), m = new THREE.Matrix4();
    for (let k = 0; k < MQ.cols * MQ.rows; k++) {
      grid.setMatrixAt(k, m.makeTranslation(((k % MQ.cols) - (MQ.cols - 1) / 2) * MQ.pitch, ((MQ.rows - 1) / 2 - Math.floor(k / MQ.cols)) * MQ.pitch, 0));
      grid.setColorAt(k, BULB_OFF);
    }
    const rim = new THREE.InstancedMesh(bulb, mat, MQ.rim);
    const hw = (MQ.cols + 1) / 2 * MQ.pitch + 0.012, hh = (MQ.rows + 1) / 2 * MQ.pitch + 0.012, per = 2 * (hw + hh);
    for (let k = 0; k < MQ.rim; k++) {
      let d = (k / MQ.rim) * 2 * per, x = 0, y = 0;
      if (d < 2 * hw) { x = -hw + d; y = hh; } else if ((d -= 2 * hw) < 2 * hh) { x = hw; y = hh - d; } else if ((d -= 2 * hh) < 2 * hw) { x = hw - d; y = -hh; } else { d -= 2 * hw; x = -hw; y = -hh + d; }
      rim.setMatrixAt(k, m.makeTranslation(x, y, 0));
      rim.setColorAt(k, BULB_OFF);
    }
    return { grid, rim, level: new Float32Array(MQ.cols * MQ.rows) };
  }, []);
  const c = useMemo(() => new THREE.Color(), []);
  useFrame((_, dt) => {
    const on = draw(rig);
    for (let k = 0; k < on.length; k++) {
      // Filaments warm up quickly and cool a little slower.
      level[k] += ((on[k] ? 1 : 0) - level[k]) * Math.min(1, dt * (on[k] ? 22 : 12));
      grid.setColorAt(k, c.copy(BULB_OFF).lerp(BULB_ON, level[k]));
    }
    grid.instanceColor!.needsUpdate = true;
    const step = Math.floor(rig.t * (8 + rig.talk * 10 + rig.shake * 12));
    for (let k = 0; k < MQ.rim; k++) rim.setColorAt(k, c.copy((k + step) % 3 === 0 ? BULB_ON : BULB_OFF).multiplyScalar((k + step) % 3 === 0 ? 0.8 : 1));
    rim.instanceColor!.needsUpdate = true;
  });
  const w = (MQ.cols + 2.4) * MQ.pitch, h = (MQ.rows + 2.4) * MQ.pitch;
  return (
    <>
      <group position={[0, 0.06 + h / 2, 0]}>
        <mesh position={[0, 0, -0.04]} material={M.iron}><boxGeometry args={[w + 0.04, h + 0.04, 0.1]} /></mesh>
        <mesh position={[0, 0, 0.012]} material={M.dark}><boxGeometry args={[w - 0.02, h - 0.02, 0.004]} /></mesh>
        <group position={[0, 0, 0.026]}>
          <primitive object={grid} />
          <primitive object={rim} />
        </group>
        <Corners w={w + 0.04} h={h + 0.04} z={0.014} y={0} />
      </group>
      {/* Two iron legs onto the deck, and a little marquee sign-board on top */}
      {[-0.18, 0.18].map((x) => <mesh key={x} position={[x, 0.03, -0.04]} material={M.iron}><boxGeometry args={[0.04, 0.06, 0.08]} /></mesh>)}
      <group position={[0, 0.06 + h + 0.045, -0.02]}>
        <mesh material={M.brass}><boxGeometry args={[0.2, 0.05, 0.03]} /></mesh>
        <mesh position={[0, 0, 0.016]} material={M.dark}><boxGeometry args={[0.18, 0.034, 0.002]} /></mesh>
      </group>
    </>
  );
}

const FD = { cols: 16, rows: 11, pitch: 0.029, r: 0.0128 };

/**
 * A flip-dot panel: discs painted yellow on one face and black on the other, each turning over
 * when its dot changes, the change rippling across the panel left to right.
 */
function FlipDotFace({ rig }: { rig: Rig }) {
  const draw = useMemo(() => rasterFace(FD.cols, FD.rows), []);
  const { dots, state } = useMemo(() => {
    // A thin disc, yellow on its front cap, black on its back and rim (vertex colours, one draw).
    const g = new THREE.CylinderGeometry(FD.r, FD.r, 0.003, 14, 1);
    const pos = g.getAttribute('position'), nrm = g.getAttribute('normal'), col = new Float32Array(pos.count * 3);
    for (let k = 0; k < pos.count; k++) {
      const front = nrm.getY(k) > 0.9;
      col.set(front ? [1.25, 1.0, 0.12] : [0.02, 0.02, 0.02], k * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.rotateX(Math.PI / 2);
    const dots = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ vertexColors: true }), FD.cols * FD.rows);
    const n = FD.cols * FD.rows;
    return { dots, state: { shown: new Uint8Array(n), angle: new Float32Array(n).fill(Math.PI), due: new Float32Array(n) } };
  }, []);
  const m = useMemo(() => new THREE.Matrix4(), []), q = useMemo(() => new THREE.Quaternion(), []), e = useMemo(() => new THREE.Euler(), []);
  const p = useMemo(() => new THREE.Vector3(), []), one = useMemo(() => new THREE.Vector3(1, 1, 1), []);
  useFrame((_, dt) => {
    const on = draw(rig);
    const t = rig.t;
    for (let k = 0; k < on.length; k++) {
      if (on[k] !== state.shown[k]) { state.shown[k] = on[k]; state.due[k] = t + (k % FD.cols) * 0.012; }
      const want = on[k] ? 0 : Math.PI;
      if (t >= state.due[k] && state.angle[k] !== want) {
        state.angle[k] = want > state.angle[k] ? Math.min(want, state.angle[k] + dt * 28) : Math.max(want, state.angle[k] - dt * 28);
      }
      p.set(((k % FD.cols) - (FD.cols - 1) / 2) * FD.pitch, ((FD.rows - 1) / 2 - Math.floor(k / FD.cols)) * FD.pitch, 0);
      dots.setMatrixAt(k, m.compose(p, q.setFromEuler(e.set(state.angle[k], 0, 0)), one));
    }
    dots.instanceMatrix.needsUpdate = true;
  });
  const w = (FD.cols + 1.2) * FD.pitch, h = (FD.rows + 1.2) * FD.pitch;
  return (
    <>
      <group position={[0, 0.05 + h / 2, 0]}>
        <mesh position={[0, 0, -0.03]} material={M.dark}><boxGeometry args={[w + 0.05, h + 0.05, 0.08]} /></mesh>
        <mesh position={[0, 0, 0.011]} material={M.bakelite}><boxGeometry args={[w, h, 0.002]} /></mesh>
        <group position={[0, 0, 0.02]}><primitive object={dots} /></group>
        {/* Brass frame strips and a bolt in each corner */}
        {[-1, 1].map((s) => <mesh key={`h${s}`} position={[0, s * (h / 2 + 0.018), 0.012]} material={M.brass}><boxGeometry args={[w + 0.06, 0.014, 0.01]} /></mesh>)}
        {[-1, 1].map((s) => <mesh key={`v${s}`} position={[s * (w / 2 + 0.018), 0, 0.012]} material={M.brass}><boxGeometry args={[0.014, h + 0.05, 0.01]} /></mesh>)}
        <Corners w={w + 0.05} h={h + 0.05} z={0.018} y={0} />
      </group>
      <mesh position={[0, 0.025, -0.03]} material={M.iron}><boxGeometry args={[0.3, 0.05, 0.08]} /></mesh>
    </>
  );
}

// ------------------------------------------------------------------ 5. parlour set

/**
 * A wooden cabinet television on brass feet, rabbit ears on top (they quiver when it's alarmed),
 * dials and a speaker grille beside a rounded screen showing a black-and-white cartoon face with
 * film grain, a rolling bar and flicker.
 */
function ParlourFace({ rig }: { rig: Rig }) {
  const c = useCanvas(256, 192);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: c.tex, color: new THREE.Color(1.15, 1.1, 1.0) }), [c]);
  const ears = useRef<THREE.Group>(null!);
  useFrame(() => {
    const g = c.g, t = rig.t;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    const flick = 0.92 + Math.random() * 0.08;
    g.fillStyle = `rgb(${Math.round(196 * flick)},${Math.round(192 * flick)},${Math.round(180 * flick)})`;
    g.fillRect(0, 0, 256, 192);
    faceSpace(g, 256, 192, rig, 0.95);
    g.strokeStyle = '#141210';
    drawEye(g, rig, -1, -0.4, 0.2, 0.24, { lw: 0.055, fill: '#f4f0e6', ink: '#141210' });
    drawEye(g, rig, 1, 0.4, 0.2, 0.24, { lw: 0.055, fill: '#f4f0e6', ink: '#141210' });
    drawMouth(g, rig, -0.45, 0.5, { lw: 0.055, fill: '#2a1414' });
    drawZs(g, rig, 0.75, 0.5, 0.13, 0.045);
    g.setTransform(1, 0, 0, 1, 0, 0);
    // Grain, a slow rolling bar, scanlines and a vignette.
    for (let k = 0; k < 260; k++) {
      g.fillStyle = Math.random() < 0.5 ? 'rgba(0,0,0,0.25)' : 'rgba(255,255,255,0.25)';
      g.fillRect(Math.random() * 256, Math.random() * 192, 1.5, 1.5);
    }
    const bar = ((t * 40) % 260) - 40;
    g.fillStyle = 'rgba(255,255,255,0.08)'; g.fillRect(0, bar, 256, 26);
    g.fillStyle = 'rgba(0,0,0,0.12)';
    for (let y = 0; y < 192; y += 3) g.fillRect(0, y, 256, 1);
    const v = g.createRadialGradient(128, 96, 60, 128, 96, 160);
    v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,0.75)');
    g.fillStyle = v; g.fillRect(0, 0, 256, 192);
    c.tex.needsUpdate = true;
    ears.current.children.forEach((e, n) => { e.rotation.z = (n ? -0.45 : 0.45) + Math.sin(t * 30 + n) * 0.06 * (rig.shake + rig.talk * 0.3); });
  });
  const cab = useMemo(() => new RoundedBoxGeometry(0.58, 0.4, 0.2, 4, 0.05), []);
  const screen = useMemo(() => {
    const s = new THREE.Shape(), w = 0.17, h = 0.13, r = 0.04;
    s.moveTo(-w + r, -h); s.lineTo(w - r, -h); s.quadraticCurveTo(w, -h, w, -h + r); s.lineTo(w, h - r); s.quadraticCurveTo(w, h, w - r, h);
    s.lineTo(-w + r, h); s.quadraticCurveTo(-w, h, -w, h - r); s.lineTo(-w, -h + r); s.quadraticCurveTo(-w, -h, -w + r, -h);
    const g = new THREE.ShapeGeometry(s, 8);
    // UVs across the shape's box, so the whole picture fits the screen.
    const pos = g.getAttribute('position'), uv = new Float32Array(pos.count * 2);
    for (let k = 0; k < pos.count; k++) { uv[k * 2] = (pos.getX(k) + w) / (2 * w); uv[k * 2 + 1] = (pos.getY(k) + h) / (2 * h); }
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    return g;
  }, []);
  return (
    <>
      <mesh geometry={cab} position={[0, 0.25, 0]} material={M.wood} />
      <group position={[-0.07, 0.26, 0.101]}>
        <mesh scale={1.12} geometry={screen} material={M.woodDark} />
        <mesh position={[0, 0, 0.002]} geometry={screen} material={mat} />
        <mesh position={[0, 0, 0.004]} geometry={screen} material={M.glass} />
      </group>
      {/* Dials over a slatted speaker grille */}
      <Knob position={[0.2, 0.37, 0.1]} r={0.026} turn={0.4} />
      <Knob position={[0.2, 0.28, 0.1]} r={0.02} turn={-0.9} />
      {[0, 1, 2, 3].map((n) => <mesh key={n} position={[0.2, 0.2 - n * 0.022, 0.1]} material={M.brass}><boxGeometry args={[0.08, 0.008, 0.006]} /></mesh>)}
      {[-0.22, 0.22].map((x) => <mesh key={x} position={[x, 0.025, 0]} material={M.brass}><cylinderGeometry args={[0.018, 0.012, 0.05, 8]} /></mesh>)}
      <group ref={ears} position={[0.05, 0.45, -0.02]}>
        {[0, 1].map((n) => (
          <group key={n} rotation={[0, 0, n ? -0.45 : 0.45]}>
            <mesh position={[0, 0.13, 0]} material={M.chrome}><cylinderGeometry args={[0.004, 0.006, 0.26, 6]} /></mesh>
            <mesh position={[0, 0.265, 0]} material={M.chrome}><sphereGeometry args={[0.011, 8, 6]} /></mesh>
          </group>
        ))}
        <mesh material={M.dark}><sphereGeometry args={[0.03, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2]} /></mesh>
      </group>
    </>
  );
}

// ------------------------------------------------------------------ 6. quantum projection

/**
 * A brass projector on the deck, a violet core turning in its lens, throwing a beam up into a
 * floating hologram of the face: scanlines, a slow bob, and now and then a glitch that slips a
 * band of it sideways.
 */
function HoloFace({ rig }: { rig: Rig }) {
  const c = useCanvas(256, 192);
  const mats = useMemo(() => ({
    face: new THREE.MeshBasicMaterial({ map: c.tex, color: new THREE.Color(1.3, 0.9, 2.4), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    beam: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.25, 0.12, 0.5), transparent: true, opacity: 0.12, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
    core: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 0.6, 2) }),
  }), [c]);
  const plane = useRef<THREE.Mesh>(null!), rings = useRef<THREE.Group>(null!);
  useFrame(() => {
    const g = c.g, t = rig.t;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, 256, 192);
    faceSpace(g, 256, 192, rig, 0.85);
    g.shadowColor = 'rgba(190,140,255,0.9)'; g.shadowBlur = 9;
    g.strokeStyle = '#efe4ff'; g.fillStyle = '#efe4ff';
    drawLineFace(g, rig, 0.05);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    // Glitch: a band slips sideways for a moment.
    if (Math.sin(t * 1.7) * Math.sin(t * 4.3) > 0.85 || rig.shake > 0.5 && Math.random() < 0.3) {
      const y = Math.random() * 170, h = 6 + Math.random() * 18;
      g.drawImage(g.canvas, 0, y, 256, h, (Math.random() - 0.5) * 24, y, 256, h);
    }
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = 'rgba(0,0,0,0.55)';
    for (let y = (t * 30) % 4; y < 192; y += 4) g.fillRect(0, y, 256, 1.5);
    g.globalCompositeOperation = 'source-over';
    c.tex.needsUpdate = true;
    plane.current.position.y = 0.33 + Math.sin(t * 1.4) * 0.012;
    mats.face.opacity = 0.85 + Math.sin(t * 37) * Math.sin(t * 11) * 0.1;
    rings.current.children.forEach((r, n) => r.rotation.set(t * (1.1 + n * 0.5), t * (0.6 - n * 0.4), 0));
  });
  return (
    <>
      {/* The projector: a stepped brass drum, the lens on top with its core turning in rings */}
      <mesh position={[0, 0.025, 0]} material={M.iron}><cylinderGeometry args={[0.11, 0.12, 0.05, 20]} /></mesh>
      <mesh position={[0, 0.06, 0]} material={M.brass}><cylinderGeometry args={[0.085, 0.1, 0.03, 20]} /></mesh>
      <mesh position={[0, 0.078, 0]} rotation={[-Math.PI / 2, 0, 0]} material={M.brass}><torusGeometry args={[0.075, 0.01, 6, 24]} /></mesh>
      <group position={[0, 0.085, 0]}>
        <mesh material={mats.core}><sphereGeometry args={[0.022, 12, 8]} /></mesh>
        <group ref={rings}>
          {[0.05, 0.038].map((r) => <mesh key={r} material={M.brass}><torusGeometry args={[r, 0.004, 5, 20]} /></mesh>)}
        </group>
      </group>
      {[-1, 1].map((s) => <Finial key={s} height={0.06} position={[s * 0.1, 0.05, 0.06]} />)}
      {/* The beam, widening up into the picture */}
      <mesh position={[0, 0.16, -0.02]} material={mats.beam}><cylinderGeometry args={[0.16, 0.05, 0.16, 20, 1, true]} /></mesh>
      <mesh ref={plane} position={[0, 0.3, 0]} material={mats.face}><planeGeometry args={[0.56, 0.42]} /></mesh>
    </>
  );
}

// ------------------------------------------------------------------ the face on the base

/** The base's face, in the design `game.faceStyle` picks, standing on the deck at FACE.x. */
export function FaceScreen({ game, y, z }: { game: Game; y: number; z: number }) {
  // A touch bigger than the parts are drawn, so its expressions read at a normal zoom.
  const { rig, ref } = useRig(game);
  const style = game.faceStyle;
  // Switching designs (the face demo) swaps the model: re-render when it changes.
  const shown = useRef(style);
  useFrame(() => { if (game.faceStyle !== shown.current) { shown.current = game.faceStyle; game.entityVersion++; } });
  return (
    <group ref={ref} position={[FACE.x, y, z]} scale={FACE.scale}>
      <group key={style}>
        {style === 1 && <NixieFace rig={rig} />}
        {style === 2 && <ScopeFace rig={rig} />}
        {style === 3 && <MarqueeFace rig={rig} />}
        {style === 4 && <FlipDotFace rig={rig} />}
        {style === 5 && <ParlourFace rig={rig} />}
        {style === 6 && <HoloFace rig={rig} />}
      </group>
    </group>
  );
}
