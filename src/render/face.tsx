import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { FACE } from '../game/base';
import type { Mood } from '../game/defs';
import type { Game } from '../game/Game';
import { ELECTRO } from './electro';
import { rustMaterial } from './materials';
import { view } from './Scene';

/**
 * The base's face: a green phosphor oscilloscope on its landing deck, left of the pad, through
 * which it talks to the player. Every face style (FACE_STYLES, cycled with C) draws the same rig:
 * eyes that blink, follow the cursor and squeeze shut when it's pleased; brows; a mouth that moves
 * while it says a line (see Game.voice); all eased toward the mood of what it's saying. Origin on
 * the deck under the screen's centre.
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
  /** The mood it's easing toward, for the styles that draw each mood its own way. */
  mood: Mood;
}

type Target = Omit<Rig, 'lookX' | 'lookY' | 'talk' | 'blink' | 't' | 'mood'>;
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
  const rig = useRef<Rig>({ ...BASE, lookX: 0, lookY: 0, talk: 0, blink: 1, t: 0, mood: 'neutral' }).current;
  const blink = useRef({ next: 2, at: -1 }).current;
  const world = useMemo(() => new THREE.Vector3(), []);
  const ref = useRef<THREE.Group>(null!);
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    rig.t = t;
    const { mood, talking } = moodOf(game);
    rig.mood = mood;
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

// ------------------------------------------------------------------ the face styles

const PHOSPHOR = '#d8ffd8';

/** A canvas the size of the screen's, for styles that draw the face off-screen first. */
function scratch(size: number) {
  const c = new OffscreenCanvas(size, size);
  return { c, g: c.getContext('2d', { willReadFrequently: true })! };
}

/** Classic: two eyes with brows, and a mouth that's a trace ringing with the voice. */
function drawClassic(g: Ctx, rig: Rig, size: number) {
  faceSpace(g, size, size, rig, 0.9);
  drawEye(g, rig, -1, -0.38, 0.22, 0.17, { lw: 0.045 });
  drawEye(g, rig, 1, 0.38, 0.22, 0.17, { lw: 0.045 });
  drawMouth(g, rig, -0.36, 0.5, { lw: 0.045, wave: true });
  drawZs(g, rig, 0.5, 0.5, 0.1, 0.035);
}

/**
 * Cyclops: one big eye, its iris in two rings round the pupil, an upper lid that droops when it's
 * sleepy and slants when it's worried or cross, a brow over it, and a small trace of a mouth.
 */
