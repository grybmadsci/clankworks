// Service lines along the back wall (see game/services.ts), hung point to point: copper pipes on
// iron brackets, straight between their nodes and bent smoothly round where a run changes
// direction, and rubber-sheathed wires sagging a little between brass-capped stand-offs. Every
// span of a kind is merged into a few meshes, rebuilt only when the lines change. The buildings'
// ports (where lines meet them) get their fittings here too; with the Pipe or Wire tool out they
// glow, and the span being dragged out is drawn as a hologram, red where it can't go.
import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import * as THREE from 'three/webgpu';
import { Z_PIPE, Z_WIRE, type ServiceKind } from '../config';
import type { Game, Pump } from '../game/Game';
import { type LineEnd, type LinePort, ServiceLines as Lines } from '../game/services';
import { hologramMaterial, rustMaterial } from './materials';
import { WallMount } from './mount';
import { usePick } from './pick';

const MATS = {
  // Clean, polished copper: the pipes are new runs laid by the player, and the shine sets them
  // apart from the rusty brackets and the rock behind.
  pipe: new THREE.MeshStandardMaterial({ color: '#c8774a', metalness: 0.75, roughness: 0.28 }),
  bracket: rustMaterial('#3b3530', 0.6),
  wire: new THREE.MeshStandardMaterial({ color: '#211d1a', roughness: 0.85 }),
  clip: new THREE.MeshStandardMaterial({ color: '#b08d3c', metalness: 0.7, roughness: 0.4 }),
};
/** The back wall's rock, behind the lines. */
const WALL = -2;
const PIPE_R = 0.022, WIRE_R = 0.008;
/** How tight a pipe bends where a run changes direction (the radius, world units). */
const BEND_R = 0.11;
/**
 * Where a pipe meets a building: the front of the building's back plate on the wall, a spigot
 * `SPIGOT` long standing out of it, and how tight the pipe bends back into it from its run
 * along the wall (Z_PIPE), the same smooth quarter turn as a bend along the wall.
 */
const PLATE_FRONT = WALL + 0.05, SPIGOT = 0.05, PORT_BEND = 0.08;

type Bits = { geom: THREE.BufferGeometry; span: number }[];
const Y = new THREE.Vector3(0, 1, 0), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), qt = new THREE.Quaternion();

/** A cylinder of radius `r` from `a` to `b`. */
function rod(a: THREE.Vector3, b: THREE.Vector3, r: number, sides: number, open = true) {
  const len = a.distanceTo(b), g = new THREE.CylinderGeometry(r, r, len, sides, 1, open);
  g.applyQuaternion(qt.setFromUnitVectors(Y, v1.subVectors(b, a).normalize()));
  return g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}
const box = (w: number, h: number, d: number, x: number, y: number, z: number, rz = 0) => new THREE.BoxGeometry(w, h, d).rotateZ(rz).translate(x, y, z);

/**
 * One merged geometry of `bits`, remembering which span each triangle belongs to (userData.pickIds,
 * read by pickRay), so the Scrap tool knows which span it's on.
 */
function merge(bits: Bits) {
  if (!bits.length) return new THREE.BufferGeometry();
  const geoms = bits.map((b) => (b.geom.index ? b.geom : b.geom.toNonIndexed()));
  for (const g of geoms) { g.deleteAttribute('uv'); if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]); }
  const out = mergeGeometries(geoms) ?? new THREE.BufferGeometry();
  const starts: number[] = [], ids: number[] = [];
  let tri = 0;
  geoms.forEach((g, n) => { starts.push(tri); ids.push(bits[n].span); tri += g.index!.count / 3; });
  out.userData.pickIds = { starts, ids };
  for (const g of geoms) g.dispose();
  out.computeBoundingSphere();
  return out;
}

/** How far a wire sags at the middle of a span from a to b: a little more the longer and flatter it runs. */
const sag = (dx: number, dy: number) => { const len = Math.hypot(dx, dy); return len ? Math.min(0.3, 0.02 + 0.035 * len) * (Math.abs(dx) / len) : 0; };

/**
 * The pieces of `lines`' spans of `kind`: for pipes, the straight runs (trimmed back where they
 * bend), a bend at each node where two meet at an angle, a tee where more meet, an end flange
 * where one ends, and brackets along each; for wires, each span sagging, and a stand-off at each node.
 */
