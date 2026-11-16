import { useFrame } from '@react-three/fiber';
import { type Ref, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';

/**
 * A point light a model asks for, cast by one of a fixed pool of real lights (see LightPool).
 * Every material's shader depends on how many lights the scene has, so a building that brought its
 * own light would make the renderer recompile them all, stalling the game for a moment. Owners
 * animate `intensity` (and may change the rest) as they would a THREE.PointLight's.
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

/** Lights in the pool: as many lit, wanted lights as are nearest the middle of the view. */
const POOL = 12;
const at = new THREE.Vector3();
/** In the scene and not hidden by any of its parents. */
function shown(o: THREE.Object3D | null): boolean {
  for (; o; o = o.parent) { if (!o.visible) return false; if ((o as THREE.Scene).isScene) return true; }
  return false;
}

export function LightPool({ center }: { center: () => { x: number; y: number } }) {
  const lights = useRef<(THREE.PointLight | null)[]>([]);
  useFrame(() => {
    const c = center();
    const lit = [...wanted].filter((l) => l.intensity > 0.001 && shown(l))
      .map((l) => { l.getWorldPosition(at); return { l, x: at.x, y: at.y, z: at.z, d: Math.hypot(at.x - c.x, at.y - c.y) }; })
      .sort((a, b) => a.d - b.d)
      .slice(0, POOL);
    lights.current.forEach((p, n) => {
      if (!p) return;
      const w = lit[n];
      p.intensity = w ? w.l.intensity : 0;
      if (!w) return;
      p.position.set(w.x, w.y, w.z);
      p.color.copy(w.l.color);
      p.distance = w.l.distance;
      p.decay = w.l.decay;
    });
  });
  return <>{Array.from({ length: POOL }, (_, n) => <pointLight key={n} ref={(l) => { lights.current[n] = l; }} intensity={0} />)}</>;
}