function drawCyclops(g: Ctx, rig: Rig, size: number) {
  faceSpace(g, size, size, rig, 0.9);
  const open = eyeOpen(rig), r = 0.42, cy = 0.12;
  g.lineWidth = 0.04; g.lineCap = 'round';
  g.beginPath(); g.ellipse(0, cy, r, r * 0.8, 0, 0, Math.PI * 2); g.stroke();
  g.save();
  // The lid: everything above a line, which tilts with the brow, is shut.
  const lid = cy + r * 0.8 * (2 * Math.min(1, open) - 1), tilt = -rig.browTilt * 0.12 + rig.browAsym * 0.1;
  g.beginPath(); g.moveTo(-r, lid - tilt); g.lineTo(r, lid + tilt); g.lineTo(r, -1); g.lineTo(-r, -1); g.closePath(); g.clip();
  if (rig.arc > 0.55 && open > 0.3) {
    g.beginPath(); g.arc(0, cy - 0.12, r * 0.7, Math.PI * 0.2, Math.PI * 0.8); g.stroke();
  } else {
    const px = rig.lookX * r * 0.4, py = cy + rig.lookY * r * 0.3, ir = r * 0.42 * (0.8 + rig.pupil * 0.2);
    g.beginPath(); g.arc(px, py, ir, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(px, py, ir * 0.7, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.arc(px, py, ir * 0.35 * rig.pupil, 0, Math.PI * 2); g.fill();
    // Iris spokes, turning slowly.
    for (let k = 0; k < 8; k++) {
      const a = rig.t * 0.4 + (k * Math.PI) / 4;
      g.beginPath(); g.moveTo(px + Math.cos(a) * ir * 0.72, py + Math.sin(a) * ir * 0.72); g.lineTo(px + Math.cos(a) * ir * 0.96, py + Math.sin(a) * ir * 0.96); g.stroke();
    }
  }
  g.restore();
  g.beginPath(); g.moveTo(-r, lid - tilt); g.lineTo(r, lid + tilt); g.stroke();
  const by = cy + r * 0.8 + 0.12 + rig.browUp * 0.06;
  g.beginPath(); g.moveTo(-r * 0.8, by + rig.browTilt * 0.08 - rig.browAsym * 0.05); g.quadraticCurveTo(0, by + 0.08, r * 0.8, by + rig.browTilt * 0.08 + rig.browAsym * 0.1); g.stroke();
  drawMouth(g, rig, -0.62, 0.3, { lw: 0.04, wave: true });
  drawZs(g, rig, 0.55, 0.55, 0.1, 0.035);
}

/**
 * Lissajous: each eye is a Lissajous figure traced by the beam, its frequency ratio set by the
 * mood (a calm circle, a skittish knot when alarmed), squashed as it blinks; the mouth a trace.
 */
const RATIOS: Record<Mood, [number, number]> = { neutral: [1, 1], happy: [1, 2], elated: [3, 2], puzzled: [1, 3], worried: [2, 3], alarmed: [5, 4], sleepy: [1, 1] };
function drawLissajous(g: Ctx, rig: Rig, size: number) {
  faceSpace(g, size, size, rig, 0.9);
  const [a, b] = RATIOS[rig.mood], open = eyeOpen(rig), spin = rig.t * (rig.mood === 'alarmed' ? 3 : 1.1);
  g.lineWidth = 0.035;
  [-1, 1].forEach((side) => {
    const cx = side * 0.38 + rig.lookX * 0.06, cy = 0.22 + rig.lookY * 0.05, rx = 0.17, ry = 0.17 * Math.min(1.2, open);
    g.beginPath();
    for (let k = 0; k <= 120; k++) {
      const u = (k / 120) * Math.PI * 2, x = cx + Math.sin(a * u + spin * side) * rx, y = cy + Math.sin(b * u) * ry;
      if (k) g.lineTo(x, y); else g.moveTo(x, y);
    }
    g.stroke();
  });
  drawMouth(g, rig, -0.36, 0.5, { lw: 0.04, wave: true });
  drawZs(g, rig, 0.5, 0.5, 0.1, 0.035);
}

/** Kaomoji: a text face for each mood (bracket, eye, mouth, eye, bracket), its mouth flapping as it talks. */
const KAOMOJI: Record<Mood, [string, string, string, string, string]> = {
  neutral: ['(', '•', '_', '•', ')'], happy: ['(', '^', '_', '^', ')'], elated: ['\\(', '^', 'o', '^', ')/'], puzzled: ['(', 'o', '.', 'O', ')?'],
  worried: ['(', ';', '_', ';', ')'], alarmed: ['(', 'O', 'o', 'O', ')!'], sleepy: ['(', '-', '_', '-', ')z'],
};
function drawKaomoji(g: Ctx, rig: Rig, size: number) {
  const [l, eyeL, mouth, eyeR, r] = KAOMOJI[rig.mood];
  const shut = rig.blink < 0.5 && rig.mood !== 'sleepy';
  const said = rig.talk > 0.35 ? (mouth === 'o' ? 'O' : 'o') : mouth;
  const text = `${l}${shut ? '-' : eyeL}${said}${shut ? '-' : eyeR}${r}`;
  const jx = rig.shake * (Math.random() - 0.5) * 8, jy = rig.bounce * Math.abs(Math.sin(rig.t * 7)) * -8;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.font = `bold ${Math.round(size * 0.2)}px "Courier New", monospace`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, size / 2 + jx + rig.lookX * size * 0.04, size / 2 + jy - rig.lookY * size * 0.03);
  // A blinking cursor under it, like a terminal waiting.
  if (Math.floor(rig.t * 2) % 2) g.fillRect(size * 0.44, size * 0.66, size * 0.12, size * 0.025);
}

/** Radar: a beam sweeping round the screen paints the face as it passes, which then fades. */
function drawRadar(g: Ctx, rig: Rig, size: number, off: ReturnType<typeof scratch>) {
  off.g.setTransform(1, 0, 0, 1, 0, 0);
  off.g.clearRect(0, 0, size, size);
  off.g.strokeStyle = PHOSPHOR; off.g.fillStyle = PHOSPHOR;
  drawClassic(off.g, rig, size);
  const a = rig.t * (2.4 + rig.talk * 2 + rig.shake * 3), c = size / 2;
  // Paint the wedge the beam just swept, then the beam itself.
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.save();
  g.beginPath(); g.moveTo(c, c); g.arc(c, c, c, a - 0.7, a); g.closePath(); g.clip();
  g.drawImage(off.c, 0, 0);
  g.restore();
  g.lineWidth = 2;
  g.beginPath(); g.moveTo(c, c); g.lineTo(c + Math.cos(a) * c, c + Math.sin(a) * c); g.stroke();
  for (const r of [0.33, 0.66]) { g.globalAlpha = 0.25; g.beginPath(); g.arc(c, c, c * r, 0, Math.PI * 2); g.stroke(); g.globalAlpha = 1; }
}

/**
 * Ridgeline: the beam scans line after line across the screen, each lifted into a ridge where it
 * crosses the face, like a stack of pulses; the lines shimmer as it talks.
 */
function drawRidges(g: Ctx, rig: Rig, size: number, off: ReturnType<typeof scratch>) {
  const n = 48;
  off.g.setTransform(1, 0, 0, 1, 0, 0);
  off.g.clearRect(0, 0, n, n);
  off.g.strokeStyle = '#fff'; off.g.fillStyle = '#fff';
  faceSpace(off.g, n, n, rig, 0.85);
  drawEye(off.g, rig, -1, -0.38, 0.22, 0.2, { lw: 0.12, pupil: false });
  drawEye(off.g, rig, 1, 0.38, 0.22, 0.2, { lw: 0.12, pupil: false });
  drawMouth(off.g, rig, -0.38, 0.5, { lw: 0.12 });
  const px = off.g.getImageData(0, 0, n, n).data;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.lineWidth = 1.6;
  const rows = 22, step = size / (rows + 2);
  for (let row = 0; row < rows; row++) {
    const y0 = step * (row + 2), j = Math.min(n - 1, Math.floor(((row + 0.5) / rows) * n));
    const pts: [number, number][] = [];
    for (let k = 0; k <= 64; k++) {
      const x = (k / 64) * size, i = Math.min(n - 1, Math.floor((k / 64) * n));
      const lift = (px[(j * n + i) * 4 + 3] / 255) * step * 2.2;
      pts.push([x, y0 - lift - Math.sin(k * 0.9 + rig.t * 25 + row) * rig.talk * step * 0.4 - Math.sin(k * 0.3 + row) * 0.6]);
    }
    const trace = () => { g.beginPath(); pts.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y))); };
    // Each line hides the ones behind it, as a ridge would: blank the screen under it, then draw it.
    g.save(); g.shadowBlur = 0; g.fillStyle = '#020a04'; trace(); g.lineTo(size, size); g.lineTo(0, size); g.closePath(); g.fill(); g.restore();
    trace(); g.stroke();
  }
}