function lineBits(lines: Lines, kind: ServiceKind, ports: LinePort[] = []) {
  const main: Bits = [], fix: Bits = [];
  const trim = new Map<string, number>();
  const z = kind === 'pipe' ? Z_PIPE : Z_WIRE;
  for (const n of lines.nodes.values()) {
    if (n.kind !== kind) continue;
    const at = lines.spansAt(n.id);
    if (!at.length) continue;
    const p = new THREE.Vector3(n.x, n.y, z);
    const away = at.map((s) => { const [a, b] = lines.ends(s), o = s.a === n.id ? b : a; return new THREE.Vector3(o.x - n.x, o.y - n.y, 0).normalize(); });
    if (kind === 'wire') { fix.push({ geom: box(0.03, 0.03, WALL - z < 0 ? z - WALL : 0.1, n.x, n.y, (z + WALL) / 2), span: at[0].id }); continue; }
    // At a building's port the pipe turns back into the plate, to the spigot there (portBits):
    // one run comes in round a quarter bend; where runs join over a port, a tee drops straight in.
    if (ports.some((q) => q.kind === 'pipe' && Math.abs(q.x - n.x) < 1e-4 && Math.abs(q.y - n.y) < 1e-4)) {
      const spigot = new THREE.Vector3(n.x, n.y, PLATE_FRONT + SPIGOT);
      if (at.length === 1) {
        const r = Math.min(PORT_BEND, 0.45 * lines.length(at[0]));
        trim.set(`${at[0].id}:${n.id}`, r);
        const down = p.clone().setZ(z - r);
        main.push({ geom: new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(p.clone().addScaledVector(away[0], r), p, down), 10, PIPE_R, 12, false), span: at[0].id });
        main.push({ geom: rod(down, spigot, PIPE_R, 12), span: at[0].id });
        continue;
      }
      main.push({ geom: rod(p, spigot, PIPE_R, 12), span: at[0].id });
    }
    if (at.length === 2) {
      const between = Math.acos(Math.max(-1, Math.min(1, away[0].dot(away[1])))), turn = Math.PI - between;
      if (turn > 0.03) {
        const t = Math.min(BEND_R * Math.tan(turn / 2), 0.45 * Math.min(lines.length(at[0]), lines.length(at[1])));
        at.forEach((s) => trim.set(`${s.id}:${n.id}`, t));
        const curve = new THREE.QuadraticBezierCurve3(p.clone().addScaledVector(away[0], t), p, p.clone().addScaledVector(away[1], t));
        main.push({ geom: new THREE.TubeGeometry(curve, 10, PIPE_R, 12, false), span: at[0].id });
      }
    } else if (at.length > 2) {
      main.push({ geom: new THREE.SphereGeometry(PIPE_R * 1.6, 12, 8).translate(n.x, n.y, z), span: at[0].id });
    } else {
      main.push({ geom: rod(p, v2.copy(p).addScaledVector(away[0], 0.02), PIPE_R * 1.5, 12, false), span: at[0].id });
    }
  }
  for (const s of lines.spans.values()) {
    if (s.kind !== kind) continue;
    const [a, b] = lines.ends(s);
    if (kind === 'wire') {
      const dx = b.x - a.x, dy = b.y - a.y, d = sag(dx, dy), steps = Math.max(6, Math.ceil(Math.hypot(dx, dy) / 0.08));
      const pts = Array.from({ length: steps + 1 }, (_, k) => { const t = k / steps; return new THREE.Vector3(a.x + dx * t, a.y + dy * t - 4 * d * t * (1 - t), z); });
      main.push({ geom: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), steps * 2, WIRE_R, 5, false), span: s.id });
      continue;
    }
    const u = new THREE.Vector3(b.x - a.x, b.y - a.y, 0), len = u.length();
    u.normalize();
    const ta = trim.get(`${s.id}:${s.a}`) ?? 0, tb = trim.get(`${s.id}:${s.b}`) ?? 0;
    const p0 = new THREE.Vector3(a.x, a.y, z).addScaledVector(u, ta), p1 = new THREE.Vector3(b.x, b.y, z).addScaledVector(u, -tb);
    if (len - ta - tb > 1e-3) main.push({ geom: rod(p0, p1, PIPE_R, 12), span: s.id });
    // Brackets back to the rock, about every metre and a bit, at least one a span.
    const run = len - ta - tb, count = Math.max(1, Math.floor(run / 0.9)), angle = Math.atan2(u.y, u.x);
    for (let k = 0; k < count; k++) {
      const q = p0.clone().addScaledVector(u, (run * (k + 0.5)) / count);
      fix.push({ geom: box(0.02, 0.05, z - WALL, q.x, q.y, (z + WALL) / 2, angle), span: s.id });
    }
  }
  return { main, fix };
}

