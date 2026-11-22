// Sight windows: a glass port into a tank or boiler, showing the water inside at its level (see
// sightWaterMaterial). The frame (a riveted housing, a bezel with bolts, level marks and the glass)
// is static, so a vehicle's goes in its instanced kit; the water is drawn per tank, since each has
// its own level and slosh.
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { sightWaterMaterial } from './materials';

/** The glass and its glints: shared by every window. */
const GLASS = new THREE.MeshBasicMaterial({ color: '#cfe8ff', transparent: true, opacity: 0.08, depthWrite: false });
const GLINT = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending });
const MARK = new THREE.MeshBasicMaterial({ color: '#8a7444' });

/**
 * A window's frame, its face at z = 0 facing +z: a housing `depth` deep behind it (reaching back
 * into a curved shell, so the flat window sits on it cleanly), a bezel `f` wide with a bolt at each
 * corner, level marks up its left side and the glass. `w` × `h` is the opening.
 */
export function SightFrame({ w, h, f, depth, body, trim }: { w: number; h: number; f: number; depth: number; body: THREE.Material; trim: THREE.Material }) {
  const ow = w + 2 * f, oh = h + 2 * f, t = f * 0.5, b = f * 0.32;
  return (
    <>
      <mesh position={[0, 0, -depth / 2 - 0.001]} material={body}><boxGeometry args={[ow, oh, depth]} /></mesh>
      {[-1, 1].map((s) => <mesh key={`h${s}`} position={[0, s * (h + f) / 2, t / 2]} material={trim}><boxGeometry args={[ow, f, t]} /></mesh>)}
      {[-1, 1].map((s) => <mesh key={`v${s}`} position={[s * (w + f) / 2, 0, t / 2]} material={trim}><boxGeometry args={[f, h, t]} /></mesh>)}
      {[[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => (
        <mesh key={`${sx}${sy}`} position={[sx * (w + f) / 2, sy * (h + f) / 2, t + b * 0.3]} rotation={[Math.PI / 2, 0, 0]} material={body}><cylinderGeometry args={[b, b, b * 0.6, 6]} /></mesh>
      ))}
      {/* Level marks: a long one at half, short ones at the quarters */}
      {[0.25, 0.5, 0.75].map((k) => (
        <mesh key={k} position={[-w / 2 + (k === 0.5 ? w * 0.14 : w * 0.09), -h / 2 + k * h, 0.0015]} material={MARK}><planeGeometry args={[k === 0.5 ? w * 0.28 : w * 0.18, h * 0.012 + 0.0008]} /></mesh>
      ))}
      <mesh position={[0, 0, 0.003]} material={GLASS}><planeGeometry args={[w, h]} /></mesh>
      {[[0.22, 0.14], [0.36, 0.05]].map(([x, gw]) => <mesh key={x} position={[x * w, 0, 0.0035]} material={GLINT}><planeGeometry args={[gw * w, h * 0.92]} /></mesh>)}
    </>
  );
}

/** What a window's water is doing, each frame (see sightWaterMaterial). */
export interface Slosh {
  /** How full, 0 to 1. */
  level: number;
  /** The surface's tilt in the world (dy/dx), and its waves' height (world units). */
  slope: number;
  amp: number;
  /** How stirred up it is (0 to 1): foam and bubbles. */
  churn: number;
  /** Bubbles rising from a boiler's fire (0 to 1). */
  boil: number;
}

const at = new THREE.Vector3(), size = new THREE.Vector3();

/**
 * The water in a window `w` × `h` (in the frame's plane, at z = 0), as `read` says each frame. It
 * hides when there's none, so an empty tank costs nothing.
 */
export function SightWater({ w, h, read }: { w: number; h: number; read: (dt: number) => Slosh }) {
  const mesh = useRef<THREE.Mesh>(null!);
  const mat = useMemo(() => sightWaterMaterial(), []);
  useFrame((_, dt) => {
    const s = read(Math.min(dt, 0.1));
    // Its place and height in the world, for the shader's level surface.
    mesh.current.getWorldPosition(at);
    mesh.current.getWorldScale(size);
    Object.assign(mat, { sightX: at.x, sightY: at.y, sightH: h * Math.abs(size.y), sightLevel: s.level, sightSlope: s.slope, sightAmp: s.amp, sightChurn: s.churn, sightBoil: s.boil });
  });
  return <mesh ref={mesh} material={mat} userData={{ live: true }}><planeGeometry args={[w, h]} /></mesh>;
}

/**
 * A tank's slosh as it drives: the surface leans against the vehicle's acceleration and swings
 * back past level like a pendulum (a lightly damped spring), and its waves and churn grow with
 * speed and with how hard it's swinging. Water stays level in the world, so the hull's own tilt
 * needs nothing here: the shader works in world space.
 */
export function sloshing(velocity: () => { x: number; y: number }, level: () => number) {
  const s = { slope: 0, rate: 0, vx: 0, vy: 0, ax: 0, amp: 0, churn: 0, primed: false };
  const out: Slosh = { level: 0, slope: 0, amp: 0, churn: 0, boil: 0 };
  return (dt: number): Slosh => {
    const v = velocity();
    if (!s.primed) { s.vx = v.x; s.vy = v.y; s.primed = true; }
    if (dt > 0) {
      // Acceleration, smoothed (physics steps don't line up with frames), and bumps from the ground.
      const ax = (v.x - s.vx) / dt, ay = (v.y - s.vy) / dt;
      s.ax += (ax - s.ax) * Math.min(1, dt * 12);
      s.vx = v.x; s.vy = v.y;
      const target = Math.max(-0.45, Math.min(0.45, -s.ax / 9.81));
      const k = 38, c = 2.2;
      s.rate += (k * (target - s.slope) - c * s.rate) * dt;
      s.slope += s.rate * dt;
      const stir = Math.min(1, Math.abs(v.x) * 0.35 + Math.abs(s.rate) * 0.25 + Math.abs(ay) * 0.02);
      s.churn += (stir - s.churn) * Math.min(1, dt * (stir > s.churn ? 6 : 1.2));
      s.amp = 0.0006 + s.churn * 0.006;
    }
    out.level = level();
    out.slope = s.slope;
    out.amp = s.amp;
    out.churn = s.churn;
    return out;
  };
}
