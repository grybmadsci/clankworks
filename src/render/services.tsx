// Service lines along the back wall (see game/services.ts): copper pipes on iron brackets, and
// rubber-sheathed wires pinned flat to the rock with brass clips, each drawn as a few instanced
// meshes, rebuilt only when the lines change. A line being dragged out is drawn as a hologram.
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { CELL, SERVICE, W, Z_PIPE, Z_WIRE, type ServiceKind } from '../config';
import type { Game, Pump } from '../game/Game';
import { hologramMaterial, rustMaterial } from './materials';
import { usePick } from './pick';

const MATS = {
  // Clean, polished copper: the pipes are new runs laid by the player, and the shine sets them
  // apart from the rusty brackets and the rock behind.
  pipe: new THREE.MeshStandardMaterial({ color: '#c8774a', metalness: 0.75, roughness: 0.28 }),
  bracket: rustMaterial('#3b3530', 0.6),
  wire: new THREE.MeshStandardMaterial({ color: '#211d1a', roughness: 0.85 }),
  clip: new THREE.MeshStandardMaterial({ color: '#b08d3c', metalness: 0.7, roughness: 0.4 }),
};
const GEOM = {
  pipe: new THREE.CylinderGeometry(0.022, 0.022, CELL, 10),
  joint: new THREE.SphereGeometry(0.032, 10, 8),
  bracket: new THREE.BoxGeometry(0.02, 0.05, Z_PIPE - -2.0),
  wire: new THREE.CylinderGeometry(0.008, 0.008, CELL, 6),
  clip: new THREE.BoxGeometry(0.03, 0.018, 0.02),
};
/** How many instances each mesh holds before it grows. */
const CAP = 2048;

type Part = { geom: THREE.BufferGeometry; mat: THREE.Material };
const PARTS: Record<ServiceKind, { seg: Part; joint: Part; fix: Part; z: number; fixZ: number; every: number }> = {
  pipe: { seg: { geom: GEOM.pipe, mat: MATS.pipe }, joint: { geom: GEOM.joint, mat: MATS.pipe }, fix: { geom: GEOM.bracket, mat: MATS.bracket }, z: Z_PIPE, fixZ: (Z_PIPE - 2) / 2, every: 4 },
  wire: { seg: { geom: GEOM.wire, mat: MATS.wire }, joint: { geom: GEOM.clip, mat: MATS.clip }, fix: { geom: GEOM.clip, mat: MATS.clip }, z: Z_WIRE, fixZ: Z_WIRE, every: 3 },
};

const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), pos = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
const put = (mesh: THREE.InstancedMesh, n: number, x: number, y: number, z: number, rz = 0) => {
  if (n >= mesh.instanceMatrix.count) return n;
  mesh.setMatrixAt(n, m4.compose(pos.set(x, y, z), q.setFromEuler(e.set(0, 0, rz)), one));
  return n + 1;
};

/**
 * Lay out one kind of line's meshes over `cells` (indices): a segment to each neighbour on the
 * right and above, a joint wherever it doesn't run straight through, and a bracket or clip every
 * few cells. `has` says whether a cell carries the line.
 */
function layout(kind: ServiceKind, cells: Iterable<number>, has: (k: number) => boolean, seg: THREE.InstancedMesh, joint: THREE.InstancedMesh, fix: THREE.InstancedMesh | null) {
  const p = PARTS[kind];
  let ns = 0, nj = 0, nf = 0;
  for (const k of cells) {
    const i = k % W, j = Math.floor(k / W), x = (i + 0.5) * CELL, y = (j + 0.5) * CELL;
    const r = i < W - 1 && has(k + 1), l = i > 0 && has(k - 1), u = has(k + W), d = has(k - W);
    if (r) ns = put(seg, ns, x + CELL / 2, y, p.z, Math.PI / 2);
    if (u) ns = put(seg, ns, x, y + CELL / 2, p.z);
    if (!((l && r && !u && !d) || (u && d && !l && !r))) nj = put(joint, nj, x, y, p.z);
    if (fix && (i + j) % p.every === 0) nf = put(fix, nf, x, y, p.fixZ);
  }
  for (const [mesh, n] of [[seg, ns], [joint, nj], [fix, nf]] as const) {
    if (!mesh) continue;
    mesh.count = n;
    mesh.instanceMatrix.needsUpdate = true;
    // Picking tests the ray against these bounds first, and they don't follow the instances.
    mesh.computeBoundingSphere();
  }
}

