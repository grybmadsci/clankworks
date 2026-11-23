import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { FACE } from '../game/base';
import type { Mood } from '../game/defs';
import type { Game } from '../game/Game';
import { ELECTRO } from './electro';
import { rustMaterial } from './materials';
import { view } from './Scene';

/**
 * The base's face: a widescreen green phosphor scope on its landing deck, left of the pad, through
 * which it talks to the player in kaomoji, each mood a little looping act (see ANTICS). It reads
 * the mood of the line it's saying (see Game.voice), flaps its mouth while it says it, glances
 * toward the cursor, and shakes when alarmed or bounces when elated. Origin on the deck under the
 * housing's centre.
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
  worried: { shake: 0.15, bounce: 0 }, concerned: { shake: 0, bounce: 0 }, alarmed: { shake: 1, bounce: 0 }, sleepy: { shake: 0, bounce: 0 },
};

/**
 * What the base feels and whether it's mid-sentence: its line's mood, else concerned while the
 * boiler is dry (too uneasy to nod off), else neutral, else sleepy.
 */
function moodOf(game: Game): { mood: Mood; talking: boolean } {
  if (game.intro.phase === 'drill') return { mood: 'worried', talking: false };
  const v = game.voice;
  if (v) return { mood: v.mood, talking: game.time < v.talkUntil };
  if (game.boilerAlarm === 'dry') return { mood: 'concerned', talking: false };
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
  // Brows knit, glancing about and back: uneasy rather than flustered.
  concerned: { beat: 1.2, frames: ['(´・_・`)', '(´・_・`)', '( ´・_・)', '(´・_・`)', '(・_・` )'] },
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

// ------------------------------------------------------------------ the screen

/** The screen's canvas, the text's height and widest run (shares of it), and how fast the glow fades. */
const SCREEN = { w: 512, h: 192, text: 0.6, fit: 0.9, fade: 0.35 };

/**
 * The screen's canvas, redrawn every frame: the glow of the last frame fading (phosphor
 * persistence), a graticule, and the face. Returns the material that shows it.
 */
function useScreen(rig: Rig) {
  const s = useMemo(() => {
    // An OffscreenCanvas: the renderer runs in a worker, which has no document.
    const canvas = new OffscreenCanvas(SCREEN.w, SCREEN.h), g = canvas.getContext('2d')!;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    g.fillStyle = '#020a04'; g.fillRect(0, 0, SCREEN.w, SCREEN.h);
    return { g, tex, material: new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(0.7, 1.6, 0.8) }) };
  }, []);
  useFrame(() => {
    const { g } = s, { w, h } = SCREEN;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.shadowBlur = 0;
    g.fillStyle = `rgba(2,10,4,${SCREEN.fade})`;
    g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(60,140,80,0.35)'; g.lineWidth = 1;
    for (let x = 32; x < w; x += 32) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = 32; y < h; y += 32) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    g.shadowColor = 'rgba(120,255,140,0.9)'; g.shadowBlur = 10;
    g.fillStyle = '#d8ffd8';
    drawAntic(g, rig, w, h, h * SCREEN.text, w * SCREEN.fit);
    s.tex.needsUpdate = true;
  });
  return s.material;
}

// ------------------------------------------------------------------ the housing

