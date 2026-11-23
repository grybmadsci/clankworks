import { useFrame } from '@react-three/fiber';
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';

/**
 * A point light a model asks for, cast by one of a fixed pool of real lights (see LightPool).
 * three.js writes each point light's code into every lit material's shader, so the scene's light
 * count sets how big (and slow to compile) every shader is, and changing it recompiles them all.
 * Owners animate `intensity` (and may change the rest) as they would a THREE.PointLight's.
 */
export class PooledLight extends THREE.Object3D {
  intensity = 1;
  color = new THREE.Color();
  distance = 0;
  decay = 2;
}

const wanted = new Set<PooledLight>();

export function PoolLight({ ref, color, distance = 0, decay = 2, intensity = 1, position }: {
  ref?: Ref<PooledLight>; color: THREE.ColorRepresentation; distance?: number; decay?: number; intensity?: number; position?: [number, number, number];
}) {
  const light = useMemo(() => { const l = new PooledLight(); l.intensity = intensity; return l; }, []);
  light.color.set(color);
  light.distance = distance;
  light.decay = decay;
  useImperativeHandle(ref, () => light, [light]);
  useEffect(() => { wanted.add(light); return () => { wanted.delete(light); }; }, [light]);
  return <primitive object={light} position={position ?? [0, 0, 0]} />;
}

/**
 * The scene's only point lights. Each frame the lit, wanted lights nearest the middle of the view
 * get one; a light that drops out fades away before its slot moves on, and a new one fades in, so
 * lamps never snap on or off as the camera moves.
 */
const POOL = 16;
/** Lamps further than this (m) from the middle of the view never get a light. */
const REACH = 40;
const at = new THREE.Vector3(), seen = new THREE.Vector3();
/** How bright a dimmed light is kept, and how fast lights dim or come back (per second). */
const DIMMED = 0.15, DIM_RATE = 1.2;
/** In the scene and not hidden by any of its parents. */
function shown(o: THREE.Object3D | null): boolean {
  for (; o; o = o.parent) { if (!o.visible) return false; if ((o as THREE.Scene).isScene) return true; }
  return false;
}

/**
 * While `dim()` says so (the boiler is dry, so the base saves what power it has), lights outside
 * the middle third of the screen, across, ease down to DIMMED, leaving a pool of light where the
 * player is looking.
 */
export function LightPool({ center, dim }: { center: () => { x: number; y: number }; dim?: () => boolean }) {
  const lights = useRef<(THREE.PointLight | null)[]>([]);
  const slots = useMemo(() => Array.from({ length: POOL }, () => ({ light: null as PooledLight | null, level: 0, shade: 1 })), []);
  useFrame(({ camera }, dt) => {
    const dimming = dim?.() ?? false;
    const c = center();
    const nearest = new Set([...wanted].filter((l) => l.intensity > 0.001 && shown(l))
      .map((l) => { l.getWorldPosition(at); return { l, d: Math.hypot(at.x - c.x, at.y - c.y) }; })
      .filter((w) => w.d < REACH)
      .sort((a, b) => a.d - b.d)
      .slice(0, POOL)
      .map((w) => w.l));
    const rate = Math.min(1, dt * 2.5);
    for (const slot of slots) {
      if (!slot.light) continue;
      if (nearest.has(slot.light) && wanted.has(slot.light)) { slot.level = Math.min(1, slot.level + rate); nearest.delete(slot.light); }
      else if ((slot.level -= rate) <= 0 || !wanted.has(slot.light)) { slot.level = 0; slot.light = null; }
    }
    for (const l of nearest) {
      const free = slots.find((s) => !s.light);
      if (!free) break;
      free.light = l;
      free.level = 0;
      free.shade = dimming ? DIMMED : 1;
    }
    lights.current.forEach((p, n) => {
      if (!p) return;
      const { light, level } = slots[n];
      if (!light) { p.intensity = 0; return; }
      light.getWorldPosition(p.position);
      const side = dimming && Math.abs(seen.copy(p.position).project(camera).x) > 1 / 3;
      const s = slots[n];
      s.shade = side ? Math.max(DIMMED, s.shade - dt * DIM_RATE) : Math.min(1, s.shade + dt * DIM_RATE);
      p.intensity = light.intensity * level * s.shade;
      p.color.copy(light.color);
      p.distance = light.distance;
      p.decay = light.decay;
    });
  });
  return <>{Array.from({ length: POOL }, (_, n) => <pointLight key={n} ref={(l) => { lights.current[n] = l; }} intensity={0} />)}</>;
}
