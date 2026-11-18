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
 * which it talks to the player in kaomoji, text faces for each mood. Every style (FACE_STYLES,
 * cycled with C) reads the same rig: the mood of the line it's saying (see Game.voice), a mouth
 * that flaps while it says it, blinks, a glance toward the cursor, and shaking when alarmed or
 * bouncing when elated. Origin on the deck under the screen's centre.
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

// ------------------------------------------------------------------ drawing text faces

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

/** Monospace first; the Japanese faces' full-width glyphs fall back to a font that has them. */
const FONT = '"Courier New", "MS Gothic", "Yu Gothic", "Segoe UI Symbol", monospace';

/** Where the face sits this frame: the screen's centre, nudged by glancing, shaking and bouncing. */
function centre(rig: Rig, size: number) {
  return {
    x: size / 2 + rig.lookX * size * 0.04 + rig.shake * (Math.random() - 0.5) * size * 0.03,
    y: size / 2 - rig.lookY * size * 0.03 - rig.bounce * Math.abs(Math.sin(rig.t * 7)) * size * 0.03,
  };
}

/** `text` in bold at `px` (shrunk to fit `maxW`), centred on (x, y). */
function say(g: Ctx, text: string, x: number, y: number, px: number, maxW: number) {
  g.font = `bold ${px}px ${FONT}`;
  const w = g.measureText(text).width;
  if (w > maxW) g.font = `bold ${Math.floor((px * maxW) / w)}px ${FONT}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(text, x, y);
}

/** A face as its parts: bracket, eye, mouth, eye, bracket, and the mouth while it talks. */
type Parts = [string, string, string, string, string, string];

/** Assemble a face from its parts, blinking and talking. `shut` is a blinking eye. */
function face(p: Parts, rig: Rig, shut: string) {
  const [l, eyeL, mouth, eyeR, r, open] = p, blink = rig.blink === 0;
  return `${l}${blink ? shut : eyeL}${rig.talk ? open : mouth}${blink ? shut : eyeR}${r}`;
}

/** 1. Plain ASCII, as a terminal would show it, with a cursor blinking under it. */
const ASCII: Record<Mood, Parts> = {
  neutral: ['(', '•', '_', '•', ')', 'o'], happy: ['(', '^', '_', '^', ')', 'o'], elated: ['\\(', '^', 'o', '^', ')/', 'O'],
  puzzled: ['(', 'o', '.', 'O', ')?', 'o'], worried: ['(', ';', '_', ';', ')', 'o'], alarmed: ['(', 'O', 'o', 'O', ')!', 'O'], sleepy: ['(', '-', '_', '-', ')z', 'o'],
};
function drawAscii(g: Ctx, rig: Rig, size: number) {
  const c = centre(rig, size);
  say(g, face(ASCII[rig.mood], rig, '-'), c.x, c.y, size * 0.2, size * 0.8);
  if (Math.floor(rig.t * 2) % 2) g.fillRect(size * 0.44, size * 0.66, size * 0.12, size * 0.025);
}

/** 2. Japanese: full-width kaomoji, with arms and sweat drops where the mood has them. */
const JAPANESE: Record<Mood, Parts> = {
  neutral: ['(', '・', 'ω', '・', ')', 'o'], happy: ['(', '＾', '▽', '＾', ')', '○'], elated: ['ヽ(', '≧', '▽', '≦', ')ノ', '○'],
  puzzled: ['(', '・', '∧', '・', ')?', 'o'], worried: ['(；', '・', '_', '・', ')', 'o'], alarmed: ['(', '°', 'ロ', '°', ')！', '□'], sleepy: ['(', '－', '_', '－', ')ｚ', 'o'],
};
function drawJapanese(g: Ctx, rig: Rig, size: number) {
  const c = centre(rig, size);
  say(g, face(JAPANESE[rig.mood], rig, '－'), c.x, c.y, size * 0.18, size * 0.82);
}

/** 3. Sideways: a Western emoticon turned upright, eyes on top, its mouth flapping to an O. */
const SIDEWAYS: Record<Mood, [string, string, string]> = {
  neutral: [':', '-', '|'], happy: [':', '-', ')'], elated: [':', '-', 'D'], puzzled: [':', '-', '/'],
  worried: [':', '-', '('], alarmed: ['8', '-', 'O'], sleepy: ['|', '-', ')'],
};
function drawSideways(g: Ctx, rig: Rig, size: number) {
  const [eyes, nose, mouth] = SIDEWAYS[rig.mood], c = centre(rig, size);
  const text = `${rig.blink === 0 ? '|' : eyes}${nose}${rig.talk ? 'O' : mouth}`;
  g.save();
  g.translate(c.x, c.y);
  // A quarter turn clockwise reads top to bottom: eyes, nose, mouth. Puzzled tilts its head.
  g.rotate(Math.PI / 2 + (rig.mood === 'puzzled' ? 0.25 : 0) + Math.sin(rig.t * 1.5) * 0.04);
  say(g, text, 0, 0, size * 0.42, size * 0.85);
  g.restore();
}

/**
 * 4. Big face: the kaomoji's parts spread across the whole screen, the brackets as its cheeks, the
 * eyes glancing about on their own.
 */
const BIG: Record<Mood, [string, string, string, string]> = {
  neutral: ['•', '_', '•', 'o'], happy: ['^', 'ω', '^', 'o'], elated: ['≧', '▽', '≦', 'O'], puzzled: ['o', '~', 'O', 'o'],
  worried: ['T', '_', 'T', 'o'], alarmed: ['◎', '□', '◎', '□'], sleepy: ['－', '.', '－', 'o'],
};
function drawBig(g: Ctx, rig: Rig, size: number) {
  const [eyeL, mouth, eyeR, open] = BIG[rig.mood], c = centre(rig, size), shut = rig.blink === 0;
  const ex = rig.lookX * size * 0.05, ey = -rig.lookY * size * 0.04;
  say(g, '(', c.x - size * 0.36, c.y, size * 0.62, size);
  say(g, ')', c.x + size * 0.36, c.y, size * 0.62, size);
  say(g, shut ? '－' : eyeL, c.x - size * 0.16 + ex, c.y - size * 0.1 + ey, size * 0.2, size);
  say(g, shut ? '－' : eyeR, c.x + size * 0.16 + ex, c.y - size * 0.1 + ey, size * 0.2, size);
  say(g, rig.talk ? open : mouth, c.x, c.y + size * 0.13, size * 0.18, size);
  if (rig.mood === 'worried') say(g, ';', c.x + size * 0.27, c.y - size * 0.18 + ((rig.t * 30) % 20), size * 0.1, size);
  if (rig.mood === 'sleepy') say(g, 'z', c.x + size * 0.25 + Math.sin(rig.t * 2) * 6, c.y - size * 0.25 - ((rig.t * 12) % 20), size * 0.1, size);
}

/** 5. Antics: each mood a little looping act, a frame every `beat` seconds; its mouth flaps as it talks. */
const ANTICS: Record<Mood, { beat: number; frames: string[] }> = {
  neutral: { beat: 1.1, frames: ['( •_•)', '( •_•)', '( •_•)>⌐■-■', '(⌐■_■)', '(⌐■_■)'] },
  happy: { beat: 0.5, frames: ['(^_^)/', '(^_^)ノ'] },
  elated: { beat: 0.25, frames: ['\\(^o^)/', '_(^o^)_', '\\(^o^)/', '~(^o^)~'] },
  puzzled: { beat: 0.7, frames: ['(・・ )?', '( ・・)?', '(・・ )??'] },
  worried: { beat: 0.6, frames: ['(・_・;)', '(・_・;;)', '(・_・;;;)'] },
  alarmed: { beat: 0.12, frames: ['ヽ(°〇°)ﾉ', 'ヽ(°□°)ﾉ'] },
  sleepy: { beat: 0.8, frames: ['(-_-) z', '(-_-) zZ', '(-_-) zZz', '(-.-) zZ'] },
};
function drawAntics(g: Ctx, rig: Rig, size: number) {
  const act = ANTICS[rig.mood], c = centre(rig, size);
  let text = act.frames[Math.floor(rig.t / act.beat) % act.frames.length];
  if (rig.talk) text = text.replace(/[_.]/, 'o');
  say(g, text, c.x, c.y, size * 0.17, size * 0.84);
}

/**
 * 6. Teletype: a prompt where the face is typed out a key at a time; a new mood rubs the old one
 * out first. A block cursor sits after it, and it flaps its mouth once it's all typed.
 */
interface Typed { shown: string; acc: number }
function drawTeletype(g: Ctx, rig: Rig, size: number, typed: Typed) {
  const want = face(ASCII[rig.mood], { ...rig, blink: 1, talk: 0 }, '-');
  typed.acc += rig.dt;
  // Rubbing out is quicker than typing.
  const keep = want.startsWith(typed.shown), every = keep ? 0.07 : 0.03;
  for (; typed.acc >= every; typed.acc -= every) {
    if (!want.startsWith(typed.shown)) typed.shown = typed.shown.slice(0, -1);
    else if (typed.shown.length < want.length) typed.shown = want.slice(0, typed.shown.length + 1);
  }
  const done = typed.shown === want;
  const text = `> ${done ? face(ASCII[rig.mood], rig, '-') : typed.shown}`;
  g.font = `bold ${Math.round(size * 0.13)}px ${FONT}`;
  g.textAlign = 'left'; g.textBaseline = 'middle';
  const x = size * 0.16, y = size / 2, w = g.measureText(text).width;
  g.fillText(text, x, y);
  if (!done || Math.floor(rig.t * 2.5) % 2) g.fillRect(x + w + 3, y - size * 0.06, size * 0.06, size * 0.12);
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
 * with a graticule and trails as the glow fades, showing the face in the style `game.faceStyle`
 * picks. Two knobs under it; the left one turns to the style shown.
 */
export function FaceScreen({ game, y, z }: { game: Game; y: number; z: number }) {
  const { rig, ref } = useRig(game);
  const size = 256, c = useCanvas(size, size);
  const typed = useRef<Typed>({ shown: '', acc: 0 }).current;
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ map: c.tex, color: new THREE.Color(0.7, 1.6, 0.8) }), [c]);
  const knob = useRef<THREE.Group>(null!);
  const last = useRef(game.faceStyle);
  useFrame((_, dt) => {
    const g = c.g, style = game.faceStyle;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    // Phosphor persistence: fade the last frame rather than clear it, and wipe it at once (and
    // start the teletype afresh) when the style changes.
    if (style !== last.current) { last.current = style; typed.shown = ''; g.fillStyle = '#020a04'; g.fillRect(0, 0, size, size); }
    g.fillStyle = 'rgba(2,10,4,0.35)';
    g.fillRect(0, 0, size, size);
    g.strokeStyle = 'rgba(60,140,80,0.35)'; g.lineWidth = 1;
    for (let k = 1; k < 8; k++) { g.beginPath(); g.moveTo(k * 32, 0); g.lineTo(k * 32, size); g.moveTo(0, k * 32); g.lineTo(size, k * 32); g.stroke(); }
    g.shadowColor = 'rgba(120,255,140,0.9)'; g.shadowBlur = 10;
    g.fillStyle = '#d8ffd8';
    if (style === 2) drawJapanese(g, rig, size);
    else if (style === 3) drawSideways(g, rig, size);
    else if (style === 4) drawBig(g, rig, size);
    else if (style === 5) drawAntics(g, rig, size);
    else if (style === 6) drawTeletype(g, rig, size, typed);
    else drawAscii(g, rig, size);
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