/** The fittings where lines meet a building (see PORTS): a flanged copper stub, or a brass terminal on an insulator. */
function portBits(ports: LinePort[]) {
  const copper: Bits = [], brass: Bits = [];
  for (const p of ports) {
    if (p.kind === 'pipe') {
      // A flange on the building's plate, a short spigot standing out of it, and a capped collar
      // on the spigot's end, where a pipe coming in round its bend joins it (see lineBits).
      const at = (dz: number) => new THREE.Vector3(p.x, p.y, PLATE_FRONT + dz);
      copper.push({ geom: rod(at(-0.004), at(0.012), PIPE_R * 1.9, 14, false), span: 0 });
      copper.push({ geom: rod(at(0), at(SPIGOT), PIPE_R, 12), span: 0 });
      copper.push({ geom: rod(at(SPIGOT - 0.008), at(SPIGOT + 0.006), PIPE_R * 1.3, 14, false), span: 0 });
    } else {
      brass.push({ geom: box(0.045, 0.045, 0.03, p.x, p.y, Z_WIRE), span: 0 });
      brass.push({ geom: rod(new THREE.Vector3(p.x, p.y, WALL), new THREE.Vector3(p.x, p.y, Z_WIRE), 0.012, 8, false), span: 0 });
    }
  }
  return { copper, brass };
}

/** A span's own shape on its own (no bends), for the Scrap tool's highlight and the drag hologram. */
export function spanShape(kind: ServiceKind, a: { x: number; y: number }, b: { x: number; y: number }) {
  const lines = new Lines(null as never);
  lines.add(kind, { x: a.x, y: a.y }, { x: b.x, y: b.y });
  const bits = lineBits(lines, kind);
  return merge([...bits.main, ...bits.fix]);
}

/** A small set of lines and ports, for Preload to compile everything they draw with. */
function sampleLines() {
  const lines = new Lines(null as never);
  for (const kind of ['pipe', 'wire'] as ServiceKind[]) {
    const s = lines.add(kind, { x: 0, y: 0 }, { x: 0.6, y: 0 });
    lines.add(kind, { x: 0.6, y: 0, node: s.b }, { x: 0.9, y: 0.4 });
    lines.add(kind, { x: 0.6, y: 0, node: s.b }, { x: 0.6, y: -0.4 });
  }
  const ports: LinePort[] = (['pipe', 'wire'] as ServiceKind[]).map((kind) => ({ kind, owner: 'base', id: 0, x: 1.2, y: 0, dx: 0, dy: 1 }));
  return { lines, ports };
}

const TINT: Record<ServiceKind, string> = { pipe: '#5fe3ff', wire: '#ffcf5a' };
const PORT_RING = new THREE.TorusGeometry(0.1, 0.012, 6, 28);

/**
 * Every pipe and wire in the world, the buildings' ports, and with the Pipe or Wire tool out, the
 * span being dragged out and the ports that tool joins. `sample` draws a few of each instead, for
 * Preload to compile.
 */