function useInstanced(part: Part) {
  return useMemo(() => {
    const m = new THREE.InstancedMesh(part.geom, part.mat, CAP);
    m.count = 0;
    m.frustumCulled = false;
    return m;
  }, [part]);
}

/**
 * Every pipe and wire in the world, and the one being dragged out as a hologram. `sample` draws
 * a short run of each instead, for Preload to compile.
 */
export function ServiceLines({ game, sample }: { game: Game; sample?: boolean }) {
  const meshes = {
    pipe: { seg: useInstanced(PARTS.pipe.seg), joint: useInstanced(PARTS.pipe.joint), fix: useInstanced(PARTS.pipe.fix) },
    wire: { seg: useInstanced(PARTS.wire.seg), joint: useInstanced(PARTS.wire.joint), fix: useInstanced(PARTS.wire.fix) },
  };
  const holo = useMemo(() => {
    const m = hologramMaterial().material;
    const mk = (g: THREE.BufferGeometry) => { const x = new THREE.InstancedMesh(g, m, 512); x.count = 0; x.frustumCulled = false; return x; };
    return { pipe: { seg: mk(GEOM.pipe), joint: mk(GEOM.joint) }, wire: { seg: mk(GEOM.wire), joint: mk(GEOM.clip) } };
  }, []);
  const seen = useRef({ version: -1, drag: '' });
  // The laid lines are pickable (the Scrap tool), each kind as a whole: where the ray hits says which cells.
  const pick = { pipe: useRef<THREE.Group>(null), wire: useRef<THREE.Group>(null) };
  usePick(pick.pipe, 'pipe', 0, !sample);
  usePick(pick.wire, 'wire', 0, !sample);
  useFrame(() => {
    const t = game.terrain, s = seen.current;
    if (sample) {
      if (s.version === 0) return;
      s.version = 0;
      const cells = [0, 1, W + 1];
      for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
        layout(kind, cells, (k) => cells.includes(k), meshes[kind].seg, meshes[kind].joint, meshes[kind].fix);
        layout(kind, cells, (k) => cells.includes(k), holo[kind].seg, holo[kind].joint, null);
      }
      return;
    }
    if (s.version !== t.serviceVersion) {
      s.version = t.serviceVersion;
      for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
        const bit = SERVICE[kind];
        layout(kind, game.nets.cells[kind].flat(), (k) => (t.service[k] & bit) !== 0, meshes[kind].seg, meshes[kind].joint, meshes[kind].fix);
      }
    }
    const d = game.serviceDrag, key = d?.path ? `${d.kind}:${d.path[0]}:${d.path[d.path.length - 1]}:${d.path.length}` : '';
    if (key !== s.drag) {
      s.drag = key;
      for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
        const path = d?.kind === kind && d.path ? d.path : [], set = new Set(path);
        layout(kind, path, (k) => set.has(k), holo[kind].seg, holo[kind].joint, null);
      }
    }
  });
  return (
    <group>
      {(['pipe', 'wire'] as ServiceKind[]).flatMap((kind) => [
        <group key={kind} ref={pick[kind]}>
          <primitive object={meshes[kind].seg} />
          <primitive object={meshes[kind].joint} />
          <primitive object={meshes[kind].fix} />
        </group>,
        <primitive key={`${kind}hs`} object={holo[kind].seg} />,
        <primitive key={`${kind}hj`} object={holo[kind].joint} />,
      ])}
    </group>
  );
}

/**
 * A pump hung on the back wall: a riveted iron barrel with a brass motor on top, bolted to the
 * rock by a bracket, its copper intake pipe dropping straight down as far as it reaches, and a
 * pilot lamp: green pumping, amber with power but nothing to do, red without power. With
 * `material` it's the Pump tool's hologram: all of it in that, and no lamp.
 */
