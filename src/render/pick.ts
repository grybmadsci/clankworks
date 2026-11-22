// Picking things by the pointer's ray against their actual models, not by where the ray crosses
// the cutaway face: a vehicle in front of a strut, a pump on the back wall, a pipe behind a girder
// are each picked where they're drawn. Models register the group that draws them (usePick); the
// scene casts the ray against those (pickRay) for the tools that pick a thing (Scrap, Select).
import { type RefObject, useEffect } from 'react';
import * as THREE from 'three/webgpu';

export type PickKind = 'vehicle' | 'ramp' | 'girder' | 'strut' | 'pump' | 'beacon' | 'depot' | 'pipe' | 'wire';
/** What the ray hit first: a thing (its kind and id; lines have id 0) and where on it. */
export interface Pick { kind: PickKind; id: number; x: number; y: number; z: number }

const targets = new Map<THREE.Object3D, { kind: PickKind; id: number }>();

/**
 * Make what `ref` draws pickable as `kind` `id` while mounted (and `on`). The whole group is hit
 * tested, meshes only, and only what's shown under it, but the group's own visibility is ignored:
 * a vehicle registers its hologram's shape, which is hidden but is the whole model in one mesh
 * (most of the vehicle itself is drawn instanced, elsewhere in the scene).
 */
export function usePick(ref: RefObject<THREE.Object3D | null>, kind: PickKind, id: number, on = true) {
  useEffect(() => {
    const o = ref.current;
    if (!o || !on) return;
    targets.set(o, { kind, id });
    return () => { targets.delete(o); };
  }, [ref, kind, id, on]);
}

/** The registered group a hit object belongs to, if it's shown within it. */
function ownerOf(o: THREE.Object3D) {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) {
    const t = targets.get(p);
    if (t) return { root: p, ...t };
    if (!p.visible) return null;
  }
  return null;
}

const raycaster = new THREE.Raycaster();

/** The first registered thing along `ray`, or null. */
export function pickRay(ray: THREE.Ray): (Pick & { root: THREE.Object3D }) | null {
  raycaster.ray.copy(ray);
  raycaster.far = 200;
  const hits = raycaster.intersectObjects([...targets.keys()], true);
  for (const h of hits) {
    if (!(h.object as THREE.Mesh).isMesh) continue;
    const owner = ownerOf(h.object);
    if (owner) return { ...owner, x: h.point.x, y: h.point.y, z: h.point.z };
  }
  return null;
}