// ------------------------------------------------------------------ the scope

const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const M = {
  iron: rustMaterial('#2c2724', 0.4),
  dark: std('#0b0c0e', 0.3, 0.7),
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

/**
 * The base's face: a round green phosphor scope in a riveted iron box behind a brass porthole,
 * with a graticule and trails as the trace fades, drawing the face in the style `game.faceStyle`
 * picks. Two knobs under it; the left one turns to the style shown.
 */
export function FaceScreen({ game, y, z }: { game: Game; y: number; z: number }) {
  const { rig, ref } = useRig(game);
  const size = 256, c = useCanvas(size, size);
  const off = useMemo(() => scratch(size), []);
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: c.tex, color: new THREE.Color(0.7, 1.6, 0.8) }), [c]);
  const knob = useRef<THREE.Group>(null!);
  const last = useRef(game.faceStyle);
  useFrame((_, dt) => {
    const g = c.g, style = game.faceStyle;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    // Phosphor persistence: fade the last frame rather than clear it (the radar's paint lasts
    // longer), and wipe it at once when the style changes.
    if (style !== last.current) { last.current = style; g.fillStyle = '#020a04'; g.fillRect(0, 0, size, size); }
    g.fillStyle = `rgba(2,10,4,${style === 5 ? 0.06 : style === 6 ? 0.6 : 0.35})`;
    g.fillRect(0, 0, size, size);
    g.strokeStyle = 'rgba(60,140,80,0.35)'; g.lineWidth = 1;
    for (let k = 1; k < 8; k++) { g.beginPath(); g.moveTo(k * 32, 0); g.lineTo(k * 32, size); g.moveTo(0, k * 32); g.lineTo(size, k * 32); g.stroke(); }
    g.shadowColor = 'rgba(120,255,140,0.9)'; g.shadowBlur = 10;
    g.strokeStyle = PHOSPHOR; g.fillStyle = PHOSPHOR;
    if (style === 2) drawCyclops(g, rig, size);
    else if (style === 3) drawLissajous(g, rig, size);
    else if (style === 4) drawKaomoji(g, rig, size);
    else if (style === 5) drawRadar(g, rig, size, off);
    else if (style === 6) drawRidges(g, rig, size, off);
    else drawClassic(g, rig, size);
    c.tex.needsUpdate = true;
    const turn = 1.2 - (style - 1) * 0.5;
    knob.current.rotation.z += (turn - knob.current.rotation.z) * Math.min(1, dt * 10);
  });
  const box = useMemo(() => new RoundedBoxGeometry(0.46, 0.46, 0.15, 3, 0.03), []);
  return (
    <group ref={ref} position={[FACE.x, y, z]} scale={FACE.scale}>
      <mesh geometry={box} position={[0, 0.24, 0]} material={M.iron} />
      <group position={[0, 0.27, 0.076]}>
        <mesh material={M.dark}><circleGeometry args={[0.165, 32]} /></mesh>
        <mesh position={[0, 0, 0.002]} material={mat}><circleGeometry args={[0.155, 40]} /></mesh>
        <mesh position={[0, 0, 0.012]} material={M.glass}><sphereGeometry args={[0.16, 24, 8, 0, Math.PI * 2, 0, 0.5]} /></mesh>
        <mesh material={M.brass}><torusGeometry args={[0.172, 0.018, 8, 40]} /></mesh>
        {Array.from({ length: 10 }, (_, n) => <mesh key={n} position={[Math.cos(n * 0.628) * 0.172, Math.sin(n * 0.628) * 0.172, 0.016]} material={M.brass}><sphereGeometry args={[0.007, 6, 4]} /></mesh>)}
      </group>
      <group ref={knob} position={[-0.12, 0.06, 0.08]}><Knob position={[0, 0, 0]} /></group>
      <Knob position={[0.12, 0.06, 0.08]} turn={-1.1} />
      <mesh position={[0, 0.06, 0.077]} material={M.brass}><boxGeometry args={[0.1, 0.022, 0.004]} /></mesh>
      <Corners w={0.46} h={0.46} z={0.077} y={0.24} />
    </group>
  );
}
