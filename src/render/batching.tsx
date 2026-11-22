import { useFrame } from '@react-three/fiber';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three/webgpu';

/**
 * Fewer draw calls for models drawn many times over. The renderer spends about 13µs of CPU on each
 * draw, so a vehicle of ~240 little meshes cost 3ms a frame, and the showroom's 64 of them ran at
 * 6 fps. `Baked` merges a model's still parts into one mesh per material. `Instance` marks where a
 * part every copy of a model shares goes, and `InstanceBatches` draws each such part once for all
 * of them, with a matrix per copy.
 *
 * Mark anything that moves inside a baked model or a part's template `userData={{ live: true }}`:
 * a baked model leaves it alone; a part's template is baked without it, and each live piece is
 * drawn as its own batch that follows it, so animation in the template (the same for every copy,
 * such as a quantum port's turning rings) shows on all of them.
 */

type Group = { material: THREE.Material; meshes: THREE.Mesh[] };
type Piece = { geometry: THREE.BufferGeometry; material: THREE.Material; from: THREE.Mesh[] };

/** The meshes under `root` to bake: shown ones, outside any live subtree. */
function stillMeshes(root: THREE.Object3D, out: THREE.Mesh[] = []) {
  for (const c of root.children) {
    if (!c.visible || c.userData.live) continue;
    const m = c as THREE.Mesh;
    if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh && !Array.isArray(m.material)) out.push(m);
    stillMeshes(c, out);
  }
  return out;
}

/** The live subtrees under `root`, outermost only. */
function liveNodes(root: THREE.Object3D, out: THREE.Object3D[] = []) {
  for (const c of root.children) {
    if (c.userData.live) out.push(c);
    else liveNodes(c, out);
  }
  return out;
}

/** Reverses each triangle, so a mirrored copy still faces out. */
function flipWinding(g: THREE.BufferGeometry) {
  const swap = (a: THREE.TypedArray, p: number, q: number) => { const t = a[p]; a[p] = a[q]; a[q] = t; };
  if (g.index) {
    for (let i = 0; i < g.index.count; i += 3) swap(g.index.array, i + 1, i + 2);
    return;
  }
  for (const attr of Object.values(g.attributes) as THREE.BufferAttribute[]) {
    const s = attr.itemSize;
    for (let i = 0; i < attr.count; i += 3) for (let k = 0; k < s; k++) swap(attr.array, (i + 1) * s + k, (i + 2) * s + k);
  }
}

const inv = new THREE.Matrix4(), rel = new THREE.Matrix4();

/**
 * One geometry per material (and vertex layout, which merging needs to match), in `root`'s frame.
 * Meshes whose geometry won't merge are left out of `from`, and so stay as they are.
 */
function bake(root: THREE.Object3D, meshes: THREE.Mesh[]): Piece[] {
  root.updateWorldMatrix(true, true);
  inv.copy(root.matrixWorld).invert();
  const groups = new Map<string, Group>();
  for (const m of meshes) {
    const material = m.material as THREE.Material, key = `${material.uuid}|${Object.keys(m.geometry.attributes).sort().join()}`;
    let g = groups.get(key);
    if (!g) groups.set(key, g = { material, meshes: [] });
    g.meshes.push(m);
  }
  const pieces: Piece[] = [];
  for (const { material, meshes } of groups.values()) {
    const indexed = meshes.every((m) => m.geometry.index);
    const parts = meshes.map((m) => {
      const g = !indexed && m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
      g.clearGroups();
      rel.multiplyMatrices(inv, m.matrixWorld);
      g.applyMatrix4(rel);
      if (rel.determinant() < 0) flipWinding(g);
      return g;
    });
    const geometry = parts.length === 1 ? parts[0] : mergeGeometries(parts);
    if (parts.length > 1) parts.forEach((g) => g.dispose());
    if (geometry) pieces.push({ geometry, material, from: meshes });
  }
  return pieces;
}

/**
 * Draws its children's still meshes merged, one mesh per material: a model's dozens of fittings in
 * a handful of draws. The originals come out of the scene (back in if it rebakes); bakes again
 * when `deps` changes, so pass whatever its children's shapes depend on.
 */