export function ServiceLines({ game, sample }: { game: Game; sample?: boolean }) {
  const meshes = useMemo(() => {
    const mk = (m: THREE.Material) => { const x = new THREE.Mesh(new THREE.BufferGeometry(), m); x.frustumCulled = false; return x; };
    return { pipe: mk(MATS.pipe), bracket: mk(MATS.bracket), wire: mk(MATS.wire), clip: mk(MATS.clip), copper: mk(MATS.pipe), brass: mk(MATS.clip) };
  }, []);
  const { drag, rings, cursor } = useMemo(() => {
    const holo = hologramMaterial(), ringHolo = hologramMaterial(), cursorHolo = hologramMaterial();
    const drag = { mesh: new THREE.Mesh(new THREE.BufferGeometry(), holo.material), holo };
    const rings = { mesh: new THREE.InstancedMesh(PORT_RING, ringHolo.material, 64), holo: ringHolo };
    const cursor = { mesh: new THREE.Mesh(new THREE.SphereGeometry(0.035, 12, 8), cursorHolo.material), holo: cursorHolo };
    for (const m of [drag.mesh, rings.mesh, cursor.mesh]) { m.frustumCulled = false; m.renderOrder = 15; }
    rings.mesh.count = 0;
    return { drag, rings, cursor };
  }, []);
  const seen = useRef({ version: -1, ports: '', drag: '', rings: '' });
  // The laid lines are pickable (the Scrap tool), each span on its own (see merge).
  const pick = { pipe: useRef<THREE.Group>(null), wire: useRef<THREE.Group>(null) };
  usePick(pick.pipe, 'pipe', 0, !sample);
  usePick(pick.wire, 'wire', 0, !sample);
  const set = (mesh: THREE.Mesh, bits: Bits) => { mesh.geometry.dispose(); mesh.geometry = merge(bits); };
  useFrame(({ clock }) => {
    const s = seen.current;
    const src = sample ? (s.version === -1 ? sampleLines() : null) : { lines: game.lines, ports: game.linePorts() };
    if (!src) return;
    const { lines, ports } = src;
    // Pipes bend into the ports they end at, so they're rebuilt when the ports change too.
    const portKey = sample ? 'sample' : ports.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(';');
    if (s.version !== lines.version || portKey !== s.ports || sample) {
      s.version = sample ? 0 : lines.version;
      const pipe = lineBits(lines, 'pipe', ports), wire = lineBits(lines, 'wire');
      set(meshes.pipe, pipe.main); set(meshes.bracket, pipe.fix); set(meshes.wire, wire.main); set(meshes.clip, wire.fix);
    }
    if (portKey !== s.ports) {
      s.ports = portKey;
      const b = portBits(ports);
      set(meshes.copper, b.copper); set(meshes.brass, b.brass);
    }
    // The tools' guides: the span being dragged out, the ports the tool joins, and what the pointer would snap to.
    const tool = sample ? 'pipe' : game.tool, kind = tool === 'pipe' || tool === 'wire' ? tool : null;
    const d: Game['serviceDrag'] = sample ? { kind: 'pipe', a: { x: 0, y: 0.5 }, b: { x: 0.5, y: 0.6 }, error: null, length: 0.5, cost: 0 } : game.serviceDrag;
    const dragKey = d && d.length > 1e-3 ? `${d.kind}:${d.a.x},${d.a.y}:${d.b.x},${d.b.y}:${!!d.error}` : '';
    if (dragKey !== s.drag) {
      s.drag = dragKey;
      drag.mesh.geometry.dispose();
      drag.mesh.geometry = d && dragKey ? spanShape(d.kind, d.a, d.b) : new THREE.BufferGeometry();
      drag.holo.tint.value.set(d?.error ? '#ff4a3a' : TINT[d?.kind ?? 'pipe']);
    }
    drag.mesh.visible = !!dragKey;
    const pulse = 0.55 + 0.45 * Math.sin(clock.elapsedTime * 4);
    let snap: LineEnd | null = null;
    if (kind && !sample) {
      const c = game.serviceDrag ? null : game.pointer;
      snap = game.serviceDrag ? game.serviceDrag.b : c ? lines.snap(kind, c.x, c.y, ports) : null;
    }
    // Ports are rebuilt each frame (linePorts), so match them by place.
    const same = (p: LinePort, q?: LinePort) => !!q && q.x === p.x && q.y === p.y && q.kind === p.kind;
    const mine = kind ? ports.filter((p) => p.kind === kind) : [];
    let n = 0;
    for (const p of mine) {
      const hot = same(p, snap?.port) || same(p, d?.a.port);
      const sc = hot ? 1.5 : 1;
      rings.mesh.setMatrixAt(n++, new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, (p.kind === 'pipe' ? Z_PIPE : Z_WIRE) + 0.03), qt.identity(), new THREE.Vector3(sc, sc, sc)));
    }
    rings.mesh.count = n;
    rings.mesh.instanceMatrix.needsUpdate = true;
    rings.mesh.computeBoundingSphere();
    rings.holo.tint.value.set(TINT[kind ?? 'pipe']);
    rings.holo.fade(pulse);
    // The snap point: where the end will go when it's caught a node, a span or a port.
    const caught = snap && (snap.node !== undefined || snap.span !== undefined || snap.port) ? snap : sample ? { x: 0, y: 0 } : null;
    cursor.mesh.visible = !!caught && !!kind;
    if (caught && kind) cursor.mesh.position.set(caught.x, caught.y, (kind === 'pipe' ? Z_PIPE : Z_WIRE) + 0.03);
    cursor.holo.tint.value.set(TINT[kind ?? 'pipe']);
  });
  return (
    <group>
      <group ref={pick.pipe}><primitive object={meshes.pipe} /><primitive object={meshes.bracket} /></group>
      <group ref={pick.wire}><primitive object={meshes.wire} /><primitive object={meshes.clip} /></group>
      <primitive object={meshes.copper} />
      <primitive object={meshes.brass} />
      <primitive object={drag.mesh} />
      <primitive object={rings.mesh} />
      <primitive object={cursor.mesh} />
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
      {/* A back plate bolted to the wall like the base's, carrying the barrel's bracket and the
          pipe's spigot (PORTS) beside it. */}
      <WallMount z={Z_PIPE} width={0.5} height={0.42} bottom={-0.24} material={material} />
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