const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const M = {
  iron: rustMaterial('#2c2724', 0.4),
  dark: std('#0b0c0e', 0.3, 0.7),
  red: std('#8a2418', 0.3, 0.5),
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

/** A push button in a brass collar, facing the viewer. */
function Button({ position, material }: { position: [number, number, number]; material: THREE.Material }) {
  return (
    <group position={position} rotation={[Math.PI / 2, 0, 0]}>
      <mesh material={M.brass}><cylinderGeometry args={[0.016, 0.016, 0.006, 12]} /></mesh>
      <mesh position={[0, 0.006, 0]} material={material}><cylinderGeometry args={[0.011, 0.011, 0.01, 12]} /></mesh>
    </group>
  );
}

/** A rounded rectangle `w` × `h`, corner radius `r`, centred on the origin (with an optional hole). */
function roundedShape(w: number, h: number, r: number) {
  const s = new THREE.Shape(), x = w / 2, y = h / 2;
  s.moveTo(-x + r, -y); s.lineTo(x - r, -y); s.quadraticCurveTo(x, -y, x, -y + r); s.lineTo(x, y - r); s.quadraticCurveTo(x, y, x - r, y);
  s.lineTo(-x + r, y); s.quadraticCurveTo(-x, y, -x, y - r); s.lineTo(-x, -y + r); s.quadraticCurveTo(-x, -y, -x + r, -y);
  return s;
}

/** A flat rounded rectangle facing +z, its UVs spanning it (for the screen's picture). */
function roundedPlane(w: number, h: number, r: number) {
  const g = new THREE.ShapeGeometry(roundedShape(w, h, r), 6), pos = g.getAttribute('position'), uv = new Float32Array(pos.count * 2);
  for (let k = 0; k < pos.count; k++) { uv[k * 2] = pos.getX(k) / w + 0.5; uv[k * 2 + 1] = pos.getY(k) / h + 0.5; }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

/** A flat rounded-rectangle frame `w` × `h`, `band` wide, facing +z. */
function roundedFrame(w: number, h: number, r: number, band: number) {
  const s = roundedShape(w, h, r);
  s.holes.push(roundedShape(w - band * 2, h - band * 2, Math.max(0.005, r - band)));
  return new THREE.ShapeGeometry(s, 6);
}

/** The housing: its size and corner radius, and where the screen sits in it (left of centre: controls on the right). */
const BOX = { w: FACE.w, h: 0.36, d: 0.14, y: 0.2, r: 0.045 };
const SCR = { x: -0.1, w: 0.6, h: 0.225, r: 0.03, frame: 0.02 };
/** The controls' column: centred between the screen's frame and the box's trim, its rows evenly spaced. */
const COL = { x: (SCR.x + SCR.w / 2 + SCR.frame + BOX.w / 2 - 0.016) / 2, rows: 5, span: 0.26 };
const row = (n: number) => BOX.y + COL.span / 2 - (n * COL.span) / (COL.rows - 1);

/**
 * The base's face: a riveted iron box, flat-fronted with rounded corners, the wide scope in a
 * rounded brass frame left of centre under flat glass, and its controls in a column down the right:
 * a lamp that brightens as it talks, two knobs, a red and a brass push button, and a nameplate.
 * Stands on the deck at FACE.x.
 */
export function FaceScreen({ game, y, z }: { game: Game; y: number; z: number }) {
  const { rig, ref } = useRig(game);
  const screen = useScreen(rig);
  const lamp = useMemo(() => new THREE.MeshBasicMaterial({ color: '#000' }), []);
  useFrame(() => { const k = 0.5 + rig.talk * 0.9; lamp.color.setRGB(0.4 * k, 2.4 * k, 0.6 * k); });
  const geo = useMemo(() => {
    const box = new THREE.ExtrudeGeometry(roundedShape(BOX.w, BOX.h, BOX.r), { depth: BOX.d, bevelEnabled: false, curveSegments: 6 });
    box.translate(0, 0, -BOX.d / 2);
    return {
      box, trim: roundedFrame(BOX.w, BOX.h, BOX.r, 0.016),
      frame: roundedFrame(SCR.w + SCR.frame * 2, SCR.h + SCR.frame * 2, SCR.r + SCR.frame, SCR.frame + 0.002), screen: roundedPlane(SCR.w, SCR.h, SCR.r),
    };
  }, []);
  const front = BOX.d / 2;
  return (
    <group ref={ref} position={[FACE.x, y, z]} scale={FACE.scale}>
      <mesh geometry={geo.box} position={[0, BOX.y, 0]} material={M.iron} />
      {/* Brass trim round the front edge, riveted along the top and bottom */}
      <mesh geometry={geo.trim} position={[0, BOX.y, front + 0.001]} material={M.brass} />
      {Array.from({ length: 12 }, (_, n) => [-1, 1].map((s) => (
        <mesh key={`r${n}${s}`} position={[-BOX.w / 2 + 0.06 + n * ((BOX.w - 0.12) / 11), BOX.y + s * (BOX.h / 2 - 0.008), front + 0.004]} material={M.brass}><sphereGeometry args={[0.005, 6, 4]} /></mesh>
      )))}
      {/* The screen, flush in its brass frame, under flat glass */}
      <group position={[SCR.x, BOX.y, front]}>
        <mesh position={[0, 0, 0.002]} geometry={geo.frame} material={M.brass} />
        <mesh position={[0, 0, 0.002]} geometry={geo.screen} material={screen} />
        <mesh position={[0, 0, 0.004]} geometry={geo.screen} material={M.glass} />
      </group>
      {/* The controls, down the right */}
      <mesh position={[COL.x, row(0), front + 0.004]} material={lamp}><sphereGeometry args={[0.011, 10, 8]} /></mesh>
      <Knob position={[COL.x, row(1), front + 0.01]} r={0.019} turn={0.6} />
      <Knob position={[COL.x, row(2), front + 0.01]} r={0.019} turn={-1.1} />
      <Button position={[COL.x - 0.022, row(3), front + 0.004]} material={M.red} />
      <Button position={[COL.x + 0.022, row(3), front + 0.004]} material={M.brass} />
      <mesh position={[COL.x, row(4), front + 0.003]} material={M.brass}><boxGeometry args={[0.07, 0.02, 0.004]} /></mesh>
      {/* Feet onto the deck */}
      {[-1, 1].map((s) => <mesh key={`f${s}`} position={[s * (BOX.w / 2 - 0.08), 0.01, 0]} material={M.brass}><boxGeometry args={[0.08, 0.02, BOX.d - 0.02]} /></mesh>)}
    </group>
  );
}