export function Baked({ children, deps }: { children: ReactNode; deps?: unknown }) {
  const src = useRef<THREE.Group>(null!);
  const out = useRef<THREE.Group>(null!);
  useLayoutEffect(() => {
    const pieces = bake(src.current, stillMeshes(src.current));
    const moved: [THREE.Mesh, THREE.Object3D][] = [];
    for (const p of pieces) {
      out.current.add(new THREE.Mesh(p.geometry, p.material));
      for (const m of p.from) { moved.push([m, m.parent!]); m.removeFromParent(); }
    }
    return () => {
      for (const [m, parent] of moved) if (!m.parent) parent.add(m);
      for (const c of [...out.current.children]) { out.current.remove(c); (c as THREE.Mesh).geometry.dispose(); }
    };
  }, [deps]);
  return (
    <group>
      <group ref={src}>{children}</group>
      <group ref={out} />
    </group>
  );
}

const anchors = new Map<string, Set<THREE.Object3D>>();

/**
 * Where a copy of `part` goes (see InstanceBatches): drawn here, following this spot as its model
 * moves. Placed like a group.
 */
export function Instance({ part, ...props }: { part: string; position?: [number, number, number]; rotation?: [number, number, number]; scale?: number | [number, number, number] }) {
  const ref = useRef<THREE.Group>(null!);
  useLayoutEffect(() => {
    let set = anchors.get(part);
    if (!set) anchors.set(part, set = new Set());
    const a = ref.current;
    set.add(a);
    return () => { set.delete(a); };
  }, [part]);
  return <group ref={ref} {...props} />;
}

/** In the scene and not hidden by any of its parents. */
function shown(o: THREE.Object3D | null): boolean {
  for (; o; o = o.parent) { if (!o.visible) return false; if ((o as THREE.Scene).isScene) return true; }
  return false;
}

/**
 * Instances per draw. three.js writes the count into the shader (a uniform array of matrices), so
 * every batch is the same size and each material compiles one instanced shader whatever the
 * number of copies; more copies than this take another batch.
 */
const CAP = 128;
const MIRROR = new THREE.Matrix4().makeScale(-1, 1, 1);

type Batch = {
  part: string;
  material: THREE.Material;
  /** The part's geometry, and mirrored, for copies whose transform mirrors them. */
  geometry: [THREE.BufferGeometry, THREE.BufferGeometry];
  /** The live piece of the template this one follows, or null for the still parts. */
  node: THREE.Object3D | null;
  meshes: [THREE.InstancedMesh[], THREE.InstancedMesh[]];
};

/**
 * Draws every `Instance` of each part in `parts` (part name → its model, in the part's own frame):
 * the model is baked once, and each frame its copies' matrices are gathered, so a part costs a
 * draw per material however many copies there are. Mount once. `preview` instead draws one copy of
 * each, still, for Preload to compile the instanced shaders with.
 */