export function PumpModel({ pump, material }: { pump: Pump; material?: THREE.Material }) {
  const intake = useRef<THREE.Group>(null!);
  const lamp = useRef<THREE.MeshBasicMaterial>(null);
  useFrame(({ clock }) => {
    intake.current.scale.y = Math.max(0.001, pump.intake.len);
    if (!lamp.current) return;
    const s = pump.status, blink = Math.sin(clock.elapsedTime * 4) > 0 ? 1 : 0.35;
    if (s === 'pumping' || s === 'relay') lamp.current.color.setRGB(0.3, 2.4, 0.5);
    else if (s === 'unpowered') lamp.current.color.setRGB(2.4 * blink, 0.25, 0.15);
    else lamp.current.color.setRGB(2.4, 1.3, 0.1);
  });
  const m = (own: THREE.Material) => material ?? own;
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'pump', pump.id, !material && pump.id >= 0);
  return (
    <group ref={pick} position={[pump.x, pump.y, Z_PIPE]}>
      <mesh position={[0, 0, (-2 - Z_PIPE) / 2]} material={m(MATS.bracket)}><boxGeometry args={[0.16, 0.12, -2 - Z_PIPE + 0.02]} /></mesh>
      <mesh position={[0, -0.02, 0.02]} material={m(MATS.bracket)}><cylinderGeometry args={[0.085, 0.085, 0.2, 14]} /></mesh>
      {[-0.08, 0.04].map((y) => <mesh key={y} position={[0, y, 0.02]} material={m(MATS.clip)}><cylinderGeometry args={[0.09, 0.09, 0.016, 14]} /></mesh>)}
      <mesh position={[0, 0.12, 0.02]} material={m(MATS.clip)}><boxGeometry args={[0.12, 0.08, 0.12]} /></mesh>
      {!material && <mesh position={[0.07, 0.12, 0.09]}><sphereGeometry args={[0.014, 8, 6]} /><meshBasicMaterial ref={lamp} /></mesh>}
      <group ref={intake} position={[0, -0.12, 0.02]}>
        <mesh position={[0, -0.5, 0]} material={m(MATS.pipe)}><cylinderGeometry args={[0.02, 0.02, 1, 8]} /></mesh>
      </group>
    </group>
  );
}

/** Beacons stand between the vehicles' lane and the struts, clear of both. */
const Z_BEACON = -0.95;

/**
 * A beacon (see Game.beacons): a surveyor's post on a riveted foot plate, with a brass lamp head
 * that flashes amber, and a red-and-white banded pole so it reads at a distance. Its number is
 * the HUD's tag over it.
 */
export function BeaconModel({ beacon }: { beacon: { id: number; x: number; y: number } }) {
  const lamp = useRef<THREE.MeshBasicMaterial>(null!);
  useFrame(({ clock }) => {
    const on = (clock.elapsedTime * 1.3 + beacon.id * 0.37) % 1 < 0.18;
    lamp.current.color.setRGB(on ? 3 : 0.35, on ? 1.7 : 0.18, on ? 0.2 : 0.03);
  });
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'beacon', beacon.id, beacon.id >= 0);
  return (
    <group ref={pick} position={[beacon.x, beacon.y, Z_BEACON]}>
      <mesh position={[0, 0.012, 0]} material={MATS.bracket}><boxGeometry args={[0.16, 0.024, 0.12]} /></mesh>
      {[0, 1, 2, 3].map((n) => (
        <mesh key={n} position={[0, 0.07 + n * 0.09, 0]} material={n % 2 ? BEACON_MATS.white : BEACON_MATS.red}><cylinderGeometry args={[0.014, 0.014, 0.09, 8]} /></mesh>
      ))}
      <mesh position={[0, 0.43, 0]} material={MATS.clip}><cylinderGeometry args={[0.035, 0.03, 0.05, 10]} /></mesh>
      <mesh position={[0, 0.47, 0]}><sphereGeometry args={[0.026, 10, 8]} /><meshBasicMaterial ref={lamp} /></mesh>
      <mesh position={[0, 0.5, 0]} material={MATS.clip}><coneGeometry args={[0.032, 0.03, 10]} /></mesh>
    </group>
  );
}
const BEACON_MATS = {
  red: new THREE.MeshStandardMaterial({ color: '#8a2a1c', roughness: 0.7 }),
  white: new THREE.MeshStandardMaterial({ color: '#cfc4ae', roughness: 0.7 }),
};
