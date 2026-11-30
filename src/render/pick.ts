// Picking things by the pointer's ray against their actual models, not by where the ray crosses
// the cutaway face: a vehicle in front of a strut, a pump on the back wall, a pipe behind a girder
// are each picked where they're drawn. Models register the group that draws them (usePick); the
// scene casts the ray against those (pickRay) for the tools that pick a thing (Scrap, Select).
import { type RefObject, useEffect } from 'react';
import * as THREE from 'three/webgpu';

export type PickKind = 'vehicle' | 'ramp' | 'girder' | 'strut' | 'pump' | 'beacon' | 'depot' | 'pipe' | 'wire';
/** What the ray hit first: a thing (its kind and id; for a pipe or wire, the span's) and where on it. */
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

/**
 * For a merged mesh of many things (the pipes and wires, see render/services.tsx), which one a hit
 * is on: `userData.pickIds` lists the first triangle of each and its id.
 */
function partId(h: THREE.Intersection) {
  const ids = (h.object as THREE.Mesh).geometry?.userData.pickIds as { starts: number[]; ids: number[] } | undefined;
  if (!ids || h.faceIndex == null) return undefined;
  let lo = 0, hi = ids.starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ids.starts[mid] <= h.faceIndex) lo = mid; else hi = mid - 1; }
  return ids.ids[lo];
}

const raycaster = new THREE.Raycaster();

/**
 * The first registered thing along `ray`, or null; with `only`, the first of that kind (so a
 * per-frame hover test doesn't cast against every model in the scene).
 */
export function pickRay(ray: THREE.Ray, only?: PickKind): (Pick & { root: THREE.Object3D }) | null {
  raycaster.ray.copy(ray);
  raycaster.far = 200;
  const objects = only ? [...targets].filter(([, t]) => t.kind === only).map(([o]) => o) : [...targets.keys()];
  if (!objects.length) return null;
  const hits = raycaster.intersectObjects(objects, true);
  for (const h of hits) {
    if (!(h.object as THREE.Mesh).isMesh) continue;
    const owner = ownerOf(h.object);
    if (owner) return { ...owner, id: partId(h) ?? owner.id, x: h.point.x, y: h.point.y, z: h.point.z };
  }
  return null;
}