export function InstanceBatches({ parts, preview = false }: { parts: Record<string, ReactNode>; preview?: boolean }) {
  const templates = useRef<Record<string, THREE.Group | null>>({});
  const root = useRef<THREE.Group>(null!);
  const state = useMemo(() => ({ batches: [] as Batch[], mats: [new Float32Array(16 * CAP), new Float32Array(16 * CAP)], m: new THREE.Matrix4(), o: new THREE.Matrix4() }), []);
  const newMesh = (b: Batch, side: 0 | 1) => {
    const mesh = new THREE.InstancedMesh(b.geometry[side], b.material, CAP);
    mesh.frustumCulled = false;
    mesh.count = 0;
    root.current.add(mesh);
    b.meshes[side].push(mesh);
    return mesh;
  };
  useLayoutEffect(() => {
    const batches: Batch[] = [];
    for (const [part, t] of Object.entries(templates.current)) {
      if (!t) continue;
      const add = (pieces: Piece[], node: THREE.Object3D | null) => {
        for (const p of pieces) {
          const mirrored = p.geometry.clone().applyMatrix4(MIRROR);
          flipWinding(mirrored);
          batches.push({ part, material: p.material, geometry: [p.geometry, mirrored], node, meshes: [[], []] });
        }
      };
      add(bake(t, stillMeshes(t)), null);
      for (const n of liveNodes(t)) add(bake(n, stillMeshes(n)), n);
    }
    state.batches = batches;
    if (preview) for (const b of batches) newMesh(b, 0).count = 1;
    return () => {
      for (const b of batches) {
        for (const m of [...b.meshes[0], ...b.meshes[1]]) { root.current.remove(m); m.dispose(); }
        b.geometry.forEach((g) => g.dispose());
      }
      state.batches = [];
    };
  }, []);
  // After the models have posed for the frame (their own useFrames run at 0), before it's drawn.
  useFrame(() => {
    if (preview) return;
    let part = '', n = [0, 0];
    const { mats, m, o } = state;
    for (const b of state.batches) {
      if (b.part !== part) {
        // Each part's copies: where they are, mirrored ones apart.
        part = b.part;
        n = [0, 0];
        for (const a of anchors.get(part) ?? []) {
          if (!shown(a)) continue;
          a.updateWorldMatrix(true, false);
          const side = a.matrixWorld.determinant() < 0 ? 1 : 0, k = n[side]++;
          if (mats[side].length < (k + 1) * 16) { const grown = new Float32Array(mats[side].length * 2); grown.set(mats[side]); mats[side] = grown; }
          // A mirrored copy draws the mirrored geometry, mirrored back.
          (side ? m.multiplyMatrices(a.matrixWorld, MIRROR) : m.copy(a.matrixWorld)).toArray(mats[side], k * 16);
        }
        templates.current[part]?.updateWorldMatrix(true, true);
      }
      // A live piece sits where the template's animation has it, relative to the template.
      if (b.node) o.copy(templates.current[part]!.matrixWorld).invert().multiply(b.node.matrixWorld);
      for (const side of [0, 1] as const) {
        const count = n[side], meshes = b.meshes[side];
        while (meshes.length * CAP < count) newMesh(b, side);
        meshes.forEach((mesh, c) => {
          const first = c * CAP, here = Math.max(0, Math.min(CAP, count - first));
          mesh.count = here;
          mesh.visible = here > 0;
          if (!here) return;
          const arr = mesh.instanceMatrix.array as Float32Array;
          if (!b.node) arr.set(mats[side].subarray(first * 16, (first + here) * 16));
          else for (let k = 0; k < here; k++) {
            // Mirrored copies: the piece's offset mirrored too, since their geometry is.
            m.fromArray(mats[side], (first + k) * 16).multiply(side ? rel.multiplyMatrices(MIRROR, o).multiply(MIRROR) : o).toArray(arr, k * 16);
          }
          mesh.instanceMatrix.needsUpdate = true;
        });
      }
    }
  }, 0.5);
  return (
    <>
      <group ref={root} />
      {/* The templates, hidden far below the world (their lamps, if any, out of the light pool's reach) */}
      <group position={[0, -800, 0]} visible={false}>
        {Object.entries(parts).map(([k, node]) => <group key={k} ref={(g) => { templates.current[k] = g; }}>{node}</group>)}
      </group>
    </>
  );
}

/**
 * Every shown mesh under `root` (its own visibility aside) as one geometry in its frame, positions
 * and normals only: a whole model's shape in one draw, for a hologram of it.
 */
export function mergeShape(root: THREE.Object3D) {
  root.updateWorldMatrix(true, true);
  inv.copy(root.matrixWorld).invert();
  const parts: THREE.BufferGeometry[] = [];
  const visit = (o: THREE.Object3D) => {
    for (const c of o.children) {
      if (!c.visible) continue;
      const m = c as THREE.Mesh;
      if (m.isMesh && !(m as THREE.InstancedMesh).isInstancedMesh && m.geometry.attributes.position) {
        const src = m.geometry;
        let g = new THREE.BufferGeometry();
        g.setAttribute('position', src.attributes.position.clone());
        if (src.attributes.normal) g.setAttribute('normal', src.attributes.normal.clone());
        if (src.index) g.setIndex(src.index.clone());
        if (g.index) { const flat = g.toNonIndexed(); g.dispose(); g = flat; }
        if (!g.attributes.normal) g.computeVertexNormals();
        rel.multiplyMatrices(inv, m.matrixWorld);
        g.applyMatrix4(rel);
        if (rel.determinant() < 0) flipWinding(g);
        parts.push(g);
      }
      visit(c);
    }
  };
  visit(root);
  const merged = mergeGeometries(parts) ?? new THREE.BufferGeometry();
  parts.forEach((g) => g.dispose());
  merged.computeBoundingBox();
  return merged;
}
