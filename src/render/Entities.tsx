import { useFrame, useThree } from '@react-three/fiber';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import { CELL, DEPTH, ISO, Z_ACTORS, Z_LANE } from '../config';
import { enabled } from '../debug';
import { brickMaterial, groutMaterial, hologramMaterial, rustMaterial } from './materials';
import { WallMount, wallZ } from './mount';
import { ELECTRO, ElectroPulse, Finial, GlowRing, Scroll, SurfaceSparks, VacuumTube, arcPath } from './electro';
import { bucketTotal, cargoTotal, turnLift } from '../game/Game';
import { BOILER_CORE, DEFAULT_DESIGN, DEPOT, rampAnchorOutline, GIRDER, OUTPOST, RECIPES, TURN_STYLES, VEHICLE, type VehicleDesign, axleOffsets, axleY, vehicleGeom, vehicleStats, wheelRadii } from '../game/tech';
import { ParticleKind } from '../gpu/GpuSim';
import type { BaseSite, Bot, Debris, Depot, DepotSide, Game, Girder, Ramp, Smelter, Strut, Vehicle } from '../game/Game';
import { Base, basePreloadMeshes } from './Base';
import { BeaconModel, PumpModel, ServiceLines } from './services';
import { LightPool, PoolLight, type PooledLight } from './lightPool';
import { Baked, Instance, InstanceBatches, mergeShape } from './batching';
import { compileScene, renderGate } from './renderGate';
import { BrainPanel, CLEAN_IRON, COG, Circuit, CoreWindow, LiveGauge, NixieRow, QuantumPort } from './baseModel';
import { SightFrame, SightWater, sloshing } from './sightGlass';
import { usePick } from './pick';

export { Z_ACTORS };
const DEBRIS_COLORS = ['#000', '#7a5236', '#6f6c6a', '#9a6440', '#9fc8dc', '#2b2a2e', '#6b5644', '#5f6450', '#7a3f2c', '#3c4250'];

/** Re-render when the game's entity lists change (checked once per frame). */
function useEntityVersion(game: Game) {
  const [v, setV] = useState(game.entityVersion);
  useFrame(() => { if (game.entityVersion !== v) setV(game.entityVersion); });
  return v;
}

export function Entities({ game }: { game: Game }) {
  useEntityVersion(game);
  return (
    <>
      <Base game={game} />
      <Carl game={game} />
      {game.bots.filter((b) => !b.dead).map((b) => <DroneModel key={b.id} bot={b} game={game} />)}
      {game.debris.map((d) => <DebrisModel key={d.id} debris={d} />)}
      {game.struts.map((s) => <StrutModel key={`${s.id}:${s.j0}:${s.j1}:${s.broken}`} strut={s} game={game} />)}
      {game.smelters.map((s) => <SmelterModel key={s.id} smelter={s} game={game} />)}
      {game.bases.filter((b) => b.kind === 'outpost').map((b) => <OutpostModel key={b.id} base={b} game={game} />)}
      {game.girders.map((g) => <GirderModel key={g.id} girder={g} game={game} />)}
      {game.ramps.map((r) => <RampModel key={r.id} ramp={r} />)}
      {game.depots.map((d) => <DepotModel key={d.id} depot={d} game={game} />)}
      {game.vehicles.map((v) => <VehicleModel key={v.id} vehicle={v} game={game} />)}
      {game.depots.filter((d) => d.job).map((d) => <DepotJob key={d.id} depot={d} game={game} />)}
      <InstanceBatches parts={VEHICLE_KIT} />
      <ServiceLines game={game} />
      {game.pumps.map((p) => <PumpModel key={p.id} pump={p} />)}
      {game.beacons.map((b) => <BeaconModel key={b.id} beacon={b} />)}
      <HeadLamps game={game} />
      <StrutLamps game={game} />
      <LightPool center={() => game.view} dim={() => game.boilerAlarm === 'dry'} />
      <ElectroPulse />
      <DrillHitboxes game={game} />
    </>
  );
}

/**
 * Debug tools' hitboxes (Game.showHitboxes): what each vehicle's drill cuts, drawn over the cutaway
 * face through everything: the circles stacked over the floor line (amber), the bit's clearance
 * (red) and the floor line itself (cyan), as boreShape lays them out. Always mounted, so its
 * shader compiles with the rest at load; it draws nothing until switched on. The HUD's HitboxKey
 * (ui/Hud.tsx) shows the same colours.
 */
const HITBOX = { circles: 256, segments: 20, colors: { stack: [1, 0.7, 0.1], bit: [1, 0.15, 0.1], floor: [0.2, 0.9, 1] } };
function DrillHitboxes({ game }: { game: Game }) {
  const lines = useMemo(() => {
    const verts = (HITBOX.circles * HITBOX.segments + 8) * 2;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(verts * 3), 3).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true }));
    l.frustumCulled = false;
    l.renderOrder = 10;
    return l;
  }, []);
  useEffect(() => () => { lines.geometry.dispose(); (lines.material as THREE.Material).dispose(); }, [lines]);
  useFrame(() => {
    const g = lines.geometry, pos = g.attributes.position as THREE.BufferAttribute, col = g.attributes.color as THREE.BufferAttribute;
    const max = pos.count;
    let n = 0;
    const seg = (x0: number, y0: number, x1: number, y1: number, c: number[]) => {
      if (n + 2 > max) return;
      pos.setXYZ(n, x0, y0, 0.02); col.setXYZ(n++, c[0], c[1], c[2]);
      pos.setXYZ(n, x1, y1, 0.02); col.setXYZ(n++, c[0], c[1], c[2]);
    };
    const ring = ({ x, y, r }: { x: number; y: number; r: number }, c: number[]) => {
      for (let k = 0; k < HITBOX.segments; k++) {
        const a0 = (k / HITBOX.segments) * Math.PI * 2, a1 = ((k + 1) / HITBOX.segments) * Math.PI * 2;
        seg(x + Math.cos(a0) * r, y + Math.sin(a0) * r, x + Math.cos(a1) * r, y + Math.sin(a1) * r, c);
      }
    };
    if (game.showHitboxes) {
      for (const v of game.vehicles) {
        if (v.removed) continue;
        const b = game.boreShape(v, false);
        for (const c of b.stack) ring(c, HITBOX.colors.stack);
        for (const c of b.bit) ring(c, HITBOX.colors.bit);
        seg(b.b.x + b.dx * b.from, b.b.y + b.dy * b.from, b.b.x + b.dx * b.to, b.b.y + b.dy * b.to, HITBOX.colors.floor);
      }
    }
    // Upload only while there's something drawn, or to clear the last of it.
    if (n === 0 && g.drawRange.count === 0) return;
    g.setDrawRange(0, n);
    pos.needsUpdate = true; col.needsUpdate = true;
  });
  return <primitive object={lines} />;
}

const nextFrames = (n: number) => new Promise<void>((done) => {
  const tick = () => (n-- <= 0 ? done() : requestAnimationFrame(tick));
  tick();
});

/** Where the preloaded models are parked (world units): far below the world, out of every view. */
const PRELOAD_AT = new THREE.Vector3(0, -400, 0);

/**
 * Compiles every shader the game will need, in two steps so the loading screen can go as soon as
 * possible. First the scene as it stands (the terrain, the base, the drones, the dig brush), for
 * the target it's really drawn into, before anything is drawn (see renderGate); then `onDone`.
 * Then, in the background, one of every model that only turns up once the game is under way (each
 * building, a vehicle, falling rock, the placement holograms), parked far below the world and
 * compiled with a camera of its own, so the first of each built doesn't stall the game. They
 * stay there, hidden: three.js releases a shader and its pipelines once nothing uses them, and
 * the next of each built would compile them all over again. Reports how far the first step has
 * got (0-1) to `onProgress`.
 */
export function Preload({ game, onDone, onProgress }: { game: Game; onDone: () => void; onProgress?: (f: number) => void }) {
  const group = useRef<THREE.Group>(null!);
  const { gl, scene, camera } = useThree();
  const { holo, fakes, extras } = useMemo(() => {
    const still = (x: number, y: number) => ({ translation: () => ({ x, y }), linvel: () => ({ x: 0, y: 0 }), rotation: () => 0 });
    // Every fitting at once (long, heavy duty, the large bin, heavy drill and engine, a drone bay):
    // the default's parts are the same meshes and materials, smaller or moved.
    const design: VehicleDesign = { length: 'long', frame: 'heavy', cargo: 'large', drill: 'heavy', engine: 'heavy', droneBay: true };
    const vehicle = {
      id: -1, name: '', depotId: -1, design, geom: vehicleGeom(design), stats: vehicleStats(design, 40), motorCap: [], loadMass: 0, axles: vehicleGeom(design).wheelXs, wheelRs: wheelRadii(vehicleGeom(design), 1),
      body: still(0.6, 0.3), wheels: [still(0.15, 0.18), still(0.49, 0.18), still(1.05, 0.18)], motors: [], facing: 1, turn: null, turnStyle: 'turntable',
      drillAngle: 0, pickup: false, bore: null, drilling: false, bucket: { 1: 30 }, braceAt: 0, crawl: Infinity, slipping: false,
      upset: 0, unloading: false, fullWarned: false, removed: false, water: 0, hose: { down: false, len: 0, port: null, idle: 0 }, age: 0,
      winch: { aim: true, anchor: null, len: 0, strain: 0 }, stuck: { samples: [], offered: false, since: null }, ghost: 0,
    } as unknown as Vehicle;
    // A tank hauler too, its hose paid out, as it phases in from its hologram.
    const tankDesign: VehicleDesign = { ...DEFAULT_DESIGN, cargo: 'tank', drill: 'none' };
    const tanker = {
      ...vehicle, id: -2, design: tankDesign, geom: vehicleGeom(tankDesign), stats: vehicleStats(tankDesign, 40), axles: vehicleGeom(tankDesign).wheelXs,
      wheelRs: wheelRadii(vehicleGeom(tankDesign), 1), body: still(-2.2, 0.3), wheels: [still(-2.45, 0.18), still(-1.95, 0.18)],
      water: 12, hose: { down: true, len: 0.4, port: null, idle: 0 },
      winch: { aim: false, anchor: { x: -3, y: 1.5, kind: 'rock', soft: false, j: 0 }, len: 1, strain: 0 },
    } as unknown as Vehicle;
    const debris = { id: -1, cells: [{ x: 0, y: 0, mat: 2 }, { x: CELL, y: 0, mat: 3 }], removed: false, body: still(-0.5, 1.5) } as unknown as Debris;
    // The base's stockpiles and decorations once deployed, and a strut's grout footing (struts
    // in the start cavern are out of view while it loads).
    const extras = [...basePreloadMeshes(), new THREE.Mesh(groutGeometry, groutMaterial())];
    extras.forEach((o, n) => o.position.set(-4 + n * 0.5, -1, 0));
    return {
      extras,
      holo: hologramMaterial().material,
      fakes: {
        vehicle, tanker, debris,
        smelter: { id: -1, x: -3.2, y: 0, crafting: false, smeltTimer: 0, recipe: Object.keys(RECIPES)[0], hotUntil: 0, since: -99 } as unknown as Smelter,
        outpost: { id: 'preload', kind: 'outpost', x: -1.4, y: 0 } as BaseSite,
        depot: { id: -1, baseId: '', x: 1.6, y: 0.3, foot: 0, sides: [{ run: 1, y: 0 }, null], colliders: [], sideCells: [[], []], design: DEFAULT_DESIGN, since: -99, wing: false, job: null, program: { chips: [], wires: [], start: null } } as Depot,
      },
    };
  }, []);
  useEffect(() => {
    let live = true;
    const renderer = gl as unknown as THREE.WebGPURenderer;
    (async () => {
      await nextFrames(2);
      // The scene as it stands; compiling yields to the browser between materials.
      await compileScene(renderer, scene, camera as THREE.Camera, (f) => { if (live) onProgress?.(f); });
      renderGate.open = true;
      // Draw a couple of frames before the loading screen goes, for anything only set up on first
      // use (the post-processing passes' own shaders, for one).
      await nextFrames(2);
      if (!live) return;
      onDone();
      // Then the rest, while the game runs: shown only while it compiles, where no view can see it.
      const cam = new THREE.PerspectiveCamera(38, 1.6, 0.1, 60);
      cam.position.set(PRELOAD_AT.x, PRELOAD_AT.y + 1.5, 12);
      cam.lookAt(PRELOAD_AT.x, PRELOAD_AT.y + 1.5, -0.6);
      cam.updateMatrixWorld();
      group.current.visible = true;
      await compileScene(renderer, group.current, cam, undefined, scene);
      group.current.visible = false;
    })();
    return () => { live = false; };
  }, []);
  return (
    <group ref={group} position={PRELOAD_AT} visible={false}>
      <SmelterModel smelter={fakes.smelter} game={game} />
      <OutpostModel base={fakes.outpost} game={game} />
      <DepotModel depot={fakes.depot} game={game} />
      <VehicleModel vehicle={fakes.vehicle} game={game} />
      <VehicleModel vehicle={fakes.tanker} game={game} />
      <InstanceBatches parts={VEHICLE_KIT} preview />
      <group position={[-6, 0, 0]}><ServiceLines game={game} sample /></group>
      <PumpModel pump={{ id: -1, x: -7, y: 0.5, intake: { len: 0.4, port: null }, status: 'pumping', flow: 0 }} />
      <BeaconModel beacon={{ id: -1, x: -7.6, y: 0 }} />
      <DebrisModel debris={fakes.debris} />
      {extras.map((o, n) => <primitive key={n} object={o} />)}
      <group position={[3.4, 0, 0]}><StrutBody strut={{ i: 0, j0: 0, j1: 7 }} /></group>
      <group position={[-1, -0.4, 0]}><GirderBody length={2} /></group>
      <group position={[0, 2.5, 0]}>
        <group position={[-1.4, 0, 0]}><OutpostBody material={holo} /></group>
        <group position={[3.4, 0, 0]}><StrutBody strut={{ i: 0, j0: 0, j1: 4 }} material={holo} /></group>
        <group position={[-1, -0.4, 0]}><GirderBody length={2} material={holo} /></group>
      </group>
    </group>
  );
}

/** The drones' shell: dark worn iron, like the base's boiler. */
const hull = '#4a4038';
/** The base's weathered copper, painted on in the drone's own space so it rides along as it flies. */
const DRONE_COPPER = rustMaterial('#a65c34', 0.4, undefined, true);

/**
 * Where a drone flies while it crosses a girder: just in front of the cutaway face, since a girder
 * fills the slice from there almost back to the drones' plane (GIRDER.depth).
 */
const GIRDER_PASS_Z = 0.2;
const ROTORS: [number, number][] = [[0.11, 0.09], [-0.11, 0.09], [0.11, -0.09], [-0.11, -0.09]];

/**
 * A small mining quad-copter in the base's style: a riveted iron shell banded in copper, a tiny
 * violet quantum core under a glass blister on top, four matte-brass rotors on clean iron arms, a
 * cyclops sensor eye, a copper cargo pod that fills with ore, and an under-slung mining laser. It
 * banks into its flight direction.
 */
function DroneModel({ bot, game }: { bot: Bot; game: Game }) {
  const root = useRef<THREE.Group>(null!);
  const frame = useRef<THREE.Group>(null!);
  const rotors = useRef<(THREE.Group | null)[]>([]);
  const blurs = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const shell = useRef<THREE.MeshStandardMaterial>(null!);
  const led = useRef<THREE.MeshBasicMaterial>(null!);
  const pod = useRef<THREE.Mesh>(null!);
  const gauges = useRef<(THREE.Mesh | null)[]>([]);
  const beam = useRef<THREE.Mesh>(null!);
  const spot = useRef<THREE.Mesh>(null!);
  const core = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.5, 1.6) }), []);
  const state = useMemo(() => ({ phase: Math.random() * 10, spin: 0, angle: 0, z: Z_ACTORS }), []);
  useFrame(({ clock }, dt) => {
    if (bot.dead) return;
    const t = clock.elapsedTime + state.phase;
    const p = bot.body.translation();
    const v = bot.body.linvel();
    const docked = bot.state === 'docked';
    // Rotors spin down on the pad and up for flight.
    state.spin += ((docked ? 6 : 70) - state.spin) * Math.min(1, dt * (docked ? 1.5 : 4));
    state.angle += state.spin * dt;
    rotors.current.forEach((r, n) => { if (r) r.rotation.y = state.angle * (n % 3 === 0 ? 1 : -1) + n; });
    blurs.current.forEach((m) => { if (m) m.opacity = Math.min(0.35, state.spin / 200); });
    const hover = docked ? 0 : Math.sin(t * 3.1) * 0.012;
    // Drones route around buildings when they can; when they can't, they fly past in front of
    // them (eased forward and back) rather than through them.
    const front = !docked && (game.buildingAt(p.x, p.y) || game.buildingAt(p.x, p.y - 0.12) || game.buildingAt(p.x, p.y + 0.12));
    // Girders run from the cutaway face nearly back to the drones' plane, and don't stop them: a
    // drone crossing one comes out past the face, in front of it. It looks a little ahead along
    // its flight so it's clear of the girder's depth before it reaches it.
    const girder = !docked && (game.girderNear(p.x, p.y, 0.2, 0.15) || game.girderNear(p.x + v.x * 0.35, p.y + v.y * 0.35, 0.2, 0.15));
    // A drone that calls a vehicle's bay home comes forward into the vehicles' lane to land on it.
    const bay = game.padVehicle(bot.pad), slot = bay && game.padPos(bot.pad);
    const aboard = !!slot && (docked || Math.hypot(p.x - slot.x, p.y - slot.y) < 0.9);
    state.z += ((aboard ? (bay ? game.laneZ(bay) : Z_LANE) : girder ? GIRDER_PASS_Z : front ? Z_ACTORS + 0.41 : Z_ACTORS) - state.z) * Math.min(1, dt * 6);
    root.current.position.set(p.x, p.y + hover, state.z);
    const saluting = bot.state === 'salute';
    // Bank into the direction of travel; salute with a barrel roll.
    const roll = saluting ? (1 - Math.max(0, bot.stateTimer) / 2.2) * Math.PI * 2 : -v.x * 0.12;
    frame.current.rotation.set(v.y * 0.05, bot.facing > 0 ? -0.35 : Math.PI + 0.35, roll * bot.facing);
    shell.current.emissive.setRGB(bot.heat / 60, bot.heat / 300, 0);
    const blink = Math.sin(t * 5) > 0;
    const c = docked ? [0.2, blink ? 2 : 0.5, 0.4] : bot.state === 'toDepot' ? [0.3, 0.9, 2.5] : [2.5, 1.4, 0.2];
    led.current.color.setRGB(c[0], c[1], c[2]);
    const k = 0.8 + Math.sin(t * 3) * 0.15;
    core.color.setRGB(1 * k, 0.5 * k, 1.6 * k);
    // Battery gauges on both flanks: green, yellow, then blinking red; a slow pulse while charging.
    const level = bot.battery / 100;
    const charging = docked && bot.battery < 99.5;
    const glow = level < 0.25 ? (Math.sin(t * 9) > 0 ? 3 : 0.4) : charging ? 1.2 + Math.sin(t * 4) * 0.8 : 1.6;
    gauges.current.forEach((g) => {
      if (!g) return;
      g.scale.x = Math.max(0.02, level);
      g.position.x = -0.035 + 0.035 * Math.max(0.02, level);
      const m = g.material as THREE.MeshBasicMaterial;
      if (level > 0.5) m.color.setRGB(0.25 * glow, glow, 0.35 * glow);
      else if (level > 0.25) m.color.setRGB(glow, 0.8 * glow, 0.1 * glow);
      else m.color.setRGB(glow, 0.12 * glow, 0.08 * glow);
    });
    const load = Math.min(1, cargoTotal(bot) / 6);
    pod.current.scale.set(1, 0.4 + load * 0.6, 1);
    // Mining laser from the emitter under the nose to the cell being cut.
    const dp = bot.drillPoint;
    beam.current.visible = spot.current.visible = !!dp && enabled('laser');
    if (dp) {
      const ex = 0.05 * bot.facing, ey = -0.07;
      const dx = dp.x - p.x - ex, dy = dp.y - p.y - ey;
      const len = Math.hypot(dx, dy);
      beam.current.position.set(ex + dx / 2, ey + dy / 2, 0.02);
      beam.current.rotation.set(0, 0, Math.atan2(dy, dx) - Math.PI / 2);
      beam.current.scale.set(0.7 + Math.random() * 0.6, len, 0.7 + Math.random() * 0.6);
      spot.current.position.set(dp.x - p.x, dp.y - p.y, 0.05);
      spot.current.scale.setScalar(0.7 + Math.random() * 0.6);
    }
  });
  return (
    <group ref={root}>
      <group ref={frame} scale={1.3}>
        {/* body shell and sensor eye */}
        <mesh><boxGeometry args={[0.15, 0.06, 0.12]} /><meshStandardMaterial ref={shell} color={hull} roughness={0.62} metalness={0.45} /></mesh>
        <mesh position={[0, 0.035, 0]} material={CLEAN_IRON}><boxGeometry args={[0.1, 0.02, 0.09]} /></mesh>
        <mesh position={[0, 0.002, 0]} material={DRONE_COPPER}><boxGeometry args={[0.153, 0.012, 0.123]} /></mesh>
        {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => <mesh key={`${sx}${sz}`} position={[sx * 0.072, 0.024, sz * 0.058]} material={COG}><sphereGeometry args={[0.005, 6, 4]} /></mesh>))}
        {/* The core under its glass blister, in a copper collar */}
        <mesh position={[0, 0.047, 0]} material={DRONE_COPPER}><cylinderGeometry args={[0.026, 0.028, 0.008, 14]} /></mesh>
        <mesh position={[0, 0.054, 0]} material={core}><sphereGeometry args={[0.011, 10, 8]} /></mesh>
        <mesh position={[0, 0.05, 0]} material={ELECTRO.glass}><sphereGeometry args={[0.022, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2]} /></mesh>
        <mesh position={[0.075, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={COG}><cylinderGeometry args={[0.026, 0.026, 0.02, 12]} /></mesh>
        <mesh position={[0.086, 0, 0]} rotation={[0, Math.PI / 2, 0]}><circleGeometry args={[0.018, 12]} /><meshStandardMaterial color="#111" emissive="#7fd8ff" emissiveIntensity={1.8} /></mesh>
        <mesh position={[-0.05, 0.05, 0]}><sphereGeometry args={[0.012, 8, 6]} /><meshBasicMaterial ref={led} /></mesh>
        {/* crossed arms, motors and rotors */}
        {[0.69, -0.69].map((a) => (
          <mesh key={a} rotation={[0, a, 0]} position={[0, 0.01, 0]} material={CLEAN_IRON}><boxGeometry args={[0.3, 0.014, 0.018]} /></mesh>
        ))}
        {ROTORS.map(([x, z], n) => (
          <group key={n} position={[x, 0.025, z]}>
            <mesh material={COG}><cylinderGeometry args={[0.014, 0.016, 0.03, 8]} /></mesh>
            <group ref={(g) => { rotors.current[n] = g; }} position={[0, 0.02, 0]}>
              <mesh material={COG}><boxGeometry args={[0.12, 0.003, 0.014]} /></mesh>
            </group>
            <mesh position={[0, 0.022, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <circleGeometry args={[0.062, 20]} />
              <meshBasicMaterial ref={(m) => { blurs.current[n] = m; }} color="#d8d4cc" transparent depthWrite={false} side={THREE.DoubleSide} />
            </mesh>
          </group>
        ))}
        {/* battery gauges, one on each flank */}
        {[1, -1].map((side, n) => (
          <group key={side} position={[-0.005, 0.002, side * 0.0615]}>
            <mesh><boxGeometry args={[0.082, 0.024, 0.003]} /><meshStandardMaterial color="#141210" /></mesh>
            <mesh ref={(m) => { gauges.current[n] = m; }} position={[0, 0, side * 0.0022]}><boxGeometry args={[0.07, 0.014, 0.002]} /><meshBasicMaterial /></mesh>
            <mesh position={[0.044, 0, 0]}><boxGeometry args={[0.006, 0.01, 0.003]} /><meshStandardMaterial color="#141210" /></mesh>
          </group>
        ))}
        {/* landing skids */}
        {[-0.05, 0.05].map((z) => (
          <mesh key={z} position={[0, -0.055, z]}><boxGeometry args={[0.13, 0.008, 0.008]} /><meshStandardMaterial color="#2c2b2a" /></mesh>
        ))}
        {/* cargo pod and laser emitter */}
        <mesh ref={pod} position={[-0.01, -0.04, 0]} material={DRONE_COPPER}><boxGeometry args={[0.07, 0.04, 0.06]} /></mesh>
        <mesh position={[0.05, -0.05, 0]} rotation={[0, 0, 0.6]}><cylinderGeometry args={[0.008, 0.012, 0.04, 8]} /><meshStandardMaterial color="#bbb" metalness={0.8} roughness={0.3} /></mesh>
      </group>
      {/* Pure light: additive and kept out of the depth buffer, so ambient occlusion doesn't paint
          dark halos around the beam onto the rock. */}
      <mesh ref={beam} renderOrder={5}><cylinderGeometry args={[0.008, 0.008, 1, 6]} /><meshBasicMaterial color={[4, 1.6, 0.4]} transparent depthWrite={false} blending={THREE.AdditiveBlending} /></mesh>
      <mesh ref={spot} renderOrder={5}><sphereGeometry args={[0.035, 10, 8]} /><meshBasicMaterial color={[5, 2.4, 0.7]} transparent depthWrite={false} blending={THREE.AdditiveBlending} /></mesh>
    </group>
  );
}

/** A handful of lights (from the LightPool) follow the airborne drones so the deep tunnels aren't pitch black. */
function HeadLamps({ game }: { game: Game }) {
  const lights = useRef<(PooledLight | null)[]>([]);
  useFrame(() => {
    const bots = enabled('lamps') ? game.bots.filter((b) => !b.dead && b.state !== 'docked') : [];
    lights.current.forEach((l, n) => {
      if (!l) return;
      const b = bots[n];
      l.intensity = b ? 4 : 0;
      if (b) { const p = b.body.translation(); l.position.set(p.x + b.facing * 0.3, p.y + 0.2, 0.4); }
    });
  });
  return <>{[0, 1, 2, 3, 4, 5].map((n) => <PoolLight key={n} ref={(l) => { lights.current[n] = l; }} color="#ffe2b0" distance={6.5} decay={1.4} intensity={0} />)}</>;
}

function DebrisModel({ debris }: { debris: Debris }) {
  const ref = useRef<THREE.Group>(null!);
  const mesh = useMemo(() => {
    const m = new THREE.InstancedMesh(new THREE.BoxGeometry(CELL, CELL, DEPTH * 0.85), new THREE.MeshStandardMaterial({ roughness: 0.95 }), debris.cells.length);
    const mat = new THREE.Matrix4();
    const color = new THREE.Color();
    debris.cells.forEach((c, n) => {
      mat.makeTranslation(c.x, c.y, (Math.random() - 0.5) * 0.08);
      m.setMatrixAt(n, mat);
      m.setColorAt(n, color.set(DEBRIS_COLORS[c.mat] ?? '#666').multiplyScalar(0.85 + Math.random() * 0.3));
    });
    return m;
  }, [debris]);
  useFrame(() => {
    if (debris.removed) return;
    const p = debris.body.translation();
    const v = debris.body.linvel();
    ref.current.position.set(p.x, p.y, -DEPTH * 0.5);
    ref.current.rotation.set(v.y * 0.02, v.x * 0.03, debris.body.rotation());
  });
  return <group ref={ref}><primitive object={mesh} /></group>;
}

export const Z_STRUT = -DEPTH * 0.72;

/** Small deterministic PRNG, so a strut's lamps land in the same places every time. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Lamp { x: number; y: number; z: number; side: number }
/** Keyed by span, since struts stretch when the rock at their ends is dug away. */
const lampCache = new Map<string, Lamp[]>();

/**
 * Lamps spread up a strut, roughly one per 0.7m, alternating between the two posts with a
 * little random offset so they don't line up.
 */
export function strutLamps(strut: Pick<Strut, 'i' | 'j0' | 'j1'>): Lamp[] {
  const key = `${strut.i}:${strut.j0}:${strut.j1}`;
  const cached = lampCache.get(key);
  if (cached) return cached;
  const rand = seeded(strut.i * 92821 + strut.j0 * 1237 + strut.j1);
  const y0 = strut.j0 * CELL, y1 = (strut.j1 + 1) * CELL, h = y1 - y0;
  const n = Math.max(1, Math.round(h / 0.7));
  const out: Lamp[] = [];
  for (let k = 0; k < n; k++) {
    const side = (k + (rand() < 0.5 ? 0 : 1)) % 2 ? -1 : 1;
    const y = Math.min(y1 - 0.15, Math.max(y0 + 0.15, y0 + ((k + 0.5) / n) * h + (rand() - 0.5) * 0.22));
    out.push({ x: (strut.i + 0.5) * CELL + side * (0.12 + rand() * 0.025), y, z: Z_STRUT + 0.06 + rand() * 0.04, side });
  }
  lampCache.set(key, out);
  return out;
}

const STRUT_MATS = {
  post: new THREE.MeshStandardMaterial({ color: '#5d6670', metalness: 0.7, roughness: 0.45 }),
  brace: new THREE.MeshStandardMaterial({ color: '#7c858e', metalness: 0.7, roughness: 0.4 }),
  plate: new THREE.MeshStandardMaterial({ color: '#4a525a', metalness: 0.6 }),
  iron: new THREE.MeshStandardMaterial({ color: '#2b2725', metalness: 0.7 }),
  rusted: new THREE.MeshStandardMaterial({ color: '#5a3a2c', metalness: 0.4, roughness: 0.8 }),
  brass: new THREE.MeshStandardMaterial({ color: '#c19a4b', metalness: 0.9, roughness: 0.3 }),
};

/**
 * A strut's frame (posts, cross braces, end plates) and its lamps, centred on the strut. Real
 * struts pass nothing and get steel and glowing lamps; the hologram passes one material.
 */
export function StrutBody({ strut, material, flames, broken }: {
  strut: Pick<Strut, 'i' | 'j0' | 'j1'>; material?: THREE.Material; flames?: (THREE.MeshBasicMaterial | null)[]; broken?: boolean;
}) {
  // A dug-out strut looks dead: dark rusty steel, lamps out.
  const m = (own: THREE.Material) => material ?? (broken && own !== STRUT_MATS.brass ? STRUT_MATS.rusted : own);
  const y0 = strut.j0 * CELL, h = (strut.j1 + 1) * CELL - y0;
  const cx = (strut.i + 0.5) * CELL, cy = y0 + h / 2;
  const braces = Math.max(1, Math.floor(h / 0.6));
  const lamps = strutLamps(strut);
  return (
    <>
      <group position={[cx, cy, Z_STRUT]}>
        {[-0.07, 0.07].map((dx) => <mesh key={dx} position={[dx, 0, 0]} material={m(STRUT_MATS.post)}><boxGeometry args={[0.05, h, 0.1]} /></mesh>)}
        {Array.from({ length: braces }, (_, n) => (
          <mesh key={n} position={[0, -h / 2 + (n + 0.5) * (h / braces), 0]} rotation={[0, 0, n % 2 ? 0.9 : -0.9]} material={m(STRUT_MATS.brace)}>
            <boxGeometry args={[0.03, 0.2, 0.04]} />
          </mesh>
        ))}
        {[1, -1].map((s) => <mesh key={s} position={[0, s * (h / 2 - 0.03), 0]} material={m(STRUT_MATS.plate)}><boxGeometry args={[0.3, 0.06, 0.3]} /></mesh>)}
      </group>
      {lamps.map((l, n) => (
        <group key={n} position={[l.x, l.y, l.z]}>
          <mesh position={[-l.side * 0.03, 0.035, -0.02]} rotation={[0, 0, Math.PI / 2]} material={m(STRUT_MATS.iron)}><cylinderGeometry args={[0.005, 0.005, 0.06, 4]} /></mesh>
          <mesh position={[0, 0.035, 0]} material={m(STRUT_MATS.brass)}><coneGeometry args={[0.022, 0.02, 8]} /></mesh>
          {material
            ? <mesh material={material}><cylinderGeometry args={[0.014, 0.014, 0.05, 8]} /></mesh>
            : <mesh><cylinderGeometry args={[0.014, 0.014, 0.05, 8]} /><meshBasicMaterial ref={(f) => { if (flames) flames[n] = f; }} /></mesh>}
          <mesh position={[0, -0.03, 0]} material={m(STRUT_MATS.brass)}><cylinderGeometry args={[0.018, 0.015, 0.01, 8]} /></mesh>
        </group>
      ))}
    </>
  );
}

/**
 * Lights (from the LightPool) for the strut lamps nearest the middle of the view. Every lamp
 * glows, but only a handful cast light, so building lots of struts doesn't multiply the cost. A light
 * stays with its lamp while it fades out, and fades in at its next lamp, so lamps never snap dark
 * as the camera moves.
 */
const STRUT_LIGHTS = 10;
function StrutLamps({ game }: { game: Game }) {
  const lights = useRef<(PooledLight | null)[]>([]);
  const slots = useRef(Array.from({ length: STRUT_LIGHTS }, () => ({ key: null as string | null, level: 0, x: 0, y: 0, z: 0 })));
  useFrame(({ clock }, dt) => {
    const v = game.view;
    const nearest = game.struts.filter((s) => !s.broken)
      .flatMap((s) => strutLamps(s).map((p, n) => ({ p, key: `${s.id}:${s.j0}:${s.j1}:${n}` })))
      .sort((a, b) => Math.hypot(a.p.x - v.x, a.p.y - v.y) - Math.hypot(b.p.x - v.x, b.p.y - v.y))
      .slice(0, STRUT_LIGHTS);
    const wanted = new Map(nearest.map((l) => [l.key, l.p]));
    const rate = dt * 2.5;
    for (const slot of slots.current) {
      if (!slot.key) continue;
      if (wanted.has(slot.key)) { slot.level = Math.min(1, slot.level + rate); wanted.delete(slot.key); }
      else if ((slot.level -= rate) <= 0) { slot.level = 0; slot.key = null; }
    }
    for (const [key, p] of wanted) {
      const free = slots.current.find((sl) => !sl.key);
      if (!free) break;
      Object.assign(free, { key, level: 0, x: p.x, y: p.y, z: p.z + 0.2 });
    }
    lights.current.forEach((l, n) => {
      if (!l) return;
      const slot = slots.current[n];
      l.intensity = 0.9 * slot.level * (0.85 + Math.sin(clock.elapsedTime * 11 + n * 2.3) * 0.08);
      l.position.set(slot.x, slot.y, slot.z);
    });
  });
  return <>{Array.from({ length: STRUT_LIGHTS }, (_, n) => <PoolLight key={n} ref={(l) => { lights.current[n] = l; }} color="#ffb46b" distance={3} decay={1.4} intensity={0} />)}</>;
}

/**
 * A grout plinth: a square frustum one unit tall, wide (0.38) where it meets the rock and as wide
 * as the plate (0.28) where it meets the steel. Origin at the plate end; +y runs into the rock.
 */
const groutGeometry = (() => {
  const g = new THREE.CylinderGeometry(0.27, 0.2, 1, 4, 1);
  g.rotateY(Math.PI / 4);
  g.translate(0, 0.5, 0);
  g.computeVertexNormals();
  return g;
})();

/**
 * How far from a plate edge at height `y` the rock surface is, looking `dir` (-1 down, +1 up),
 * across the plate's width. The surface is the terrain's density isoline, which can sit well
 * past the cell boundary the plate rests on once the rock there has been partly dug.
 */
function surfaceGap(game: Game, x: number, y: number, dir: number) {
  let gap = 0;
  for (const dx of [-0.12, 0, 0.12]) {
    let d = 0;
    while (d < 1.2 && game.terrain.sample(x + dx, y + dir * d) <= ISO) d += 0.02;
    gap = Math.max(gap, d);
  }
  return gap;
}

/**
 * Grout poured between a strut's plates and the surfaces they bear on, like the base of a steel
 * column, so the plates never hang in the air over an uneven or partly dug floor or ceiling.
 * Re-measured as the rock changes.
 */
function StrutFootings({ strut, game }: { strut: Strut; game: Game }) {
  const refs = [useRef<THREE.Mesh>(null!), useRef<THREE.Mesh>(null!)];
  const x = (strut.i + 0.5) * CELL;
  const ends = useMemo(() => [
    { y: strut.j0 * CELL, dir: -1 },
    { y: (strut.j1 + 1) * CELL, dir: 1 },
  ], [strut]);
  const next = useRef(0);
  useFrame(({ clock }) => {
    if (clock.elapsedTime < next.current) return;
    next.current = clock.elapsedTime + 0.5;
    ends.forEach((e, n) => {
      // Run the grout a little into the rock, with a minimum height so it always reads as a base.
      const h = surfaceGap(game, x, e.y, e.dir) + 0.1;
      const mesh = refs[n].current;
      mesh.scale.set(1, h, 1);
      mesh.rotation.x = e.dir < 0 ? Math.PI : 0;
      mesh.position.set(x, e.y, Z_STRUT);
    });
  });
  return <>{ends.map((e, n) => <mesh key={n} ref={refs[n]} geometry={groutGeometry} material={groutMaterial()} />)}</>;
}

function StrutModel({ strut, game }: { strut: Strut; game: Game }) {
  const flames = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const phase = useMemo(() => Math.random() * 10, []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime + phase;
    flames.current.forEach((f, n) => {
      if (!f) return;
      const k = strut.broken ? 0.03 : 0.8 + Math.sin(t * 11 + n * 1.9) * 0.08 + Math.sin(t * 23 + n) * 0.06 + (Math.random() - 0.5) * 0.06;
      f.color.setRGB(3 * k, 1.5 * k, 0.4 * k);
    });
  });
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'strut', strut.id);
  return (
    <group ref={pick}>
      <StrutBody strut={strut} flames={flames.current} broken={strut.broken} />
      {/* A dug-out strut no longer bears on the rock, so it has no grout base. */}
      {!strut.broken && <StrutFootings strut={strut} game={game} />}
    </group>
  );
}

/**
 * A riveted band round an upright tank or furnace, in the base's matte brass: `r` round the
 * axis at (`x`, `z`), with a row of rivet heads round its front.
 */
function VBand({ x = 0, y, z = 0, r, material }: { x?: number; y: number; z?: number; r: number; material?: THREE.Material }) {
  return (
    <>
      <mesh position={[x, y, z]} rotation={[Math.PI / 2, 0, 0]} material={material ?? COG}><torusGeometry args={[r + 0.006, 0.016, 8, 36]} /></mesh>
      {!material && Array.from({ length: 11 }, (_, n) => {
        const a = (n / 10) * Math.PI;
        return <mesh key={n} position={[x + Math.cos(a) * (r + 0.02), y, z + Math.sin(a) * (r + 0.02)]} material={ELECTRO.brass}><sphereGeometry args={[0.0065, 6, 4]} /></mesh>;
      })}
    </>
  );
}

/** How long a wing takes to unfold from the base's side (s). */
const UNFOLD = 1.4;

/**
 * Unfolding from the base's side: a wing that went up at `since` slides out from behind the base
 * (which is `toward` the wing's -x or +x, by -1 or 1) and opens out, overshooting a little as it
 * locks into place. Returns the ref for the group to move.
 */
function useUnfold(game: Game, since: number, x: number, toward: number) {
  const ref = useRef<THREE.Group>(null!);
  useFrame(() => {
    const f = Math.min(1, Math.max(0, (game.time - since) / UNFOLD));
    const e = f >= 1 ? 1 : 1 + 2.7 * (f - 1) ** 3 + 1.7 * (f - 1) ** 2;
    ref.current.position.x = x + toward * (1 - Math.min(1, e)) * 0.9;
    ref.current.scale.set(0.15 + 0.85 * e, Math.min(1, 0.6 + 0.4 * e), 1);
  });
  return ref;
}

const SMELTER_MATS = {
  brick: brickMaterial(),
  body: rustMaterial('#4a4038', 0.55),
  dark: rustMaterial('#2c2724', 0.35),
  brass: COG,
  leather: new THREE.MeshStandardMaterial({ color: '#4a2f1c', roughness: 0.9 }),
  wood: new THREE.MeshStandardMaterial({ color: '#5a3b22', roughness: 0.85 }),
  ore: new THREE.MeshStandardMaterial({ color: '#a5602f', roughness: 0.8 }),
};

/** Moving and glowing parts of a smelter, animated by SmelterModel. */
interface SmelterParts {
  mouth: Ref<THREE.MeshBasicMaterial>;
  bellows: Ref<THREE.Group>;
  stream: Ref<THREE.Mesh>;
  ingot: Ref<THREE.MeshBasicMaterial>;
  ore: Ref<THREE.Group>;
  light: Ref<PooledLight>;
}

/**
 * A small crucible furnace on a firebrick hearth, on a deck hung off the cavern wall like the base
 * (see WallMount), its chimney strapped back to the wall: rusty iron body with a domed top,
 * a fire door, an ore hopper feeding it from the right, hand bellows on the left, and a spout
 * pouring into an ingot mould. Origin at its base. Real smelters pass `parts` to animate; the
 * placement hologram passes one `material` for everything.
 */
export function SmelterBody({ material, parts }: { material?: THREE.Material; parts?: SmelterParts }) {
  const m = (own: THREE.Material) => material ?? own;
  const glow = (ref: Ref<THREE.MeshBasicMaterial> | undefined) => (material ? undefined : <meshBasicMaterial ref={ref} />);
  return (
    <>
      <WallMount z={Z_ACTORS} width={1.0} height={1.55} deckWidth={0.96} deckTop={0.1} front={0.3} material={material} />
      <mesh position={[0, 0.13, 0]} material={m(SMELTER_MATS.brick)}><boxGeometry args={[0.92, 0.06, 0.6]} /></mesh>
      <mesh position={[-0.12, 1.05, (wallZ(Z_ACTORS) - 0.04) / 2]} material={m(SMELTER_MATS.dark)}><boxGeometry args={[0.03, 0.03, -wallZ(Z_ACTORS) - 0.08]} /></mesh>
      {/* Furnace body, bands, dome and chimney */}
      <mesh position={[-0.1, 0.41, 0]} material={m(SMELTER_MATS.body)}><cylinderGeometry args={[0.27, 0.29, 0.5, 20]} /></mesh>
      {[0.22, 0.6].map((y) => <VBand key={y} x={-0.1} y={y} r={0.285} material={material} />)}
      {/* In the base's style: a pair of nixies on the hearth turning over hex, a trace up to a
          gauge on a stalk, and a small quantum port in the dome — the core that lights the fire.
          Finials on the hearth's back corners, scrolls on its front ones, and now and then a
          spark running round a band. */}
      {material ? [0.33, 0.4].map((x) => <VacuumTube key={x} height={0.08} position={[x, 0.16, 0.22]} material={material} />) : (
        <>
          <NixieRow position={[0.365, 0.16, 0.22]} count={2} scale={0.9} />
          <Circuit paths={[[[0.33, 0.2, 0.265], [0.24, 0.24, 0.26], [0.17, 0.4, 0.18]]]} />
          <LiveGauge position={[0.12, 0.47, 0.26]} size={0.75} cracked />
          <mesh position={[0.12, 0.47, 0.215]} rotation={[Math.PI / 2, 0, 0]} material={SMELTER_MATS.dark}><cylinderGeometry args={[0.01, 0.013, 0.07, 8]} /></mesh>
          <QuantumPort position={[-0.1, 0.74, 0.245]} rotation={[-0.32, 0, 0]} r={0.05} />
        </>
      )}
      {[-0.4, 0.4].map((x) => <Finial key={x} height={0.08} position={[x, 0.16, -0.24]} material={material} />)}
      {[-1, 1].map((sx) => <Scroll key={`s${sx}`} size={0.025} flip={sx > 0} position={[sx * 0.42, 0.13, 0.305]} material={material} />)}
      {!material && <SurfaceSparks paths={[0.22, 0.6].map((y) => arcPath([-0.1, y, 0], 0.3, 0, Math.PI, 'xz', 16))} />}
      <mesh position={[-0.1, 0.66, 0]} material={m(SMELTER_MATS.body)}><sphereGeometry args={[0.27, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2]} /></mesh>
      <mesh position={[-0.12, 1.0, -0.04]} rotation={[0, 0, 0.05]} material={m(SMELTER_MATS.dark)}><cylinderGeometry args={[0.05, 0.065, 0.5, 10]} /></mesh>
      <mesh position={[-0.13, 1.27, -0.04]} material={m(SMELTER_MATS.dark)}><coneGeometry args={[0.1, 0.07, 10]} /></mesh>
      {/* Fire door */}
      <mesh position={[-0.1, 0.36, 0.27]} material={m(SMELTER_MATS.brass)}><torusGeometry args={[0.095, 0.018, 8, 20]} /></mesh>
      <mesh position={[-0.1, 0.36, 0.272]} material={material}><circleGeometry args={[0.085, 18]} />{glow(parts?.mouth)}</mesh>
      {/* Ore hopper on legs, with a chute into the furnace */}
      <mesh position={[0.29, 0.8, -0.02]} material={m(SMELTER_MATS.body)}><cylinderGeometry args={[0.15, 0.06, 0.22, 12, 1, true]} /></mesh>
      {[0.22, 0.36].map((x) => <mesh key={x} position={[x, 0.42, -0.02]} material={m(SMELTER_MATS.dark)}><cylinderGeometry args={[0.012, 0.012, 0.52, 6]} /></mesh>)}
      <mesh position={[0.15, 0.66, -0.02]} rotation={[0, 0, 1.0]} material={m(SMELTER_MATS.dark)}><cylinderGeometry args={[0.025, 0.025, 0.22, 8]} /></mesh>
      <group ref={parts?.ore} position={[0.29, 0.86, -0.02]}>
        {[[-0.05, 0], [0.04, 0.03], [0, -0.04]].map(([x, z], n) => <mesh key={n} position={[x, 0, z]} material={m(SMELTER_MATS.ore)}><dodecahedronGeometry args={[0.04]} /></mesh>)}
      </group>
      {/* Bellows: two boards and a leather bag, hinged at the back, blowing into the furnace */}
      <group position={[-0.47, 0.3, 0.06]}>
        <mesh position={[0.08, -0.015, 0]} material={m(SMELTER_MATS.wood)}><boxGeometry args={[0.18, 0.02, 0.15]} /></mesh>
        <group ref={parts?.bellows}>
          <mesh position={[0.08, 0.015, 0]} material={m(SMELTER_MATS.wood)}><boxGeometry args={[0.18, 0.02, 0.15]} /></mesh>
        </group>
        <mesh position={[0.07, 0, 0]} scale={[1, 0.6, 1]} material={m(SMELTER_MATS.leather)}><sphereGeometry args={[0.075, 10, 6]} /></mesh>
        <mesh position={[0.2, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={m(SMELTER_MATS.brass)}><cylinderGeometry args={[0.012, 0.02, 0.08, 8]} /></mesh>
      </group>
      {/* Spout, molten stream and the ingot mould on a little stand */}
      <mesh position={[0.21, 0.29, 0.06]} rotation={[0, 0, -0.35]} material={m(SMELTER_MATS.dark)}><boxGeometry args={[0.16, 0.03, 0.05]} /></mesh>
      <mesh ref={parts?.stream} position={[0.29, 0.235, 0.06]} material={material}><cylinderGeometry args={[0.008, 0.012, 0.07, 6]} />{material ? null : <meshBasicMaterial color={[4, 1.8, 0.4]} />}</mesh>
      <mesh position={[0.31, 0.18, 0.06]} material={m(SMELTER_MATS.dark)}><boxGeometry args={[0.2, 0.04, 0.15]} /></mesh>
      <mesh position={[0.31, 0.202, 0.06]} material={material}><boxGeometry args={[0.15, 0.008, 0.1]} />{glow(parts?.ingot)}</mesh>
      {!material && <PoolLight ref={parts?.light} position={[-0.1, 0.4, 0.5]} color="#ff8a3a" distance={3} decay={1.5} intensity={0} />}
    </>
  );
}

/**
 * Animates a smelter while it works: the fire door flickers, the bellows pump, the chimney
 * smokes, the hopper shows ore, and near the end of each batch molten copper pours into the mould,
 * where the new ingot glows and then cools.
 */
function SmelterModel({ smelter, game }: { smelter: Smelter; game: Game }) {
  const parts = {
    mouth: useRef<THREE.MeshBasicMaterial>(null!), bellows: useRef<THREE.Group>(null!), stream: useRef<THREE.Mesh>(null!),
    ingot: useRef<THREE.MeshBasicMaterial>(null!), ore: useRef<THREE.Group>(null!), light: useRef<PooledLight>(null!),
  };
  const smoke = useRef(0);
  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime, active = smelter.crafting;
    const f = smelter.smeltTimer / RECIPES[smelter.recipe].time;
    const heat = active ? 1 : Math.max(0, (smelter.hotUntil - game.time) / 1.5) * 0.6;
    const flick = 0.85 + Math.sin(t * 17) * 0.08 + Math.random() * 0.12;
    parts.mouth.current.color.setRGB(0.3 + 3 * heat * flick, 0.08 + 1.2 * heat * flick, 0.02 + 0.25 * heat);
    parts.light.current.intensity = 2.2 * heat * flick;
    parts.bellows.current.rotation.z = active ? 0.06 + 0.22 * (0.5 + 0.5 * Math.sin(t * 7)) : 0.05;
    // Pour in the last quarter of a batch; the ingot glows as it fills, then cools.
    const pouring = active && f > 0.7 && f < 0.97;
    parts.stream.current.visible = pouring;
    parts.stream.current.scale.set(0.8 + Math.random() * 0.4, 1, 0.8 + Math.random() * 0.4);
    const ingotHeat = active ? Math.max(0, (f - 0.7) / 0.3) : Math.max(0, (smelter.hotUntil - game.time) / 1.5);
    parts.ingot.current.color.setRGB(0.08 + 3.5 * ingotHeat, 0.05 + 1.4 * ingotHeat, 0.03 + 0.3 * ingotHeat);
    parts.ore.current.visible = game.resources.ore >= 1 || active;
    smoke.current -= dt;
    if (active && smoke.current <= 0 && game.gpu) {
      smoke.current = 0.5 + Math.random() * 0.4;
      game.gpu.burst(smelter.x - 0.13, smelter.y + 1.32, 4, ParticleKind.Steam, 0.4, 0.03);
      if (Math.random() < 0.4) game.gpu.burst(smelter.x - 0.1, smelter.y + 0.36, 4, ParticleKind.Spark, 1.2, 0.04);
    }
  });
  // It unfolds from the base on its right.
  const unfold = useUnfold(game, smelter.since, smelter.x, 1);
  return (
    <group ref={unfold} position={[smelter.x, smelter.y, Z_ACTORS]}>
      <SmelterBody parts={parts} />
    </group>
  );
}

/** Carl: an obsolete Roomba-style predecessor, broken down in his alcove. */
function Carl({ game }: { game: Game }) {
  const led = useRef<THREE.MeshBasicMaterial>(null!);
  const c = game.layout.carl;
  useFrame(({ clock }) => { led.current.color.setRGB(Math.sin(clock.elapsedTime * 1.5) > 0.7 ? 3 : 0.2, 0, 0); });
  return (
    <group position={[c.x, c.y + 0.06, -DEPTH * 0.5]} rotation={[0.25, 0, 0.18]}>
      <mesh><cylinderGeometry args={[0.22, 0.22, 0.09, 20]} /><meshStandardMaterial color="#5a5e63" metalness={0.5} roughness={0.5} /></mesh>
      <mesh position={[0.08, 0.05, 0.08]}><sphereGeometry args={[0.025]} /><meshBasicMaterial ref={led} /></mesh>
    </group>
  );
}

const OUTPOST_MATS = {
  tank: rustMaterial('#4a4440', 0.45),
  frame: rustMaterial('#2c2724', 0.35),
  iron: rustMaterial('#3a332e', 0.55),
  brass: COG,
};

/**
 * An outpost: a rusty pressure tank on a wall bracket with a wall-hung deck above it, two brass
 * landing pads, a stack and a beacon. Origin at its base, centred. Real outposts pass `rings`/`beacon` to light;
 * the placement hologram passes one `material`.
 */
export function OutpostBody({ material, rings, beacon }: { material?: THREE.Material; rings?: Ref<THREE.Group>; beacon?: Ref<THREE.MeshBasicMaterial> }) {
  const m = (own: THREE.Material) => material ?? own;
  const z = -DEPTH + 0.5;
  const deckY = OUTPOST.height;
  return (
    <>
      {/* Hung off the cavern wall (see WallMount): a plate carrying the pad deck on gussets, and a
          bracket shelf below it that the tank stands on */}
      <WallMount z={0} width={OUTPOST.width - 0.1} height={1.65} deckWidth={1.6} deckTop={deckY} front={Z_ACTORS + 0.18} material={material} />
      <WallMount z={0} width={0.8} height={0.1} plate={false} deckWidth={0.72} deckTop={0.11} front={z + 0.3} material={material} />
      {/* The tank stops short of the deck: its domed top clears the deck's underside */}
      <mesh position={[0, 0.33, z]} material={m(OUTPOST_MATS.tank)}><cylinderGeometry args={[0.28, 0.28, 0.44, 18]} /></mesh>
      <mesh position={[0, 0.55, z]} scale={[1, 0.8, 1]} material={m(OUTPOST_MATS.tank)}><sphereGeometry args={[0.28, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2]} /></mesh>
      {[0.2, 0.5].map((y) => <VBand key={y} y={y} z={z} r={0.285} material={material} />)}
      {/* Its own quantum core behind a port in the tank, a gauge on a stalk, and a trace from
          the core up to the pad deck */}
      {!material && (
        <>
          <QuantumPort position={[0, 0.35, z + 0.285]} r={0.085} />
          <LiveGauge position={[0.23, 0.36, z + 0.24]} size={0.65} />
          <mesh position={[0.23, 0.36, z + 0.205]} rotation={[Math.PI / 2, 0, 0]} material={OUTPOST_MATS.frame}><cylinderGeometry args={[0.009, 0.012, 0.06, 8]} /></mesh>
          <Circuit paths={[[[-0.1, 0.44, z + 0.27], [-0.2, 0.6, z + 0.2], [-0.42, 0.78, z + 0.35]]]} />
        </>
      )}
      {/* The two pads on the deck */}
      {[-0.35, 0.35].map((x) => (
        <mesh key={x} position={[x, deckY + 0.012, Z_ACTORS]} material={m(OUTPOST_MATS.brass)}><cylinderGeometry args={[0.17, 0.17, 0.025, 24]} /></mesh>
      ))}
      <group ref={rings}>
        {[-0.35, 0.35].map((x) => (
          <mesh key={x} position={[x, deckY + 0.03, Z_ACTORS]} rotation={[Math.PI / 2, 0, 0]} material={material}>
            <torusGeometry args={[0.15, 0.012, 6, 24]} />{material ? null : <meshBasicMaterial color="black" />}
          </mesh>
        ))}
      </group>
      {/* A turned railing along the back of the deck, with finials at its ends */}
      {Array.from({ length: 13 }, (_, n) => (
        <mesh key={`b${n}`} position={[-0.6 + n * 0.1, deckY + 0.06, z - 0.29]} material={m(OUTPOST_MATS.brass)}><cylinderGeometry args={[0.008, 0.011, 0.1, 6]} /></mesh>
      ))}
      <mesh position={[0, deckY + 0.115, z - 0.29]} rotation={[0, 0, Math.PI / 2]} material={m(OUTPOST_MATS.brass)}><cylinderGeometry args={[0.012, 0.012, 1.24, 8]} /></mesh>
      {[-0.62, 0.62].map((x) => <Finial key={x} height={0.07} position={[x, deckY + 0.115, z - 0.29]} material={material} />)}
      {!material && <SurfaceSparks paths={[0.2, 0.5].map((y) => arcPath([0, y, z], 0.3, 0, Math.PI, 'xz', 16))} />}
      {/* Stack and beacon */}
      <mesh position={[0.7, deckY + 0.3, z - 0.2]} rotation={[0, 0, 0.04]} material={m(OUTPOST_MATS.frame)}><cylinderGeometry args={[0.05, 0.06, 0.6, 10]} /></mesh>
      <mesh position={[-0.7, deckY + 0.25, z - 0.2]} material={m(OUTPOST_MATS.frame)}><cylinderGeometry args={[0.012, 0.016, 0.5, 6]} /></mesh>
      <mesh position={[-0.7, deckY + 0.52, z - 0.2]} material={material}><sphereGeometry args={[0.035, 10, 8]} />{material ? null : <meshBasicMaterial ref={beacon} />}</mesh>
    </>
  );
}

/** A built outpost: pad rings show docked (green) or out (amber) drones; the beacon blinks. */
function OutpostModel({ base, game }: { base: BaseSite; game: Game }) {
  const rings = useRef<THREE.Group>(null!);
  const beacon = useRef<THREE.MeshBasicMaterial>(null!);
  const light = useRef<PooledLight>(null!);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const on = Math.sin(t * 3) > 0.5;
    beacon.current.color.setRGB(on ? 3 : 0.3, on ? 1.4 : 0.1, 0);
    light.current.intensity = 1.8 * (0.9 + Math.sin(t * 11) * 0.05);
    rings.current.children.forEach((c, n) => {
      const bot = game.bots.find((b) => !b.dead && b.pad === `${base.id}:${n}`);
      const mat = (c as THREE.Mesh).material as THREE.MeshBasicMaterial;
      if (bot?.state === 'docked') mat.color.setRGB(0.3, 2.2, 0.6);
      else if (bot) mat.color.setRGB(Math.sin(t * 3 + n) > 0 ? 2.4 : 0.3, Math.sin(t * 3 + n) > 0 ? 1.2 : 0.15, 0);
      else mat.color.setRGB(0.12, 0.07, 0.05);
    });
  });
  return (
    <group position={[base.x, base.y, 0]}>
      <OutpostBody rings={rings} beacon={beacon} />
      <PoolLight ref={light} position={[0, 1.4, 0.4]} color="#ffcf99" distance={6} decay={1.4} />
    </group>
  );
}

const GIRDER_MATS = {
  steel: rustMaterial('#4c4a48', 0.35),
  rivet: new THREE.MeshStandardMaterial({ color: '#8a7a5a', metalness: 0.7, roughness: 0.45 }),
};

/**
 * A riveted steel girder `length` long, one cell deep top to bottom and running from the cutaway
 * face back to just in front of the struts (GIRDER.depth): a deck plate on top, a bottom chord, and a lattice of braces on the front and back
 * faces. Origin at its centre on the cutaway face; placement holograms pass one `material`.
 */
export function GirderBody({ length, material }: { length: number; material?: THREE.Material }) {
  const m = (own: THREE.Material) => material ?? own;
  const bays = Math.max(1, Math.round(length / 0.25)), bay = length / bays;
  const h = CELL * 0.72, angle = Math.atan2(h, bay), diag = Math.hypot(h, bay);
  const DEPTH = GIRDER.depth, z = -DEPTH / 2;
  return (
    <>
      <mesh position={[0, CELL * 0.4, z]} material={m(GIRDER_MATS.steel)}><boxGeometry args={[length, 0.05, DEPTH]} /></mesh>
      <mesh position={[0, -CELL * 0.42, z]} material={m(GIRDER_MATS.steel)}><boxGeometry args={[length, 0.035, DEPTH * 0.96]} /></mesh>
      {[-0.03, -DEPTH + 0.03].map((fz) => (
        <group key={fz} position={[0, 0, fz]}>
          {Array.from({ length: bays }, (_, n) => (
            <mesh key={n} position={[-length / 2 + (n + 0.5) * bay, 0, 0]} rotation={[0, 0, n % 2 ? -angle : angle]} material={m(GIRDER_MATS.steel)}>
              <boxGeometry args={[diag, 0.022, 0.02]} />
            </mesh>
          ))}
          {Array.from({ length: bays + 1 }, (_, n) => (
            <mesh key={`v${n}`} position={[-length / 2 + n * bay, 0, 0]} material={m(GIRDER_MATS.steel)}><boxGeometry args={[0.025, h + 0.04, 0.025]} /></mesh>
          ))}
        </group>
      ))}
      {Array.from({ length: bays * 2 }, (_, n) => (
        <mesh key={`r${n}`} position={[-length / 2 + (n + 0.5) * (bay / 2), CELL * 0.4, 0.002]} rotation={[Math.PI / 2, 0, 0]} material={m(GIRDER_MATS.rivet)}>
          <cylinderGeometry args={[0.011, 0.011, 0.012, 6]} />
        </mesh>
      ))}
    </>
  );
}

/**
 * A ramp: built like the depot's ramps (see rampTruss), a pair of ribbed, brass-edged track plates
 * on trusses, one under each line of wheels, on a hinge pin across the lane; the deck's top is
 * flush with the hinge line (the floor it's set on), swung up or down by `angle`. Origin at the
 * hinge.
 */
export function RampBody({ length, angle, dir, anchored = false, material }: { length: number; angle: number; dir: 1 | -1; anchored?: boolean; material?: THREE.Material }) {
  const m = (own: THREE.Material) => material ?? own;
  const geo = useMemo(() => rampTruss(length, 0, 0, -RAMP.depth), [length]);
  useEffect(() => () => { geo.plate.dispose(); geo.web.dispose(); geo.trim.dispose(); }, [geo]);
  return (
    <>
      <group rotation={[0, 0, dir > 0 ? angle : -angle]}>
        <group scale={[dir, 1, 1]}>
          <mesh geometry={geo.plate} material={m(DEPOT_MATS.iron)} />
          <mesh geometry={geo.web} material={m(DEPOT_MATS.frame)} />
          <mesh geometry={geo.trim} material={m(DEPOT_MATS.brass)} />
        </group>
        <mesh position={[0, -0.03, Z_LANE]} rotation={[Math.PI / 2, 0, 0]} material={m(DEPOT_MATS.brass)}>
          <cylinderGeometry args={[0.03, 0.03, 0.62, 12]} />
        </mesh>
      </group>
      {anchored && <mesh geometry={rampAnchorGeometry(dir)} material={m(groutMaterial())} />}
    </>
  );
}

/**
 * A ramp's concrete anchor (RAMP_ANCHOR in tech.ts): its outline, the same as its collider's,
 * run back through the whole depth of the cave from just behind the cutaway face, in the struts'
 * grout. One per direction, shared by every ramp.
 */
const anchorGeometries = new Map<number, THREE.BufferGeometry>();
function rampAnchorGeometry(dir: 1 | -1) {
  let g = anchorGeometries.get(dir);
  if (!g) {
    const pts = rampAnchorOutline(dir).map(([x, y]) => new THREE.Vector2(x, y));
    // ExtrudeGeometry wants the outline counter-clockwise; mirroring it for a left-hand ramp flips it.
    if (THREE.ShapeUtils.isClockWise(pts)) pts.reverse();
    g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: DEPTH - 0.01, bevelEnabled: false });
    // Drawn a centimetre proud of the floor (the collider is flush), so its top doesn't flicker
    // against the terrain's surface where they'd coincide.
    g.translate(0, 0.01, -DEPTH);
    anchorGeometries.set(dir, g);
  }
  return g;
}

function RampModel({ ramp }: { ramp: Ramp }) {
  const [angle, setAngle] = useState(ramp.angle);
  // Redrawn only while it swings.
  useFrame(() => { if (Math.abs(ramp.angle - angle) > 1e-4) setAngle(ramp.angle); });
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'ramp', ramp.id);
  return (
    <group ref={pick} position={[ramp.hx, ramp.hy, 0]}>
      <RampBody length={ramp.len} angle={angle} dir={ramp.dir} anchored={!!ramp.anchor} />
      {/* The hinge's knuckles, bolted to the floor (or the anchor's top) at each track. */}
      {RAMP.tracks.map((z) => (
        <mesh key={z} position={[-ramp.dir * 0.05, 0, z]} material={DEPOT_MATS.iron}><boxGeometry args={[0.12, 0.024, RAMP.width + 0.04]} /></mesh>
      ))}
    </group>
  );
}

function GirderModel({ girder, game }: { girder: Girder; game: Game }) {
  const length = (girder.i1 - girder.i0 + 1) * CELL;
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'girder', girder.id);
  return (
    <>
      <group ref={pick} position={[girder.i0 * CELL + length / 2, (girder.j + 0.5) * CELL, 0]}>
        <GirderBody length={length} />
      </group>
      <GirderEnds girder={girder} game={game} />
    </>
  );
}

/** A straight round bar from a to b (world units), `r` thick. */
function Rod({ a, b, r, material }: { a: [number, number, number]; b: [number, number, number]; r: number; material: THREE.Material }) {
  const { pos, quat, len } = useMemo(() => {
    const va = new THREE.Vector3(...a), vb = new THREE.Vector3(...b), d = vb.clone().sub(va);
    return { pos: va.add(vb).multiplyScalar(0.5), len: d.length(), quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()) };
  }, [...a, ...b]);
  return <mesh position={pos} quaternion={quat} material={material}><cylinderGeometry args={[r, r, len, 6]} /></mesh>;
}

/**
 * How a girder's ends are fixed, as the game says what holds each (`girderHold`), re-measured as
 * the rock changes. On rock: a grout pad like a ramp's anchor, poured from the end to the rock
 * beside it (or under or over it), through the girder's whole depth, with an iron bearing plate
 * against the steel. On a strut: the girder runs in front of it (GIRDER.depth), so a reinforced
 * arm reaches back from the girder to a collar bolted round the strut's posts, with knee braces
 * down to the girder's bottom chord. Against another girder or a building, nothing extra.
 */
function GirderEnds({ girder, game }: { girder: Girder; game: Game }) {
  const [key, setKey] = useState('');
  const next = useRef(0);
  useFrame(({ clock }) => {
    if (clock.elapsedTime < next.current) return;
    next.current = clock.elapsedTime + 0.5;
    const t = game.terrain, gy = (girder.j + 0.5) * CELL;
    const ends = ([[girder.i0, -1], [girder.i1, 1]] as const).map(([i, out]) => {
      const hold = game.girderHold(i, girder.j, out), ex = (out > 0 ? i + 1 : i) * CELL;
      // How far the rock surface is from the steel, looking the way the pad is poured.
      const gap = (x: number, y: number, dx: number, dy: number) => { let d = 0; while (d < 0.6 && t.sample(x + dx * d, y + dy * d) <= ISO) d += 0.01; return +d.toFixed(2); };
      if (hold.kind === 'side') return { ...hold, out, ex, gap: Math.max(gap(ex, gy + CELL * 0.3, out, 0), gap(ex, gy - CELL * 0.3, out, 0)) };
      if (hold.kind === 'under' || hold.kind === 'over') {
        const s = hold.kind === 'under' ? -1 : 1, x = ex - out * CELL * 0.5;
        return { ...hold, out, ex, gap: gap(x, gy + s * CELL * 0.45, 0, s) };
      }
      return { ...hold, out, ex, gap: 0 };
    });
    const k = JSON.stringify(ends);
    if (k !== key) setKey(k);
  });
  if (!key) return null;
  const gy = (girder.j + 0.5) * CELL, D = GIRDER.depth, zMid = -D / 2 - 0.01, grout = groutMaterial(), steel = GIRDER_MATS.steel, rivet = GIRDER_MATS.rivet;
  const ends = JSON.parse(key) as ({ kind: string; i?: number; out: number; ex: number; gap: number })[];
  return (
    <>
      {ends.map((e, n) => {
        if (e.kind === 'side') {
          // Poured a little into the rock, so it never stops short of an uneven face.
          const w = e.gap + 0.08;
          return (
            <group key={n}>
              <mesh position={[e.ex + e.out * w / 2, gy, zMid]} material={grout}><boxGeometry args={[w, CELL * 1.15, D + 0.02]} /></mesh>
              <mesh position={[e.ex + e.out * 0.012, gy, zMid]} material={steel}><boxGeometry args={[0.024, CELL * 0.98, D - 0.02]} /></mesh>
            </group>
          );
        }
        if (e.kind === 'under' || e.kind === 'over') {
          const s = e.kind === 'under' ? -1 : 1, h = e.gap + 0.08, y = gy + s * (CELL * 0.45 + h / 2);
          return (
            <group key={n}>
              <mesh position={[e.ex - e.out * CELL * 0.5, y, zMid]} material={grout}><boxGeometry args={[CELL * 1.05, h, D + 0.02]} /></mesh>
              <mesh position={[e.ex - e.out * CELL * 0.5, gy + s * (CELL * 0.45 + 0.01), zMid]} material={steel}><boxGeometry args={[CELL * 0.9, 0.02, D - 0.02]} /></mesh>
            </group>
          );
        }
        if (e.kind === 'strut') {
          const sx = (e.i! + 0.5) * CELL, back = -D + 0.02, collar = Z_STRUT + 0.08;
          // The arm spans from just inside the girder's end to the strut's column, from the
          // girder's back face to the collar, and two knee braces run from under the collar
          // forward to the bottom chord.
          const ax0 = e.ex - e.out * 0.12, aw = Math.abs(sx - ax0) + 0.12, ax = (ax0 + sx) / 2;
          const low = gy - CELL * 0.42;
          return (
            <group key={n}>
              <mesh position={[sx, gy, Z_STRUT]} material={steel}><boxGeometry args={[0.25, CELL * 0.8, 0.16]} /></mesh>
              <mesh position={[ax, gy, (back + collar) / 2]} material={steel}><boxGeometry args={[aw, CELL * 0.6, Math.abs(collar - back) + 0.04]} /></mesh>
              {[-0.08, 0.08].map((dx) => <Rod key={dx} a={[sx + dx, gy - CELL * 0.4 - 0.2, collar]} b={[sx + dx * 0.5 - e.out * 0.1, low, -D * 0.72]} r={0.012} material={steel} />)}
              {[-0.08, 0.08].map((dx) => <mesh key={dx} position={[sx + dx, gy - CELL * 0.4 - 0.2, Z_STRUT]} material={steel}><boxGeometry args={[0.035, 0.05, 0.16]} /></mesh>)}
              {[-1, 1].flatMap((dx) => [-1, 1].map((dy) => (
                <mesh key={`${dx}${dy}`} position={[sx + dx * 0.085, gy + dy * CELL * 0.24, collar + 0.002]} rotation={[Math.PI / 2, 0, 0]} material={rivet}>
                  <cylinderGeometry args={[0.013, 0.013, 0.014, 6]} />
                </mesh>
              )))}
            </group>
          );
        }
        return null;
      })}
    </>
  );
}

const DEPOT_MATS = {
  wall: rustMaterial('#5a4a3a', 0.5),
  frame: rustMaterial('#2c2724', 0.35),
  iron: rustMaterial('#3a332e', 0.55),
  brass: COG,
  stripe: new THREE.MeshStandardMaterial({ color: '#d9a21a', roughness: 0.7 }),
  black: new THREE.MeshStandardMaterial({ color: '#141210', roughness: 0.8 }),
  bench: new THREE.MeshStandardMaterial({ color: '#5a3b22', roughness: 0.85 }),
};

/**
 * A vehicle depot: an open-fronted corrugated shed hung off the cavern wall (see WallMount), its
 * roof carried on tie rods from the wall plate, with a rolled-up shutter, hazard-striped lintel,
 * a chain hoist, a workbench and a status lamp. Origin at its floor, centred.
 */
/**
 * The depot's depth (world z): its platform, ramps and shed run from just behind the cutaway
 * back to just in front of where struts stand (Z_STRUT, their footings reaching 0.19 either side),
 * so a strut can stand behind it, in the same columns, without running through it. The shed hangs
 * off the cavern wall behind on tie rods.
 */
const DEPOT_FRONT = -0.08, DEPOT_BACK = Z_STRUT + 0.26, DEPOT_DEPTH = DEPOT_FRONT - DEPOT_BACK, DEPOT_MID = (DEPOT_FRONT + DEPOT_BACK) / 2;
/**
 * The depot's ramps are a pair of flat tracks, one under each line of wheels (Z_LANE ± 0.2), so
 * they reach only as deep as the lane needs and a ramp can run in front of a building (the base's
 * own depot ramps down in front of the boiler). Each track is a ribbed plate carried on two Warren
 * trusses whose webs face the camera, tied across below. Geometry for the right-hand ramp from the platform's edge (x = 0, deck height `top`) out to
 * (`run`, `y`), down to a bottom chord at `low`; merged per material, as a ramp is many little bars.
 */
const RAMP = { tracks: [Z_LANE + 0.2, Z_LANE - 0.2], width: 0.17, plate: 0.018, bar: 0.016, panel: 0.13, depth: DEPOT.rampDepth };
function rampTruss(run: number, top: number, y: number, low: number) {
  const plate: THREE.BufferGeometry[] = [], web: THREE.BufferGeometry[] = [], trim: THREE.BufferGeometry[] = [];
  const slope = (y - top) / run, deckAt = (x: number) => top + slope * x, ang = Math.atan(slope);
  // A bar from (x0, y0) to (x1, y1) at depth z, `t` thick, or a box `d` deep when given.
  const bar = (out: THREE.BufferGeometry[], x0: number, y0: number, x1: number, y1: number, z: number, t: number, d = t) => {
    const l = Math.hypot(x1 - x0, y1 - y0);
    if (l < 0.01) return;
    const g = new THREE.BoxGeometry(l, t, d);
    g.rotateZ(Math.atan2(y1 - y0, x1 - x0));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, z);
    out.push(g);
  };
  const { width, plate: pt, bar: b, panel } = RAMP, n = Math.max(2, Math.round(run / panel)), pw = run / n;
  // Lift the plate's centre off the slope by half its thickness, so its top is the slope the collider follows.
  const lift = (pt / 2) / Math.cos(ang);
  for (const z of RAMP.tracks) {
    bar(plate, 0, top - lift, run, y - lift, z, pt, width);
    // Tread ribs across the plate, and brass edges along it.
    for (let x = 0.05; x < run - 0.03; x += 0.07) bar(plate, x - 0.008 * Math.cos(ang), deckAt(x - 0.008 * Math.cos(ang)) + 0.004, x + 0.008 * Math.cos(ang), deckAt(x + 0.008 * Math.cos(ang)) + 0.004, z, 0.006, width - 0.02);
    for (const sz of [-1, 1]) bar(trim, 0, top - pt / 2, run, y - pt / 2, z + sz * (width / 2 + 0.003), pt + 0.004, 0.006);
    for (const sz of [-1, 1]) {
      const tz = z + sz * (width / 2 - b);
      const under = (x: number) => deckAt(x) - pt - b / 2;
      // Top chord under the plate's edge; the bottom chord runs between the first and last panel
      // points in from the ends, so each end closes in a V: a diagonal from the deck's end down
      // to the chord, with no vertical under it. Verticals at the inner nodes, and diagonals
      // alternating across the inner panels, where the truss is deep enough to hold them.
      bar(web, 0, under(0), run, under(run), tz, b);
      bar(web, pw, low, run - pw, low, tz, b);
      for (let k = 1; k < n; k++) {
        const x = k * pw;
        if (under(x) - low > b * 2) bar(web, x, low, x, under(x), tz, b * 0.8);
      }
      for (let k = 0; k < n; k++) {
        const x0 = k * pw, x1 = x0 + pw;
        // The end panels slope from the chord up to the deck's end; the rest alternate.
        const [xa, xb] = k === 0 ? [x1, x0] : k === n - 1 ? [x0, x1] : k % 2 ? [x0, x1] : [x1, x0];
        if (Math.min(under(x0), under(x1)) - low > b * 2) bar(web, xa, low, xb, under(xb), tz, b * 0.7);
      }
    }
    // Cross ties between a track's two trusses at alternate inner nodes, along the bottom.
    for (let k = 1; k < n; k += 2) {
      const tie = new THREE.BoxGeometry(b, b, width - 2 * b);
      tie.translate(k * pw, low, z);
      web.push(tie);
    }
  }
  const merge = (gs: THREE.BufferGeometry[]) => { const g = mergeGeometries(gs); gs.forEach((x) => x.dispose()); return g; };
  return { plate: merge(plate), web: merge(web), trim: merge(trim) };
}

/** A depot's ground, relative to its platform's base: the foundation's foot and each end's ramp (null: a fence). */
export interface DepotGround { foot: number; sides: DepotSide[] }

export function DepotBody({ material, lamp, ground }: { material?: THREE.Material; lamp?: Ref<THREE.MeshBasicMaterial>; ground: DepotGround }) {
  const m = (own: THREE.Material) => material ?? own;
  const w = DEPOT.width, h = DEPOT.height, back = DEPOT_BACK + 0.03, top = DEPOT.deck;
  const { foot, sides } = ground;
  // A pair of trussed tracks per open side, built like a player's ramp (RampBody): hinged at the
  // platform's edge (x = 0, mirrored for the left) and laid at a slant down (or up) to where it
  // meets the ground, a truss of even depth under its deck rather than one filled in to the ground.
  const ramps = useMemo(() => sides.map((r) => r && { ...rampTruss(Math.hypot(r.run, r.y - top), 0, 0, -RAMP.depth), angle: Math.atan2(r.y - top, r.run) }), [top, JSON.stringify(sides)]);
  useEffect(() => () => { ramps.forEach((r) => { r?.plate.dispose(); r?.web.dispose(); r?.trim.dispose(); }); }, [ramps]);
  return (
    <>
      {/* The raised floor the vehicle parks on: a deck hung off the wall on gussets like the other
          buildings', on iron legs down to the ground where it drops away beneath, with
          brass-edged ramps down to the cavern floor either side (the game gives them matching
          colliders) */}
      <WallMount z={0} width={w} height={0} plate={false} deckWidth={w} deckTop={top} front={DEPOT_FRONT} gussets={5} material={material} />
      {foot < -0.01 && [-1, 0, 1].flatMap((sx) => [DEPOT_FRONT - 0.06, DEPOT_BACK + 0.06].map((z) => (
        <mesh key={`l${sx}:${z}`} position={[sx * (w / 2 - 0.06), (top - 0.04 + foot - 0.1) / 2, z]} material={m(DEPOT_MATS.iron)}><boxGeometry args={[0.05, top - 0.04 - foot + 0.1, 0.05]} /></mesh>
      )))}
      {[-1, 1].map((sx, n) => {
        const ramp = ramps[n];
        return (
          <group key={sx} position={[sx * (w / 2), 0, 0]} scale={[sx, 1, 1]}>
            {ramp ? (
              <group position={[0, top, 0]} rotation={[0, 0, ramp.angle]}>
                <mesh geometry={ramp.plate} material={m(DEPOT_MATS.iron)} />
                <mesh geometry={ramp.web} material={m(DEPOT_MATS.frame)} />
                <mesh geometry={ramp.trim} material={m(DEPOT_MATS.brass)} />
                <mesh position={[0, -0.03, Z_LANE]} rotation={[Math.PI / 2, 0, 0]} material={m(DEPOT_MATS.brass)}>
                  <cylinderGeometry args={[0.03, 0.03, 0.62, 12]} />
                </mesh>
              </group>
            ) : <DepotFence material={material} />}
          </group>
        );
      })}
      {[-1, 1].map((sx) => <mesh key={`e${sx}`} position={[sx * (w / 2 - 0.01), DEPOT.deck, DEPOT_FRONT + 0.004]} material={m(DEPOT_MATS.stripe)}><boxGeometry args={[0.02, 0.012, 0.01]} /></mesh>)}
      <group position={[0, DEPOT.deck, 0]}>
      <mesh position={[0, h / 2, back]} material={m(DEPOT_MATS.wall)}><boxGeometry args={[w, h, 0.05]} /></mesh>
      {Array.from({ length: 12 }, (_, n) => (
        <mesh key={n} position={[-w / 2 + 0.06 + n * ((w - 0.12) / 11), h / 2, back + 0.035]} material={m(DEPOT_MATS.wall)}><boxGeometry args={[0.03, h - 0.04, 0.02]} /></mesh>
      ))}
      <WallMount z={0} width={w + 0.3} height={h + 0.55} bottom={-0.05} material={material} />
      {[-w / 2, w / 2].map((x) => (
        <mesh key={x} position={[x, h / 2, back]} material={m(DEPOT_MATS.frame)}><boxGeometry args={[0.06, h, 0.06]} /></mesh>
      ))}
      {/* Tie rods from the top of the wall plate down to the roof's corners, front and back: the
          shed stands clear of the wall, struts can stand between */}
      {[-w / 2 + 0.05, w / 2 - 0.05].flatMap((x) => [DEPOT_FRONT - 0.02, back].map((z1) => {
        const z0 = wallZ(0) + 0.03, y0 = h + 0.42, y1 = h + 0.06, len = Math.hypot(z1 - z0, y1 - y0);
        return <mesh key={`t${x}:${z1}`} position={[x, (y0 + y1) / 2, (z0 + z1) / 2]} rotation={[Math.atan2(z0 - z1, y0 - y1), 0, 0]} material={m(DEPOT_MATS.brass)}><cylinderGeometry args={[0.009, 0.009, len, 6]} /></mesh>;
      }))}
      {/* Roof with a lip, the rolled-up shutter and a hazard-striped lintel */}
      <mesh position={[0, h + 0.03, DEPOT_MID - 0.01]} rotation={[0.05, 0, 0]} material={m(DEPOT_MATS.wall)}><boxGeometry args={[w + 0.14, 0.05, DEPOT_DEPTH + 0.1]} /></mesh>
      <mesh position={[0, h - 0.05, -0.14]} rotation={[0, 0, Math.PI / 2]} material={m(DEPOT_MATS.frame)}><cylinderGeometry args={[0.055, 0.055, w - 0.06, 12]} /></mesh>
      {Array.from({ length: 10 }, (_, n) => (
        <mesh key={`s${n}`} position={[-w / 2 + 0.075 + n * ((w - 0.15) / 9), h - 0.13, -0.08]} rotation={[0, 0, 0.6]} material={m(n % 2 ? DEPOT_MATS.black : DEPOT_MATS.stripe)}>
          <boxGeometry args={[0.07, 0.05, 0.02]} />
        </mesh>
      ))}
      {/* A faintly lit bus bar under the lintel that sparks now and then, and finials on the
          roof's front corners */}
      {[-1, 1].map((sx) => <Finial key={sx} height={0.09} position={[sx * (w / 2 + 0.03), h + 0.055, -0.08]} material={material} />)}
      {!material && <SurfaceSparks every={3} paths={[[[-w / 2 + 0.1, h - 0.17, -0.044], [w / 2 - 0.1, h - 0.17, -0.044]]]} />}
      <mesh position={[0, h - 0.17, -0.06]} material={m(ELECTRO.copper)}><boxGeometry args={[w - 0.16, 0.018, 0.02]} /></mesh>
      <mesh position={[0, h - 0.17, -0.048]} material={m(ELECTRO.arc)}><boxGeometry args={[w - 0.2, 0.006, 0.006]} /></mesh>
      {/* Chain hoist on a beam */}
      <mesh position={[0, h - 0.12, DEPOT_MID]} rotation={[Math.PI / 2, 0, 0]} material={m(DEPOT_MATS.frame)}><boxGeometry args={[0.05, DEPOT_DEPTH * 0.9, 0.05]} /></mesh>
      <mesh position={[0.2, h - 0.35, DEPOT_MID]} material={m(DEPOT_MATS.brass)}><cylinderGeometry args={[0.006, 0.006, 0.42, 4]} /></mesh>
      <mesh position={[0.2, h - 0.58, DEPOT_MID]} rotation={[0, 0, Math.PI / 2]} material={m(DEPOT_MATS.brass)}><torusGeometry args={[0.03, 0.008, 6, 12, Math.PI * 1.4]} /></mesh>
      {/* Workbench with a toolbox, against the back wall */}
      <mesh position={[-0.5, 0.28, back + 0.16]} material={m(DEPOT_MATS.bench)}><boxGeometry args={[0.4, 0.04, 0.22]} /></mesh>
      {[-0.67, -0.33].map((x) => <mesh key={x} position={[x, 0.13, back + 0.16]} material={m(DEPOT_MATS.frame)}><boxGeometry args={[0.03, 0.26, 0.18]} /></mesh>)}
      <mesh position={[-0.55, 0.34, back + 0.16]} material={m(DEPOT_MATS.stripe)}><boxGeometry args={[0.14, 0.08, 0.08]} /></mesh>
      {/* In the base's style: a little brain panel over the bench, nixies on it turning over hex, a
          gauge on the back post and a trace from the brain to the bus bar */}
      {!material && (
        <>
          <BrainPanel position={[-0.45, 0.62, back + 0.04]} w={0.26} h={0.16} seed={21} density={2} />
          <NixieRow position={[-0.36, 0.3, back + 0.17]} count={3} scale={0.8} />
          <LiveGauge position={[w / 2 - 0.12, 0.55, back + 0.06]} size={0.8} />
          <Circuit paths={[[[-0.3, 0.68, back + 0.05], [0.1, 0.68, back + 0.05], [0.2, h - 0.25, back + 0.05], [0.5, h - 0.25, back + 0.05]]]} />
        </>
      )}
      {/* Status lamp: green with a vehicle to build, amber while its vehicle is out */}
      <mesh position={[w / 2 - 0.1, h - 0.22, -0.1]} material={material}><sphereGeometry args={[0.03, 10, 8]} />{material ? null : <meshBasicMaterial ref={lamp} />}</mesh>
      </group>
    </>
  );
}

/**
 * The fence across a side of the platform with no ground to drive onto: posts through the depth
 * with two rails, and a hazard-striped kerb along its foot. At the platform's edge (x = 0), inward.
 */
function DepotFence({ material }: { material?: THREE.Material }) {
  const m = (own: THREE.Material) => material ?? own;
  const zs = [DEPOT_FRONT - 0.04, DEPOT_MID, DEPOT_BACK + 0.04], len = DEPOT_DEPTH - 0.08;
  return (
    <group position={[-0.025, DEPOT.deck, 0]}>
      {zs.map((z) => <mesh key={z} position={[0, DEPOT.fence / 2, z]} material={m(DEPOT_MATS.frame)}><boxGeometry args={[0.03, DEPOT.fence, 0.03]} /></mesh>)}
      {zs.map((z) => <mesh key={`c${z}`} position={[0, DEPOT.fence + 0.01, z]} material={m(DEPOT_MATS.brass)}><sphereGeometry args={[0.02, 8, 6]} /></mesh>)}
      {[DEPOT.fence * 0.55, DEPOT.fence - 0.03].map((y) => (
        <mesh key={y} position={[0, y, DEPOT_MID]} material={m(DEPOT_MATS.brass)}><boxGeometry args={[0.018, 0.018, len]} /></mesh>
      ))}
      {Array.from({ length: 8 }, (_, n) => (
        <mesh key={`k${n}`} position={[0, 0.03, DEPOT_FRONT - 0.04 - (n + 0.5) * (len / 8)]} material={m(n % 2 ? DEPOT_MATS.black : DEPOT_MATS.stripe)}>
          <boxGeometry args={[0.04, 0.06, len / 8]} />
        </mesh>
      ))}
      {/* A striped board facing the camera, so the fence reads from the front */}
      {Array.from({ length: 4 }, (_, n) => (
        <mesh key={`b${n}`} position={[0, DEPOT.fence * 0.3 + (n - 1.5) * 0.04, DEPOT_FRONT - 0.01]} rotation={[0, 0, 0]} material={m(n % 2 ? DEPOT_MATS.black : DEPOT_MATS.stripe)}>
          <boxGeometry args={[0.05, 0.04, 0.012]} />
        </mesh>
      ))}
    </group>
  );
}

function DepotModel({ depot, game }: { depot: Depot; game: Game }) {
  const lamp = useRef<THREE.MeshBasicMaterial>(null!);
  useFrame(({ clock }) => {
    const out = game.vehicles.some((v) => v.depotId === depot.id);
    const blink = Math.sin(clock.elapsedTime * 2.5) > 0 ? 1 : 0.4;
    if (out) lamp.current.color.setRGB(2.4 * blink, 1.2 * blink, 0); else lamp.current.color.setRGB(0.3, 2.2, 0.5);
  });
  // The depot unfolds from the base on its left; one built anywhere else just appears.
  const unfold = useUnfold(game, depot.wing ? depot.since : -99, depot.x, -1);
  const pick = useRef<THREE.Group>(null);
  usePick(pick, 'depot', depot.id, depot.id >= 0);
  return (
    <group ref={unfold} position={[depot.x, depot.y, 0]}>
      <group ref={pick}><DepotBody lamp={lamp} ground={{ foot: depot.foot - depot.y, sides: depot.sides.map((r) => r && { run: r.run, y: r.y - depot.y }) }} /></group>
      <PoolLight position={[0, DEPOT.deck + DEPOT.height - 0.2, -0.3]} color="#ffd9a8" distance={3.5} decay={1.5} intensity={1.2} />
    </group>
  );
}

// Rust painted on in the vehicle's own space (`local`), so it rides along instead of sliding over
// the hull as it moves.
const VEHICLE_MATS = {
  paint: rustMaterial('#7a3c1e', 0.6, undefined, true),
  frame: rustMaterial('#2c2724', 0.45, undefined, true),
  iron: rustMaterial('#3b3530', 0.75, undefined, true),
  copper: rustMaterial('#a65c34', 0.4, undefined, true),
  brass: COG,
  steel: new THREE.MeshStandardMaterial({ color: '#8f9399', metalness: 0.8, roughness: 0.35 }),
  // The drill's hinge pin: dull, worn brass, as it sits right under the drill's lamp
  hinge: new THREE.MeshStandardMaterial({ color: '#5a4628', metalness: 0.2, roughness: 0.95 }),
  // The flywheel's cast iron, and its rim's machined face
  cast: new THREE.MeshStandardMaterial({ color: '#2a2624', metalness: 0.5, roughness: 0.6 }),
  turned: new THREE.MeshStandardMaterial({ color: '#7d7a76', metalness: 0.85, roughness: 0.4 }),
  tyre: new THREE.MeshStandardMaterial({ color: '#1a1816', roughness: 0.95 }),
  glass: new THREE.MeshStandardMaterial({ color: '#1d2a30', metalness: 0.2, roughness: 0.15 }),
};
/**
 * The bucket's side profile (x out toward the back, y up): a dump-body tub, floor narrower than the
 * mouth, with a raked tail. Extruded for the far side plate; the near side is left off, cut away
 * so what's inside shows.
 */
const BUCKET = { floor: [-0.1, 0.1] as const, mouth: [-0.17, 0.1] as const, h: 0.2, d: 0.28 };
const bucketSide = (() => {
  const { floor: [f0, f1], mouth: [m0, m1], h } = BUCKET;
  const shape = new THREE.Shape([new THREE.Vector2(f0, 0), new THREE.Vector2(f1, 0), new THREE.Vector2(m1, h), new THREE.Vector2(m0, h)]);
  return new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: false });
})();
const BUCKET_TAIL = { len: Math.hypot(BUCKET.mouth[0] - BUCKET.floor[0], BUCKET.h), ang: Math.atan2(BUCKET.h, BUCKET.mouth[0] - BUCKET.floor[0]) };

/**
 * The load in the tub at a given fill level (0-1, in FILL_STEPS steps): the tub's own profile cut
 * off at that height and kept a wall's thickness inside it, so it never pokes through the raked
 * tail. Cached per step.
 */
const FILL_STEPS = 40;
const fillCache = new Map<number, THREE.ExtrudeGeometry>();
function fillGeometry(step: number) {
  let g = fillCache.get(step);
  if (g) return g;
  const { floor: [f0, f1], mouth: [m0], h } = BUCKET, inset = 0.012;
  const top = Math.max(0.004, (step / FILL_STEPS) * (h - 0.025));
  const back = (y: number) => f0 + (m0 - f0) * (y / h) + inset;
  g = new THREE.ExtrudeGeometry(new THREE.Shape([
    new THREE.Vector2(back(0.002), 0.002), new THREE.Vector2(f1 - inset, 0.002), new THREE.Vector2(f1 - inset, top), new THREE.Vector2(back(top), top),
  ]), { depth: BUCKET.d - 0.03, bevelEnabled: false });
  g.translate(0, 0, -(BUCKET.d - 0.03) / 2 - 0.005);
  fillCache.set(step, g);
  return g;
}

/**
 * A drill cone along y, heel (y = 0) to nose, turned to `profile` (radius, height), studded with
 * tungsten-carbide buttons in `rows` (height, count, size), each row staggered from the last. All
 * its buttons are one geometry: a draw call per cone rather than per button.
 */
function studdedCone(profile: [number, number][], rows: [number, number, number][]) {
  const cone = new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), 24);
  cone.computeVertexNormals();
  const radiusAt = (h: number) => {
    for (let k = 1; k < profile.length; k++) {
      const [r0, h0] = profile[k - 1], [r1, h1] = profile[k];
      if (h <= h1) return r0 + ((r1 - r0) * (h - h0)) / Math.max(1e-6, h1 - h0);
    }
    return 0;
  };
  const inserts = mergeGeometries(rows.flatMap(([h, count, size], row) =>
    Array.from({ length: count }, (_, k) => {
      const a = ((k + (row % 2) * 0.5) / count) * Math.PI * 2, r = radiusAt(h);
      return new THREE.SphereGeometry(size, 8, 6).translate(Math.cos(a) * r, h, Math.sin(a) * r);
    })))!;
  return { cone, inserts };
}

/**
 * Digby's tricone bit (the heavy drill's), as the real thing: a threaded pin and shoulder, a forged body with three
 * legs, and on each leg's journal a cone pointing in and forward toward the bit's middle — turned
 * like a real one, convex with a rounded heel — studded with rows of tungsten-carbide buttons and
 * a gauge row round its heel. Jet nozzles sit between the legs. `journal` is the cones' angle in
 * from the bit's axis; `rpm` how fast the bit turns while drilling.
 */
const TRICONE = (() => {
  // The cone's profile, heel (y = 0) to nose: (radius, height), and its rows of buttons (height,
  // count, size), the gauge row round the heel first.
  const { cone, inserts } = studdedCone(
    [[0.001, 0], [0.056, 0], [0.066, 0.012], [0.063, 0.03], [0.05, 0.052], [0.032, 0.07], [0.013, 0.082], [0.001, 0.086]],
    [[0.012, 14, 0.0055], [0.03, 12, 0.0075], [0.05, 9, 0.0075], [0.068, 6, 0.0065]],
  );
  // The light drill's single head: one long cone the bit turns whole, studded the same way.
  const head = studdedCone(
    [[0.001, 0], [0.088, 0], [0.098, 0.016], [0.094, 0.05], [0.078, 0.11], [0.052, 0.17], [0.024, 0.22], [0.001, 0.236]],
    [[0.016, 12, 0.0075], [0.06, 10, 0.0085], [0.11, 8, 0.0085], [0.16, 6, 0.008], [0.205, 3, 0.007]],
  );
  const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
  return {
    cone, inserts, head, journal: 0.6, rpm: 50,
    mats: { body: std('#45484c', 0.6, 0.7), cone: std('#55585c', 0.55, 0.72), carbide: std('#8e9296', 0.35, 0.6), dark: std('#26282b', 0.5, 0.75) },
  };
})();

/** Bucket fill colour by material id (what's mostly in it). */
const SPOIL_COLORS = ['#000', '#6b4a32', '#5f5d5b', '#9a6440', '#9fc8dc', '#2b2a2e', '#5e4c3c', '#5f6450', '#7a3f2c', '#3c4250'];

const smooth = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c * c * (3 - 2 * c); };

/** A part's place in its parent: position, turn about y then z, and scale (negative x mirrors it). */
type Pose = { x: number; y: number; z: number; ry: number; rz: number; sx: number; sy: number; sz: number };
const pose = (x: number, y: number, z: number, ry: number, rz: number, sx: number, sy = Math.abs(sx), sz = Math.abs(sx)): Pose => ({ x, y, z, ry, rz, sx, sy, sz });
const setPose = (o: THREE.Object3D, q: Pose) => { o.position.set(q.x, q.y, q.z); o.rotation.set(0, q.ry, q.rz); o.scale.set(q.sx, q.sy, q.sz); };
/** 0 → 1 → 0 across [a, b] (a sine bump), 0 outside it. */
const bump = (p: number, a: number, b: number) => Math.sin(Math.PI * Math.min(1, Math.max(0, (p - a) / (b - a))));

/**
 * A vehicle's pose, through a turn (see Vehicle.turn) as its turn style has it (see TURN_STYLES),
 * in its hull's frame. `body` places the whole model: only the `whole` styles move it, and they
 * draw it mirrored when it faces left; the others draw the hull as for facing right whichever way
 * it faces, and move just the ends. `drill` and `bucket` place the two ends in the body, `out` is
 * how far they're deployed (0 tucked in, 1 out; it folds the arm too), `jack` how far a jack
 * has lifted it, and `roll` how far its wheels have rolled on their own.
 *
 * The ends are drawn for facing right and mirrored for left, so their near sides face the camera
 * (the bucket's is cut away), and nothing ever shows its far side: a part turning edge-on swaps
 * mirror there and turns back (`edgeOn`), or, turning right round, is drawn mirrored front to
 * back for the second half, so it ends up exactly as drawn for the other way.
 */
function turnPoses(v: Vehicle, grow: number) {
  const g = v.geom, style = TURN_STYLES[v.turnStyle];
  const p = v.turn ? v.turn.t / style.time : 0, to = v.turn ? v.turn.to : v.facing, from = v.turn ? -to : v.facing;
  // How far out the drill and bucket reach, and how big they're drawn (`bs` the bucket), `out` of
  // the way out. A bucket on the deck (the long chassis's) stays where it is.
  const reach = (out: number) => {
    const s = 0.6 + 0.4 * out;
    return g.binOnDeck
      ? { d: 0.12 + (g.pivotX - 0.12) * out, b: g.bucketX, s, bs: 1 }
      : { d: 0.12 + (g.pivotX - 0.12) * out, b: 0.18 + (g.bucketX - 0.18) * out + (grow - 1) * 0.12, s, bs: s };
  };
  const by = g.bucketY;
  // Turning `u` (0-1) of the way about the upright: edge-on halfway, where it swaps mirror.
  const edgeOn = (u: number) => { const side = u < 0.5 ? from : to; return { side, ry: (u < 0.5 ? Math.PI * u : -Math.PI * (1 - u)) * side }; };
  // Turning `u` of the way right round (the front toward the camera, or away with `away`): the
  // turn, and the depth mirror for the second half.
  const round = (u: number, away = false) => ({ ry: Math.PI * u * (away ? 1 : -1), sz: u > 0.5 ? -1 : 1 });
  const ends = (out: number, side = 1) => {
    const r = reach(out);
    return { drill: pose(side * r.d, g.pivotY, 0, 0, 0, side * r.s), bucket: pose(-side * r.b, by, 0, 0, 0, side * r.bs * grow) };
  };
  const still = pose(0, 0, 0, 0, 0, 1);
  if (style.whole) {
    // The whole vehicle turns about: the ends stay put on it (tucked in for the jack's spin).
    // Mirrored by `from` until the turn ends; turned right round, that ends up as drawn for `to`.
    let out = 1, jack = 0, body = pose(0, 0, 0, 0, 0, from, 1, 1), roll = 0;
    if (v.turn) {
      const lift = turnLift(v), r = round(lift.spin);
      if (v.turnStyle === 'turntable') {
        // Up on a jack under its middle (tucking in its ends), round, and down again.
        jack = lift.y;
        out = 1 - lift.y / 0.14;
        body = pose(0, jack, 0, r.ry, 0, from, 1, r.sz);
      } else if (v.turnStyle === 'hop') {
        // A crouch, a jump with a half turn at the top of it, and a squash on landing.
        body = pose(0, lift.y, 0, r.ry, 0, from, lift.squash, r.sz);
        out = 1 - 0.3 * bump(p, 0.15, 0.85);
      } else {
        // Out into the lane, swinging the front away round to the back, and in again facing the
        // other way; its wheels roll as it goes.
        const e = smooth(p), u = round(e, true), swing = Math.sin(Math.PI * e);
        body = pose(from * 0.4 * swing, 0, -0.32 * swing, u.ry, 0, from, 1, u.sz);
        roll = (0.4 + 0.32) * (1 - Math.cos(Math.PI * e));
      }
    }
    return { body, ...ends(out), out, jack, roll, whole: true };
  }
  if (v.turnStyle === 'over') {
    // The drill arcs up over the roof pointing out from it, turning over at the top (where it
    // flips), and down the other end; the arc is as high on either wheelbase, so standing on
    // end the boom's foot is just clear of the roof. The bucket goes over first, behind, keeping
    // upright.
    const a = Math.PI * smooth((p - 0.4) / 0.55), b = Math.PI * smooth((p - 0.05) / 0.55), r = reach(1);
    const top = a < Math.PI / 2, dside = top ? from : to;
    const ds = 1 - 0.15 * Math.sin(a), bt = edgeOn(b / Math.PI);
    return {
      body: still, out: 1, jack: 0, roll: 0, whole: false,
      drill: pose(from * r.d * Math.cos(a), g.pivotY + 0.5 * Math.sin(a), 0.15 * Math.sin(a), 0, top ? from * a : to * (Math.PI - a), dside * ds, ds, ds),
      bucket: pose(-from * r.b * Math.cos(b), by + 0.55 * Math.sin(b), -0.2 * Math.sin(b), bt.ry, 0, bt.side * r.bs * grow),
    };
  }
  if (v.turnStyle === 'turret') {
    // Both on one turntable over the hull's middle: drawn in a bit, swung right round together
    // (the drill out through the lane in front, the bucket behind), and out again.
    const u = smooth((p - 0.1) / 0.8), r = round(u), out = 1 - 0.45 * Math.sin(Math.PI * u), q = reach(out);
    const c = Math.cos(r.ry), sn = Math.sin(r.ry), turn = (x: number, y: number, s: number) => pose(x * c, y, -x * sn, r.ry, 0, from * s, s, r.sz * s);
    return { body: still, out, jack: 0, roll: 0, whole: false, drill: turn(from * q.d, g.pivotY, q.s), bucket: turn(-from * q.b, by, q.bs * grow) };
  }
  if (v.turnStyle === 'retract') {
    // Each draws in, shrinking into the hull, and pushes out of the other end; the bucket a beat
    // ahead of the drill.
    // Swapped over while hidden, between the two.
    const travel = (p0: number, rest: number, y: number, back: number, scale: number) => {
      const outbound = p >= p0 + 0.4, k = outbound ? smooth((p - p0 - 0.45) / 0.35) : 1 - smooth((p - p0) / 0.35);
      const side = outbound ? to : from, s = (0.25 + 0.75 * k) * scale;
      return pose(back * side * (0.04 + (rest - 0.04) * k), y, 0, 0, 0, side * s);
    };
    const r = reach(1), out = 1 - smooth((p - 0.12) / 0.35) + smooth((p - 0.57) / 0.35);
    return { body: still, out, jack: 0, roll: 0, whole: false, drill: travel(0.12, r.d, g.pivotY, 1, r.s), bucket: travel(0.04, r.b, by, -1, r.bs * grow) };
  }
  // Swing: tuck in toward the hull, swing round past each other (the drill in front, the bucket
  // behind), and deploy again.
  const out = p < 0.35 ? 1 - smooth(p / 0.35) : smooth((p - 0.65) / 0.35), swap = smooth((p - 0.35) / 0.3);
  const r = reach(out), e = edgeOn(swap), along = from + (to - from) * swap, bulge = Math.sin(Math.PI * swap);
  return {
    body: still, out, jack: 0, roll: 0, whole: false,
    drill: pose(along * r.d, g.pivotY, 0.2 * bulge, e.ry, 0, e.side * r.s),
    bucket: pose(-along * r.b, by, -0.2 * bulge, e.ry, 0, e.side * r.bs * grow),
  };
}

/**
 * The boilers, in their own frame (centred, x along it; VehicleModel puts them at `geom.boilerX`):
 * the heavy engine's is fatter and runs further back, so both its stacks stand on it, clear of a
 * drone bay's deck. `rings` are its field coils, `core` its quantum core's window (see
 * BOILER_CORE), along it.
 */
const BOILERS = {
  light: { len: 0.35, r: 0.09, scale: 1, rings: [-0.005, 0.095], core: BOILER_CORE.light },
  heavy: { len: 0.36, r: 0.09, scale: 1.2, rings: [0.04, 0.124, -0.11], core: BOILER_CORE.heavy },
};
/** The core's window: the base's (see CoreWindow), a quarter the size. */
const CORE = { r: 0.15, scale: 0.24 };

/**
 * A boiler's shell along x, with a round window cut through its near side at `hx` (radius `hr`
 * over the curved surface), as the base's boiler has for its core.
 */
function boilerShell(len: number, r: number, hx: number, hr: number) {
  const nx = 96, nt = 64, pos: number[] = [], nrm: number[] = [], uv: number[] = [];
  for (let i = 0; i < nx; i++) for (let k = 0; k < nt; k++) {
    const x0 = -len / 2 + (i / nx) * len, x1 = -len / 2 + ((i + 1) / nx) * len;
    const t0 = -Math.PI + (k / nt) * Math.PI * 2, t1 = -Math.PI + ((k + 1) / nt) * Math.PI * 2;
    const cx = (x0 + x1) / 2 - hx, ct = (r * (t0 + t1)) / 2;
    if (cx * cx + ct * ct < hr * hr) continue;
    for (const [x, t] of [[x0, t0], [x1, t0], [x1, t1], [x0, t0], [x1, t1], [x0, t1]]) {
      pos.push(x, r * Math.sin(t), r * Math.cos(t));
      nrm.push(0, Math.sin(t), Math.cos(t));
      uv.push(x / len + 0.5, t / (Math.PI * 2) + 0.5);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

function boilerKit({ len, r, rings, core }: (typeof BOILERS)['light']) {
  return (
    <>
      {/* The shell, its quantum core behind a copper-flanged window in the near side as the base's
          boiler has it (the hole a little wider than the glass, its edge under the flange) */}
      <mesh geometry={boilerShell(len, r, core, CORE.r * CORE.scale + 0.003)} material={VEHICLE_MATS.iron} />
      <group position={[core, 0, r]} scale={CORE.scale}><CoreWindow r={CORE.r} /></group>
      {[-len / 2, len / 2].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={VEHICLE_MATS.copper}><cylinderGeometry args={[r + 0.004, r + 0.004, 0.012, 16]} /></mesh>)}
      {rings.map((x) => <GlowRing key={x} radius={r + 0.001} tube={0.006} position={[x, 0, 0]} rotation={[0, Math.PI / 2, 0]} />)}
    </>
  );
}

/**
 * The dump bucket: a tub on a hinge, raised by a brass ram, its near side cut away to show what
 * the drill has cut (the load is the vehicle's own). The large bin is the same tub built up into a
 * deep hopper: copper side boards on stakes above its rim, a brass top rail, hazard stripes along
 * the inside, and twin rams.
 */
const HOPPER = { h: 0.075 };
const hopperSide = (() => {
  const { mouth: [m0, m1], floor: [f0], h } = BUCKET, top = h + HOPPER.h, tail = m0 + ((m0 - f0) / h) * HOPPER.h;
  const shape = new THREE.Shape([new THREE.Vector2(m0, h), new THREE.Vector2(m1, h), new THREE.Vector2(m1, top), new THREE.Vector2(tail, top)]);
  return new THREE.ExtrudeGeometry(shape, { depth: 0.012, bevelEnabled: false });
})();
function bucketKit(large: boolean) {
  const { h, d, mouth: [m0, m1], floor: [f0] } = BUCKET, top = h + HOPPER.h, tail = m0 + ((m0 - f0) / h) * HOPPER.h;
  return (
    <>
      <group position={[0, 0.01, 0]}>
        <mesh position={[0, 0, -d / 2]} geometry={bucketSide} material={VEHICLE_MATS.iron} />
        <mesh position={[0, -0.006, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.21, 0.014, d]} /></mesh>
        <mesh position={[0.1, h / 2, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.014, h, d]} /></mesh>
        <mesh position={[(f0 + m0) / 2, h / 2, 0]} rotation={[0, 0, BUCKET_TAIL.ang - Math.PI / 2]} material={VEHICLE_MATS.paint}>
          <boxGeometry args={[0.014, BUCKET_TAIL.len, d]} />
        </mesh>
        {/* Ribs on the far side, a chrome rim round the mouth, and the cut edge of the near side */}
        {[-0.06, 0, 0.06].map((x) => <mesh key={x} position={[x - 0.02, h / 2, -d / 2 - 0.004]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.016, h, 0.01]} /></mesh>)}
        {[-d / 2, d / 2].map((z) => (
          <mesh key={z} position={[(m0 + m1) / 2, h, z]} rotation={[0, 0, Math.PI / 2]} material={ELECTRO.chrome}><cylinderGeometry args={[0.008, 0.008, m1 - m0 + 0.02, 6]} /></mesh>
        ))}
        <mesh position={[0, -0.004, d / 2]} rotation={[0, 0, Math.PI / 2]} material={ELECTRO.chrome}><cylinderGeometry args={[0.007, 0.007, 0.21, 6]} /></mesh>
        {large && (
          <>
            {/* Side boards: the far one, the front and the tail, the tail's carrying on its rake */}
            <mesh position={[0, 0, -d / 2]} geometry={hopperSide} material={VEHICLE_MATS.copper} />
            <mesh position={[m1, h + HOPPER.h / 2, 0]} material={VEHICLE_MATS.copper}><boxGeometry args={[0.014, HOPPER.h, d]} /></mesh>
            <mesh position={[(m0 + tail) / 2, h + HOPPER.h / 2, 0]} rotation={[0, 0, BUCKET_TAIL.ang - Math.PI / 2]} material={VEHICLE_MATS.copper}>
              <boxGeometry args={[0.014, HOPPER.h / Math.sin(BUCKET_TAIL.ang), d]} />
            </mesh>
            {/* Stakes holding them, at the corners (the near ones too) and along the far side */}
            {[[m1, d / 2], [m1, -d / 2], [(m0 + tail) / 2, d / 2], [(m0 + tail) / 2, -d / 2], [-0.04, -d / 2], [0.03, -d / 2]].map(([x, z]) => (
              <mesh key={`${x}${z}`} position={[x, h + HOPPER.h / 2 - 0.01, z + Math.sign(z) * 0.008]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.018, HOPPER.h + 0.03, 0.012]} /></mesh>
            ))}
            {/* A brass rail round the top, near side included, so the hopper's height shows */}
            {[-d / 2, d / 2].map((z) => (
              <mesh key={z} position={[(tail + m1) / 2, top, z]} rotation={[0, 0, Math.PI / 2]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.008, 0.008, m1 - tail + 0.02, 6]} /></mesh>
            ))}
            {/* Hazard stripes along the inside of the far board */}
            {Array.from({ length: 7 }, (_, n) => (
              <mesh key={`s${n}`} position={[m0 - 0.005 + (n + 0.5) * ((m1 - m0 + 0.005) / 7), h + 0.016, -d / 2 + 0.015]} material={n % 2 ? DEPOT_MATS.black : DEPOT_MATS.stripe}>
                <boxGeometry args={[(m1 - m0 + 0.005) / 7, 0.02, 0.004]} />
              </mesh>
            ))}
          </>
        )}
      </group>
      {/* Hinge at the tail and the ram that tips it (two for the hopper) */}
      <mesh position={[-0.1, -0.005, 0]} rotation={[Math.PI / 2, 0, 0]} material={ELECTRO.chrome}><cylinderGeometry args={[0.014, 0.014, d + 0.02, 8]} /></mesh>
      {(large ? [0.06, -0.06] : [0.05]).map((z) => (
        <mesh key={z} position={[0.09, -0.02, z]} rotation={[0, 0, -1.1]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.014, 0.014, 0.1, 8]} /></mesh>
      ))}
    </>
  );
}

/**
 * The flywheel's sizes: the rim's outer and inner radius and face width, the hub's radius. The rim
 * is an annulus extruded across its face, with a small bevel on its edges. How it turns (rad/s):
 * `perSpeed` per m/s the vehicle moves, up to `top`, gaining at most `spinUp` a second and losing
 * `runDown` a second as it coasts.
 */
const FLYWHEEL = (() => {
  const r = 0.075, inner = 0.06, face = 0.016, hub = 0.016;
  const shape = new THREE.Shape().absarc(0, 0, r, 0, Math.PI * 2, false);
  shape.holes.push(new THREE.Path().absarc(0, 0, inner, 0, Math.PI * 2, true));
  const rim = new THREE.ExtrudeGeometry(shape, { depth: face, bevelEnabled: true, bevelThickness: 0.0012, bevelSize: 0.0012, bevelSegments: 1, curveSegments: 40 });
  return { r, inner, face, hub, rim, perSpeed: 14, top: 9, spinUp: 6, runDown: 1.2 };
})();

/** The top of the painted body, a thin deck over the frame that the fittings stand on. */
const BODY_TOP = 0.04;

/**
 * A mudguard over a wheel, edged in brass, each side carrying the fixed inner ring a hubless wheel
 * turns on. `span` is how far the guard reaches down each side from the top, as a share of a half
 * turn: on the long chassis's double rear axle full-length guards over the heavy-duty frame's
 * bigger tyres would run into each other.
 */
const GUARD = { span: 0.35, shortSpan: 0.27 };
function guardKit(span: number) {
  return (
    <>
      {[-0.2, 0.2].map((z) => (
        <group key={z} position={[0, 0, z]}>
          <mesh rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.paint}><cylinderGeometry args={[0.168, 0.168, 0.08, 20, 1, true, Math.PI * (1 - span), Math.PI * 2 * span]} /></mesh>
          <mesh position={[0, 0, Math.sign(z) * 0.04]} rotation={[0, 0, Math.PI * (0.5 - span)]} material={VEHICLE_MATS.brass}><torusGeometry args={[0.168, 0.006, 5, 20, Math.PI * 2 * span]} /></mesh>
          <mesh material={ELECTRO.chrome}><torusGeometry args={[0.057, 0.008, 6, 24]} /></mesh>
          <mesh position={[0, 0, Math.sign(z) * 0.008]} material={ELECTRO.arc}><torusGeometry args={[0.057, 0.003, 4, 24]} /></mesh>
          {/* The ring's hanger reaches in from the hull side, through the open centre */}
          <mesh position={[0, 0.05, -Math.sign(z) * 0.03]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.03, 0.018, 0.06]} /></mesh>
        </group>
      ))}
    </>
  );
}

/**
 * A little radar dish on a mast, sweeping round about once every three seconds and nodding as it
 * goes. Live (see batching.tsx): it turns in the kit's template, and every vehicle's follows it.
 */
function RadarDish({ position }: { position: [number, number, number] }) {
  const turn = useRef<THREE.Group>(null!);
  const tilt = useRef<THREE.Group>(null!);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    turn.current.rotation.y = t * 2.1;
    tilt.current.rotation.z = 0.45 + Math.sin(t * 0.9) * 0.15;
  });
  return (
    <group position={position}>
      <mesh position={[0, 0.006, 0]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.016, 0.02, 0.012, 12]} /></mesh>
      <group ref={turn} userData={{ live: true }}>
        <mesh position={[0, 0.025, 0]} material={VEHICLE_MATS.iron}><cylinderGeometry args={[0.005, 0.006, 0.03, 8]} /></mesh>
        <group ref={tilt} position={[0, 0.04, 0]}>
          {/* The dish, opening sideways, its feed horn on struts at the focus */}
          <mesh rotation={[0, 0, -Math.PI / 2]} position={[-0.006, 0, 0]} material={VEHICLE_MATS.turned}><sphereGeometry args={[0.04, 16, 6, 0, Math.PI * 2, 0, 0.75]} /></mesh>
          <mesh rotation={[0, 0, -Math.PI / 2]} position={[-0.006, 0, 0]} material={VEHICLE_MATS.brass}><torusGeometry args={[0.0273, 0.002, 4, 20]} /></mesh>
          <mesh position={[0.024, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={VEHICLE_MATS.iron}><cylinderGeometry args={[0.0015, 0.0015, 0.04, 4]} /></mesh>
          <mesh position={[0.045, 0, 0]} material={VEHICLE_MATS.copper}><sphereGeometry args={[0.005, 8, 6]} /></mesh>
        </group>
      </group>
    </group>
  );
}

/** How high the flywheel's shaft is: over the frame, its rim clear of the mudguards. */
const FLY_Y = 0.04;

/** The drone bay's deck height, the same on every design. */
const BAY_Y = vehicleGeom(DEFAULT_DESIGN).bayY;

/**
 * The vehicle's fittings that every design shares, each in its own frame: drawn for all vehicles
 * at once, a draw per material (see batching.tsx), where VehicleModel puts an `Instance` of each.
 * A design's sizes move and scale them there. The rest of the hull, which depends on the design,
 * is baked per vehicle.
 */
/** The water tank's drum: radius and length (world units), on the bin's place. */
const TANK = { r: 0.095, len: 0.2, y: 0.105 };
/** The tank's sight window on its near side, between its bands: the opening, bezel, and where its face stands out to. */
/** What a removed vehicle's tank reads for its velocity (its body is gone). */
const STILL_WATER = { x: 0, y: 0 };
const TANK_SIGHT = { w: 0.06, h: 0.11, f: 0.01, z: TANK.r + 0.01 };

const VEHICLE_KIT: Record<string, ReactNode> = {
  // The water tank: a riveted iron drum on its side with domed ends and brass bands, on a cradle,
  // a filler cap on top and the hose reel at its back end (the hose itself is drawn as it pays out)
  tank: (
    <>
      <mesh position={[0, TANK.y, 0]} rotation={[0, 0, Math.PI / 2]} material={VEHICLE_MATS.iron}><cylinderGeometry args={[TANK.r, TANK.r, TANK.len, 18]} /></mesh>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * TANK.len / 2, TANK.y, 0]} scale={[0.35, 1, 1]} material={VEHICLE_MATS.iron}><sphereGeometry args={[TANK.r, 16, 10]} /></mesh>
      ))}
      {[-0.065, 0.065].map((x) => (
        <mesh key={x} position={[x, TANK.y, 0]} rotation={[0, 0, Math.PI / 2]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[TANK.r + 0.004, TANK.r + 0.004, 0.014, 18]} /></mesh>
      ))}
      {[-0.07, 0.07].map((x) => <mesh key={x} position={[x, 0.012, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.03, 0.03, 0.17]} /></mesh>)}
      <mesh position={[0.03, TANK.y + TANK.r + 0.01, 0]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.02, 0.024, 0.025, 10]} /></mesh>
      {/* The sight window on its near side, its housing reaching back into the drum (the water is the vehicle's own) */}
      <group position={[0, TANK.y, TANK_SIGHT.z]}>
        <SightFrame w={TANK_SIGHT.w} h={TANK_SIGHT.h} f={TANK_SIGHT.f} depth={0.05} body={VEHICLE_MATS.iron} trim={VEHICLE_MATS.brass} />
      </group>
      {/* The hose reel: a drum between two cheeks, the hose wound on it */}
      <group position={[-0.15, 0.1, 0]}>
        {[-0.035, 0.035].map((z) => <mesh key={z} position={[0, 0, z]} rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.frame}><cylinderGeometry args={[0.045, 0.045, 0.008, 14]} /></mesh>)}
        <mesh rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.tyre}><cylinderGeometry args={[0.033, 0.033, 0.06, 14]} /></mesh>
        <mesh position={[0.04, -0.03, 0]} rotation={[0, 0, 0.6]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.05, 0.012, 0.012]} /></mesh>
      </group>
    </>
  ),
  // The rusty boilers (see BOILERS), with copper end caps and faint field coils
  boiler: boilerKit(BOILERS.light),
  boilerHeavy: boilerKit(BOILERS.heavy),
  // A stack with its crown
  stack: (
    <>
      <mesh position={[0, 0.31, -0.03]} material={VEHICLE_MATS.frame}><cylinderGeometry args={[0.024, 0.028, 0.12, 10]} /></mesh>
      <mesh position={[0, 0.385, -0.03]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.042, 0.024, 0.04, 10]} /></mesh>
    </>
  ),
  finial: <Finial height={1} />,
  // The heavy engine's flywheel, as a mill engine's is cast: a heavy flat-faced rim carrying
  // most of the weight, its face turned bright, on six slim tapered spokes of oval section from
  // a deep hub keyed to the shaft (the shaft's bearing is on the frame: see VehicleModel)
  flywheel: (
    <>
      <mesh position={[0, 0, -FLYWHEEL.face / 2]} geometry={FLYWHEEL.rim} material={VEHICLE_MATS.cast} />
      {[-1, 1].map((sz) => <mesh key={sz} position={[0, 0, sz * (FLYWHEEL.face / 2 + 0.0005)]} rotation={[sz < 0 ? Math.PI : 0, 0, 0]} material={VEHICLE_MATS.turned}><ringGeometry args={[FLYWHEEL.r - 0.004, FLYWHEEL.r, 40]} /></mesh>)}
      {Array.from({ length: 6 }, (_, n) => {
        const a = (n / 6) * Math.PI * 2, len = FLYWHEEL.inner - FLYWHEEL.hub + 0.004, mid = (FLYWHEEL.inner + FLYWHEEL.hub) / 2;
        return (
          <mesh key={n} position={[Math.cos(a) * mid, Math.sin(a) * mid, 0]} rotation={[0, 0, a - Math.PI / 2]} scale={[1, 1, 0.55]} material={VEHICLE_MATS.cast}>
            <cylinderGeometry args={[0.0042, 0.0065, len, 8]} />
          </mesh>
        );
      })}
      <mesh rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.cast}><cylinderGeometry args={[FLYWHEEL.hub, FLYWHEEL.hub, FLYWHEEL.face * 1.6, 16]} /></mesh>
      <mesh position={[0, 0, FLYWHEEL.face * 0.8 + 0.001]} material={VEHICLE_MATS.turned}><ringGeometry args={[0.006, FLYWHEEL.hub, 16]} /></mesh>
      {/* The shaft's end and its key */}
      <mesh position={[0, 0, FLYWHEEL.face * 0.8 + 0.004]} rotation={[Math.PI / 2, 0, 0]} material={ELECTRO.chrome}><cylinderGeometry args={[0.006, 0.006, 0.008, 10]} /></mesh>
      <mesh position={[0, 0.0085, FLYWHEEL.face * 0.8 + 0.002]} material={VEHICLE_MATS.brass}><boxGeometry args={[0.004, 0.005, 0.006]} /></mesh>
    </>
  ),
  // The deck stand every design carries: a riveted deck on four posts over the boiler, its edges
  // hazard-striped
  bayStand: (
    <>
      <mesh material={VEHICLE_MATS.frame}><boxGeometry args={[0.3, 0.014, 0.28]} /></mesh>
      <mesh position={[0, -0.012, 0]} material={VEHICLE_MATS.iron}><boxGeometry args={[0.26, 0.012, 0.24]} /></mesh>
      {[-1, 1].flatMap((sx) => [-1, 1].map((sz) => (
        <mesh key={`${sx}${sz}`} position={[sx * 0.125, (BODY_TOP - BAY_Y) / 2, sz * 0.125]} material={VEHICLE_MATS.copper}><cylinderGeometry args={[0.008, 0.008, BAY_Y - BODY_TOP, 6]} /></mesh>
      )))}
      {Array.from({ length: 6 }, (_, n) => (
        <mesh key={`s${n}`} position={[-0.125 + n * 0.05, 0.002, 0.145]} material={n % 2 ? DEPOT_MATS.black : DEPOT_MATS.stripe}><boxGeometry args={[0.05, 0.016, 0.01]} /></mesh>
      ))}
    </>
  ),
  // A drone bay on the stand: the glowing landing ring and charging contacts (its pilot lamp is
  // the vehicle's own)
  bay: (
    <>
      <GlowRing radius={0.085} tube={0.006} position={[0, 0.009, 0]} />
      {[-0.05, 0.05].map((x) => <mesh key={x} position={[x, 0.012, 0]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.012, 0.014, 0.01, 8]} /></mesh>)}
    </>
  ),
  // The circuit panel behind the boiler, in the base's style (see BrainPanel): a dense board in a
  // riveted brass frame, its core chip pulsing violet and lamps blinking, on an iron cabinet with a
  // little radar dish sweeping round on top
  panel: (
    <>
      <mesh position={[0, 0.085, 0.01]} material={VEHICLE_MATS.iron}><boxGeometry args={[0.12, 0.17, 0.16]} /></mesh>
      <mesh position={[0, 0.173, 0.01]} material={VEHICLE_MATS.brass}><boxGeometry args={[0.13, 0.006, 0.17]} /></mesh>
      {/* Set high on it, clear of a heavy-duty frame's bigger rear mudguard */}
      <group position={[0, 0.1, 0.094]} scale={0.55}><BrainPanel position={[0, 0, 0]} w={0.2} h={0.2} seed={9} density={3} /></group>
      <RadarDish position={[0, 0.176, 0.01]} />
    </>
  ),
  // Mudguards (see guardKit); the long chassis's are shorter, so its double rear axle's pair clear each other
  guard: guardKit(GUARD.span),
  guardShort: guardKit(GUARD.shortSpan),
  // A hubless wheel: a tyre round an open rim, turning on the mudguard's fixed inner ring; the
  // tread shows it roll
  wheel: (
    <>
      {[0.2, -0.2].map((z) => (
        <group key={z} position={[0, 0, z]}>
          <mesh material={VEHICLE_MATS.tyre}><torusGeometry args={[0.105, 0.035, 10, 28]} /></mesh>
          <mesh material={VEHICLE_MATS.brass}><torusGeometry args={[0.075, 0.007, 5, 28]} /></mesh>
          {Array.from({ length: 14 }, (_, k) => {
            const a = (k / 14) * Math.PI * 2;
            return <mesh key={k} position={[Math.cos(a) * 0.131, Math.sin(a) * 0.131, 0]} rotation={[0, 0, a]} material={VEHICLE_MATS.tyre}><boxGeometry args={[0.016, 0.016, 0.062]} /></mesh>;
          })}
        </group>
      ))}
    </>
  ),
  // The dump bucket, and the large bin's deep hopper (see bucketKit)
  bucket: bucketKit(false),
  hopper: bucketKit(true),
  // The drill's boom: two side plates from inside the hull out to the pivot, and the lamp's bezel
  boom: (
    <>
      {[-1, 1].map((sz) => (
        <mesh key={sz} position={[-0.15, -0.03, sz * 0.066]} rotation={[0, 0, Math.atan2(0.06, 0.3)]} material={VEHICLE_MATS.paint}><boxGeometry args={[0.32, 0.05, 0.014]} /></mesh>
      ))}
      <mesh position={[-0.2, -0.04, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.03, 0.03, 0.12]} /></mesh>
      <mesh position={[-0.12, -0.035, 0.083]} rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.brass}><torusGeometry args={[0.024, 0.006, 6, 14]} /></mesh>
    </>
  ),
  // The arm at the pivot, with field coils round the drive collar
  arm: (
    <>
      <mesh position={[0.03, 0, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.1, 0.06, 0.12]} /></mesh>
      <mesh rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.hinge}><cylinderGeometry args={[0.04, 0.04, 0.16, 12]} /></mesh>
      <mesh position={[0.065, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={ELECTRO.copper}><cylinderGeometry args={[0.07, 0.07, 0.03, 12]} /></mesh>
      <GlowRing radius={0.072} tube={0.007} position={[0.065, 0, 0]} rotation={[0, Math.PI / 2, 0]} />
    </>
  ),
  // The heavy drill's second coil
  armCoil: (
    <>
      <mesh position={[0.025, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={ELECTRO.copper}><cylinderGeometry args={[0.062, 0.062, 0.026, 12]} /></mesh>
      <GlowRing radius={0.064} tube={0.006} position={[0.025, 0, 0]} rotation={[0, Math.PI / 2, 0]} />
    </>
  ),
  // The tricone bit (see TRICONE), but for its cones
  bit: (
    <>
      {/* Threaded pin screwed into the drive collar, and the shoulder it seats against */}
      <mesh position={[-0.01, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.body}><cylinderGeometry args={[0.045, 0.05, 0.06, 16]} /></mesh>
      {[-0.034, -0.022, -0.01, 0.002].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, Math.PI / 2, 0]} material={TRICONE.mats.body}><torusGeometry args={[0.048, 0.004, 4, 20]} /></mesh>)}
      <mesh position={[0.03, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.dark}><cylinderGeometry args={[0.075, 0.075, 0.02, 20]} /></mesh>
      {/* The forged body */}
      <mesh position={[0.085, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.body}><cylinderGeometry args={[0.105, 0.085, 0.09, 18]} /></mesh>
      {[0, 1, 2].map((n) => (
        <group key={n} rotation={[(n * Math.PI * 2) / 3, 0, 0]}>
          {/* A leg running forward to its journal, its shirttail wrapping the cone's heel */}
          <mesh position={[0.17, 0.122, 0]} rotation={[0, 0, -0.12]} material={TRICONE.mats.body}><boxGeometry args={[0.16, 0.036, 0.075]} /></mesh>
          <mesh position={[0.245, 0.118, 0]} rotation={[0, 0, -0.6]} material={TRICONE.mats.body}><boxGeometry args={[0.04, 0.03, 0.07]} /></mesh>
          {/* A jet nozzle between this leg and the next */}
          <group rotation={[Math.PI / 3, 0, 0]}>
            <mesh position={[0.15, 0.065, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.dark}><cylinderGeometry args={[0.013, 0.015, 0.05, 10]} /></mesh>
            <mesh position={[0.177, 0.065, 0]} rotation={[0, Math.PI / 2, 0]} material={VEHICLE_MATS.brass}><torusGeometry args={[0.011, 0.003, 4, 12]} /></mesh>
          </group>
        </group>
      ))}
    </>
  ),
  // The light drill's bit: the same shank and shoulder, and on it a single long studded cone
  head: (
    <>
      <mesh position={[-0.01, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.body}><cylinderGeometry args={[0.045, 0.05, 0.06, 16]} /></mesh>
      {[-0.034, -0.022, -0.01, 0.002].map((x) => <mesh key={x} position={[x, 0, 0]} rotation={[0, Math.PI / 2, 0]} material={TRICONE.mats.body}><torusGeometry args={[0.048, 0.004, 4, 20]} /></mesh>)}
      <mesh position={[0.03, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.dark}><cylinderGeometry args={[0.075, 0.075, 0.02, 20]} /></mesh>
      <mesh position={[0.06, 0, 0]} rotation={[0, 0, Math.PI / 2]} material={TRICONE.mats.body}><cylinderGeometry args={[0.09, 0.08, 0.04, 20]} /></mesh>
      <group position={[0.08, 0, 0]} rotation={[0, 0, -Math.PI / 2]}>
        <mesh geometry={TRICONE.head.cone} material={TRICONE.mats.cone} />
        <mesh geometry={TRICONE.head.inserts} material={TRICONE.mats.carbide} />
      </group>
    </>
  ),
  // A cone, pointing in and forward, studded with carbide buttons
  cone: (
    <>
      <mesh geometry={TRICONE.cone} material={TRICONE.mats.cone} />
      <mesh geometry={TRICONE.inserts} material={TRICONE.mats.carbide} />
    </>
  ),
};

/**
 * The light-duty frame: a Warren truss down each side, copper chords and diagonals welded at the
 * nodes, tied across by iron cross-members, so it reads as light next to the heavy one's solid
 * beam. It fills the same box (top 0.01, bottom -0.07, 0.34 deep) and is baked into the hull.
 */
const TRUSS = { top: 0.003, bottom: -0.063, bar: 0.014, z: 0.163, panel: 0.09 };
function TrussFrame({ hw }: { hw: number }) {
  const { top, bottom, bar, z, panel } = TRUSS, len = 2 * hw + 0.02, n = Math.max(2, Math.round(len / panel)), pw = len / n, h = top - bottom;
  const node = (k: number) => -len / 2 + k * pw, diag = Math.hypot(pw, h), ang = Math.atan2(h, pw);
  return (
    <>
      {[-z, z].map((sz) => (
        <group key={sz} position={[0, 0, sz]}>
          {[top, bottom].map((y) => <mesh key={y} position={[0, y, 0]} material={VEHICLE_MATS.copper}><boxGeometry args={[len, bar, bar]} /></mesh>)}
          {[-len / 2 + bar / 2, len / 2 - bar / 2].map((x) => <mesh key={x} position={[x, (top + bottom) / 2, 0]} material={VEHICLE_MATS.copper}><boxGeometry args={[bar, h, bar]} /></mesh>)}
          {Array.from({ length: n }, (_, k) => (
            <mesh key={k} position={[node(k) + pw / 2, (top + bottom) / 2, 0]} rotation={[0, 0, k % 2 ? -ang : ang]} material={VEHICLE_MATS.copper}><boxGeometry args={[diag, bar * 0.7, bar * 0.7]} /></mesh>
          ))}
          {/* Weld bosses at the top nodes */}
          {Array.from({ length: n + 1 }, (_, k) => k % 2 === 0 && <mesh key={`b${k}`} position={[node(k), top, Math.sign(sz) * bar * 0.6]} material={VEHICLE_MATS.brass}><sphereGeometry args={[0.007, 6, 4]} /></mesh>)}
        </group>
      ))}
      {/* Cross-members at every other node, top and bottom */}
      {Array.from({ length: n + 1 }, (_, k) => k % 2 === 0 && [top, bottom].map((y) => (
        <mesh key={`${k}${y}`} position={[Math.max(-len / 2 + bar / 2, Math.min(len / 2 - bar / 2, node(k))), y, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[bar, bar, 2 * z]} /></mesh>
      )))}
    </>
  );
}

/**
 * The hull's parts that depend on the design (see VehicleModel, which bakes them): the frame, the
 * painted body and its lining, the flywheel's bearing, the saddles under the boiler, the bay's
 * pilot lamp and, unless `sparks` is off (the hologram's), the sparks along the lining.
 */
function HullParts({ design: d, bayLamp, sparks = true }: { design: VehicleDesign; bayLamp?: Ref<THREE.MeshBasicMaterial>; sparks?: boolean }) {
  const g = vehicleGeom(d), hw = g.hw, fx = g.foreX, heavyEngine = d.engine === 'heavy', heavyFrame = d.frame === 'heavy';
  const boiler = BOILERS[heavyEngine ? 'heavy' : 'light'];
  const bodyBack = g.binOnDeck ? -0.13 : -(hw - 0.14), bodyFront = hw - 0.1;
  // The saddles reach a little into the boiler, so they meet its curve.
  const saddleTop = 0.19 - boiler.r * boiler.scale + 0.012;
  return (
    <>
      {/* The frame: light duty a welded copper truss, heavy duty solid with a riveted iron
          I-beam under it, with gusset plates at its ends */}
      {heavyFrame ? (
        <>
          <mesh position={[0, -0.03, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[2 * hw + 0.02, 0.08, 0.34]} /></mesh>
          <mesh position={[0, -0.085, 0]} material={VEHICLE_MATS.iron}><boxGeometry args={[2 * hw - 0.08, 0.03, 0.3]} /></mesh>
          <mesh position={[0, -0.085, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[2 * hw - 0.1, 0.014, 0.34]} /></mesh>
          {[-1, 1].map((sx) => <mesh key={sx} position={[sx * (hw - 0.06), -0.06, 0.172]} rotation={[0, 0, sx * 0.6]} material={VEHICLE_MATS.iron}><boxGeometry args={[0.06, 0.05, 0.008]} /></mesh>)}
          {Array.from({ length: Math.round(hw * 20) }, (_, n) => (
            <mesh key={`r${n}`} position={[-hw + 0.06 + (n * (2 * hw - 0.12)) / Math.max(1, Math.round(hw * 20) - 1), -0.03, 0.171]} material={VEHICLE_MATS.brass}><sphereGeometry args={[0.008, 6, 4]} /></mesh>
          ))}
        </>
      ) : <TrussFrame hw={hw} />}
      <mesh position={[(bodyBack + bodyFront) / 2, BODY_TOP / 2, 0]} material={VEHICLE_MATS.paint}><boxGeometry args={[bodyFront - bodyBack, BODY_TOP, 0.3]} /></mesh>
      {/* Brass lining */}
      <mesh position={[(bodyBack + hw - 0.1) / 2, BODY_TOP / 2, 0.151]} material={VEHICLE_MATS.brass}><boxGeometry args={[hw - 0.13 - bodyBack - 0.03, 0.006, 0.004]} /></mesh>
      {/* The flywheel's bearing: an iron pedestal bolted to the frame's side and standing up
          the body's, a brass cap over the shaft running out through it */}
      {heavyEngine && (
        <>
          <mesh position={[g.flywheelX, FLY_Y - 0.045, 0.166]} material={VEHICLE_MATS.iron}><boxGeometry args={[0.04, 0.11, 0.024]} /></mesh>
          <mesh position={[g.flywheelX, FLY_Y, 0.18]} rotation={[Math.PI / 2, 0, 0]} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.013, 0.013, 0.006, 12]} /></mesh>
          {[-1, 1].map((sy) => <mesh key={sy} position={[g.flywheelX, FLY_Y - 0.045 + sy * 0.04, 0.179]} material={VEHICLE_MATS.brass}><sphereGeometry args={[0.0035, 6, 4]} /></mesh>)}
        </>
      )}
      {[bodyBack + 0.01, hw - 0.11].map((x) => (
        <mesh key={x} position={[x, BODY_TOP / 2, 0.152]} material={VEHICLE_MATS.brass}><sphereGeometry args={[0.011, 8, 6]} /></mesh>
      ))}
      {/* Saddles from the body up to the boiler, and a third under the heavy engine's, which runs further back */}
      {(heavyEngine ? [-0.1, 0.03, 0.22] : [0.03, 0.22]).map((x) => <mesh key={x} position={[x + fx, (BODY_TOP + saddleTop) / 2, 0]} material={VEHICLE_MATS.frame}><boxGeometry args={[0.035, saddleTop - BODY_TOP, 0.15]} /></mesh>)}
      {/* The bay's pilot lamp (see VEHICLE_KIT.bay for the rest of it) */}
      {d.droneBay && <mesh position={[g.bayX + 0.13, g.bayY + 0.02, 0.13]}><sphereGeometry args={[0.014, 8, 6]} /><meshBasicMaterial ref={bayLamp} /></mesh>}
      {sparks && <SurfaceSparks every={5} size={0.007} paths={[
        [[bodyBack + 0.03, BODY_TOP / 2, 0.154], [hw - 0.13, BODY_TOP / 2, 0.154]],
        arcPath([g.boilerX - 0.005, 0.19, 0], boiler.r * boiler.scale + 0.008, -Math.PI / 2, Math.PI / 2, 'yz', 12),
      ]} />}
    </>
  );
}

/**
 * A steam-driven mining vehicle: a riveted hull with a brass boiler and stack, a spinning drill on
 * a tilting arm with a cyclops lamp at the front, and a bucket at the back that visibly fills. It
 * turns around as its turn style has it (see turnPoses). The wheels are separate rigid bodies,
 * drawn where they are. It's built to its design (see VehicleDesign): a long chassis stretches the
 * hull back over a double rear axle and carries the bucket on its frame over it, a light-duty
 * frame is a copper truss and a heavy-duty one solid with a riveted I-beam under it and bigger
 * rear tyres, the large bin is a
 * bigger tub built up into a hopper, the heavy drill a bigger bit with a second coil, the heavy
 * engine a fatter, longer boiler with twin stacks and a flywheel on the frame, and a drone bay
 * is a landing deck on posts over the boiler (the stacks move back to clear it).
 */
function VehicleModel({ vehicle, game }: { vehicle: Vehicle; game: Game }) {
  const root = useRef<THREE.Group>(null!);
  const drill = useRef<THREE.Group>(null!);
  const bucket = useRef<THREE.Group>(null!);
  const arm = useRef<THREE.Group>(null!);
  const bit = useRef<THREE.Group>(null!);
  const cones = useRef<THREE.Group[]>([]);
  const fill = useRef<THREE.Mesh>(null!);
  const heap = useRef<THREE.Mesh>(null!);
  const heapMat = useRef<THREE.MeshStandardMaterial>(null!);
  const fillMat = useRef<THREE.MeshStandardMaterial>(null!);
  const eye = useRef<THREE.MeshBasicMaterial>(null!);
  const light = useRef<PooledLight>(null!);
  const marker = useRef<THREE.Mesh>(null!);
  const wheels = useRef<(THREE.Group | null)[]>([]);
  const fly = useRef<THREE.Group>(null);
  const guards = useRef<(THREE.Group | null)[]>([]);
  const bayLamp = useRef<THREE.MeshBasicMaterial>(null);
  const body = useRef<THREE.Group>(null!);
  const hull = useRef<THREE.Group>(null!);
  const jack = useRef<THREE.Group>(null!);
  const screw = useRef<THREE.Mesh>(null!);
  const slosh = useMemo(() => sloshing(() => (vehicle.removed ? STILL_WATER : vehicle.body.linvel()), () => Math.min(1, vehicle.water / Math.max(1e-6, vehicle.stats.tank))), [vehicle]);
  const hose = useRef<THREE.Group>(null!);
  const cable = useRef<THREE.Group>(null!);
  const aim = useRef<THREE.Group>(null!);
  const state = useMemo(() => ({ spin: 0, puff: 0, fly: 0, flySpeed: 0 }), []);
  const tank = vehicle.design.cargo === 'tank';
  const g = vehicle.geom, d = vehicle.design, hw = g.hw, designKey = JSON.stringify(d);
  const heavyEngine = d.engine === 'heavy';
  // The fittings are set out from the front (see vehicleGeom): the boiler, and its stacks clear of
  // a bay. (The hull's own parts are HullParts.)
  const stacks = g.stacks, boiler = BOILERS[heavyEngine ? 'heavy' : 'light'];
  useFrame(({ clock }, dt) => {
    if (vehicle.removed) return;
    const p = vehicle.body.translation();
    root.current.position.set(p.x, p.y, game.laneZ(vehicle));
    root.current.rotation.z = vehicle.body.rotation();
    // Each bucket upgrade draws it 10% bigger, and the large bin 30%, set further back so it clears the hull.
    const grow = (d.cargo === 'large' ? 1.3 : 1) * (1 + 0.1 * game.bucketLevel);
    const posed = turnPoses(vehicle, grow), mirror = Math.sign(posed.body.sx);
    setPose(body.current, posed.body);
    // A turn that moves only the ends (the turn demo's) leaves the hull drawn as for facing right;
    // its fittings swap ends with the drill, so the boiler stays at the front.
    const hullSide = posed.whole ? mirror : vehicle.facing;
    hull.current.scale.x = posed.whole ? 1 : vehicle.facing;
    setPose(drill.current, posed.drill);
    setPose(bucket.current, posed.bucket);
    jack.current.visible = posed.jack > 0.002;
    // The jack's screw reaches from the ground under the wheels up to the frame.
    screw.current.scale.y = -0.07 + posed.jack - (g.wheelY - g.wheelR);
    screw.current.position.y = screw.current.scale.y / 2;
    // Tucked in, the arm folds up against the hull.
    arm.current.rotation.z = 1.3 + (game.armAngle(vehicle) - 1.3) * posed.out;
    // The bit turns at about 50 rpm while it drills.
    state.spin += dt * (vehicle.drilling ? TRICONE.rpm * (Math.PI / 30) : 0);
    bit.current.rotation.x = state.spin;
    // Each cone rolls on its journal against the rock, a little faster than the bit and the other way.
    for (const c of cones.current) c.rotation.y = -state.spin * 1.4;
    // Being recovered, it fades into its hologram (drawn over it); most of the way, it's gone.
    body.current.visible = vehicle.ghost < 0.65;
    // The winch's cable, from the deck stand to its anchor; readied, a faint line toward the mouse.
    const w = vehicle.winch, mount = game.winchMount(vehicle);
    // (Preload's stand-ins aim theirs off to one side, so its line compiles with the rest.)
    const to = w.anchor ?? (w.aim && game.driving === vehicle ? game.pointer : w.aim && vehicle.id < 0 ? { x: mount.x + 1, y: mount.y } : null);
    const line = w.anchor ? cable.current : aim.current;
    cable.current.visible = !!w.anchor;
    aim.current.visible = !w.anchor && !!to;
    if (to) {
      let dx = to.x - mount.x, dy = to.y - mount.y, len = Math.hypot(dx, dy);
      if (!w.anchor && len > VEHICLE.winch.reach) { dx *= VEHICLE.winch.reach / len; dy *= VEHICLE.winch.reach / len; len = VEHICLE.winch.reach; }
      line.position.set(mount.x, mount.y, game.laneZ(vehicle));
      line.rotation.z = Math.atan2(dy, dx) - Math.PI / 2;
      line.scale.set(1, Math.max(0.001, len), 1);
    }
    // A tank's hose hangs straight down from the reel.
    if (tank) {
      const len = vehicle.hose.len, top = game.hoseTop(vehicle);
      hose.current.visible = len > 0.01;
      hose.current.position.set(top.x, top.y, game.laneZ(vehicle));
      hose.current.scale.set(1, Math.max(0.001, len), 1);
    }
    if (!tank) {
      const load = Math.min(1, bucketTotal(vehicle) / game.bucketCap(vehicle));
      // The load fills the tub from the floor, shaped to it (see fillGeometry); once it's a third
      // full a heap mounds up on top, spanning the tub at that height.
      const step = Math.round(load * FILL_STEPS);
      fill.current.visible = step > 0;
      if (step > 0) fill.current.geometry = fillGeometry(step);
      const level = (step / FILL_STEPS) * (BUCKET.h - 0.025), rear = BUCKET.floor[0] + (BUCKET.mouth[0] - BUCKET.floor[0]) * (level / BUCKET.h) + 0.012;
      heap.current.visible = load > 0.33;
      heap.current.scale.set((BUCKET.floor[1] - 0.012 - rear) / 2, 0.015 + 0.045 * (load - 0.33), BUCKET.d / 2 - 0.03);
      heap.current.position.set((BUCKET.floor[1] - 0.012 + rear) / 2, level, -0.005);
      let top = 0, most = 0;
      for (const [m, n] of Object.entries(vehicle.bucket)) if (n > most) { most = n; top = Number(m); }
      fillMat.current.color.set(SPOIL_COLORS[top] ?? '#5e4c3c');
      // Down in the tub the load is in its own shadow; a little self-light keeps it readable.
      fillMat.current.emissive.copy(fillMat.current.color).multiplyScalar(0.35);
      heapMat.current.color.copy(fillMat.current.color);
      heapMat.current.emissive.copy(fillMat.current.emissive);
    }
    const driven = game.driving === vehicle;
    // The lamp lights while it's driven, and always in the showroom, so the gallery isn't dark.
    const lit = driven || game.level === 'vehicles' || game.level === 'turns';
    eye.current.color.setRGB(lit ? 3 : 0.6, lit ? 2.2 : 0.4, lit ? 0.8 : 0.2);
    light.current.intensity = lit ? 2.5 : 0;
    marker.current.visible = driven;
    marker.current.position.y = (d.droneBay ? 0.68 : 0.5) + Math.sin(clock.elapsedTime * 4) * 0.03;
    // The wheels, in the body: where their bodies are on the hull, but for a whole-vehicle turn
    // along at their axles' places for the way it was facing (the middle axle's crossing over
    // is out of sight under it), and rolling as it goes.
    // Bigger rear tyres (a heavy-duty frame's) are drawn at the size their wheel is, or through a
    // whole-vehicle turn at the size for the way it was facing, like the axles.
    const a = vehicle.body.rotation(), ca = Math.cos(a), sa = Math.sin(a), set = posed.whole ? axleOffsets(g, mirror as 1 | -1) : null;
    const radii = set ? wheelRadii(g, mirror) : vehicle.wheelRs;
    vehicle.wheels.forEach((w, n) => {
      const wg = wheels.current[n];
      if (!wg) return;
      const wp = w.translation(), dx = wp.x - p.x, dy = wp.y - p.y, k = radii[n] / g.wheelR;
      wg.position.set(set ? mirror * set[n] : dx * ca + dy * sa, set ? axleY(g, radii[n]) : -dx * sa + dy * ca, 0);
      wg.rotation.z = mirror * (w.rotation() - a) - posed.roll / radii[n];
      wg.scale.set(k, k, 1);
    });
    guards.current.forEach((gr, n) => {
      if (!gr) return;
      const k = radii[n] / g.wheelR;
      gr.position.set(set ? mirror * set[n] : vehicle.axles[n], axleY(g, radii[n]), 0);
      gr.scale.set(k, k, 1);
    });
    // The heavy engine's flywheel spins up as the vehicle moves, to a top speed, and runs down
    // slowly once it stops. It always turns clockwise as seen, forward or reverse, so its turn is
    // set against the hull's mirroring.
    if (fly.current) {
      const target = Math.min(FLYWHEEL.top, Math.abs(vehicle.body.linvel().x) * FLYWHEEL.perSpeed);
      state.flySpeed = target > state.flySpeed ? Math.min(target, state.flySpeed + FLYWHEEL.spinUp * dt) : Math.max(target, state.flySpeed - FLYWHEEL.runDown * dt);
      state.fly -= state.flySpeed * dt;
      fly.current.rotation.z = state.fly * hullSide;
    }
    // The bay's pilot lamp: green with its drone aboard, amber while it's out, dim with none.
    if (bayLamp.current) {
      const crew = game.bayDrone(vehicle), blink = Math.sin(clock.elapsedTime * 3) > 0 ? 1 : 0.4;
      if (!crew) bayLamp.current.color.setRGB(0.25, 0.2, 0.12);
      else if (crew.state === 'docked') bayLamp.current.color.setRGB(0.3, 2.2, 0.5);
      else bayLamp.current.color.setRGB(2.4 * blink, 1.2 * blink, 0);
    }
    // The stack puffs while it drives or drills.
    state.puff -= dt;
    if (driven && (game.drive.throttle || vehicle.drilling) && state.puff <= 0 && game.gpu) {
      state.puff = 0.25;
      const lx = stacks[0] * hullSide, ly = 0.41;
      game.gpu.burst(p.x + lx * Math.cos(a) - ly * Math.sin(a), p.y + lx * Math.sin(a) + ly * Math.cos(a), 3, ParticleKind.Steam, 0.4, 0.03);
    }
  });
  return (
    <>
      <group ref={root}>
        {/* The whole model, as a turn moves it (see turnPoses) */}
        <group ref={body}>
          {/* Hull: riveted frame and a thin painted body lined in brass, a rusty boiler on saddles
              with a crowned stack and its quantum core behind a flanged window, a circuit panel
              behind it, and finials on the back corners. Faint field coils round the boiler; now and then a spark runs
              along the lining or round a coil. What depends on the design is baked into a few
              meshes; the fittings every design shares are drawn for all vehicles at once (see
              VEHICLE_KIT). */}
          <group ref={hull}>
            <Baked deps={designKey}>
              <HullParts design={d} bayLamp={bayLamp} />
            </Baked>
            {/* The core's glow out of its window in the boiler (the instanced window has no lamp) */}
            <PoolLight position={[g.coreX, 0.19, boiler.r * boiler.scale + 0.1]} color="#b48aff" distance={0.9} decay={1.6} intensity={0.3} />
            {/* The boiler, fatter and longer for the heavy engine */}
            <Instance part={heavyEngine ? 'boilerHeavy' : 'boiler'} position={[g.boilerX, 0.19, 0]} scale={boiler.scale} />
            {stacks.map((x) => <Instance key={x} part="stack" position={[x, 0, 0]} />)}
            {/* The heavy engine's flywheel on the frame's near side, between the wheels, turning with them */}
            {heavyEngine && <group ref={fly} position={[g.flywheelX, FLY_Y, 0.193]}><Instance part="flywheel" /></group>}
            {/* Finials on the back corners, where there's no bucket riding over them */}
            {!g.binOnDeck && [-1, 1].map((sz) => <Instance key={sz} part="finial" position={[-(hw - 0.16), BODY_TOP, sz * 0.125]} scale={0.05} />)}
            {/* The circuit panel, behind the boiler */}
            <Instance part="panel" position={[g.panelX, BODY_TOP, 0]} />
            {/* The deck stand, a landing ring on it with a drone bay */}
            <Instance part="bayStand" position={[g.bayX, g.bayY, 0]} />
            {d.droneBay && <Instance part="bay" position={[g.bayX, g.bayY, 0]} />}
          </group>
          {/* Mudguards over the wheels; they follow their axles (the long chassis's middle one moves) */}
          {g.wheelXs.map((wx, n) => (
            <group key={n} ref={(el) => { guards.current[n] = el; }} position={[wx, g.wheelY, 0]}><Instance part={g.wheelXs.length > 2 ? 'guardShort' : 'guard'} /></group>
          ))}
          {/* Dump bucket at the back, filling with what the drill cuts */}
          <group ref={bucket}>
            {tank ? (
              <>
                <Instance part="tank" />
                {/* The water aboard, seen through the sight window, sloshing as it drives */}
                <group position={[0, TANK.y, TANK_SIGHT.z]}><SightWater w={TANK_SIGHT.w} h={TANK_SIGHT.h} read={slosh} /></group>
              </>
            ) : (
              <>
                <Instance part={d.cargo === 'large' ? 'hopper' : 'bucket'} />
                <group position={[0, 0.01, 0]}>
                  <mesh ref={fill} geometry={fillGeometry(1)}><meshStandardMaterial ref={fillMat} roughness={0.95} /></mesh>
                  <mesh ref={heap}><sphereGeometry args={[1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2]} /><meshStandardMaterial ref={heapMat} roughness={0.95} /></mesh>
                </group>
              </>
            )}
          </group>
          {/* The drill: a boom out to the pivot, with the lamp on its side; at the pivot the arm tilts
              the bit (see armAngle), and the bit turns: the light drill's single cone whole, the
              heavy one's tricone with each cone rolling on its journal */}
          <group ref={drill}>
            <Instance part="boom" />
            <mesh position={[-0.12, -0.035, 0.086]}><sphereGeometry args={[0.02, 10, 8]} /><meshBasicMaterial ref={eye} /></mesh>
            <PoolLight ref={light} position={[0.08, 0.08, 0.3]} color="#ffe0a8" distance={4} decay={1.4} intensity={0} />
            {/* A hauler with no drill keeps the boom for its lamp, and nothing on the end of it */}
            <group ref={arm} scale={d.drill === 'heavy' ? 1.18 : 1} visible={d.drill !== 'none'}>
              <Instance part="arm" />
              {d.drill === 'heavy' && <Instance part="armCoil" />}
              <group ref={bit} position={[0.08, 0, 0]}>
                {d.drill === 'light' && <Instance part="head" />}
                {d.drill === 'heavy' && <Instance part="bit" />}
                {d.drill === 'heavy' && [0, 1, 2].map((n) => (
                  <group key={n} rotation={[(n * Math.PI * 2) / 3, 0, 0]}>
                    <group position={[0.245, 0.092, 0]} rotation={[0, 0, -(Math.PI / 2 + TRICONE.journal)]}>
                      <group ref={(g) => { if (g) cones.current[n] = g; }}><Instance part="cone" /></group>
                    </group>
                  </group>
                ))}
              </group>
            </group>
          </group>
          {vehicle.wheels.map((_, n) => <group key={n} ref={(g) => { wheels.current[n] = g; }}><Instance part="wheel" /></group>)}
        </group>
        {/* The jack a turntable turn lifts it on: a brass screw on an iron foot */}
        <group ref={jack} position={[0, g.wheelY - g.wheelR, 0]} visible={false}>
          <mesh position={[0, 0.01, 0]} material={VEHICLE_MATS.iron}><boxGeometry args={[0.16, 0.02, 0.16]} /></mesh>
          <mesh ref={screw} material={VEHICLE_MATS.brass}><cylinderGeometry args={[0.028, 0.034, 1, 10]} /></mesh>
        </group>
        {/* "You're driving this one" marker */}
        <mesh ref={marker} rotation={[0, 0, Math.PI]}><coneGeometry args={[0.06, 0.1, 3]} /><meshBasicMaterial color={[0.4, 2.4, 3]} /></mesh>
        {/* Just built (or refitted): its hologram fading as it phases in; being recovered, fading in over it */}
        <VehicleHologram key={designKey} pick={vehicle.id >= 0 ? vehicle.id : undefined} design={d} fade={() => Math.max(1 - vehicle.age / VEHICLE.phaseIn, vehicle.ghost)} facing={() => vehicle.facing} />
      </group>
      {/* The winch's cable, in the world: `scale.y` long, from the deck stand toward its anchor */}
      <group ref={cable} visible={false}>
        <mesh position={[0, 0.5, 0]} material={VEHICLE_MATS.tyre}><cylinderGeometry args={[0.007, 0.007, 1, 6]} /></mesh>
      </group>
      <group ref={aim} visible={false}>
        <mesh position={[0, 0.5, 0]}><cylinderGeometry args={[0.005, 0.005, 1, 6]} /><meshBasicMaterial color={[2.4, 1.5, 0.4]} transparent opacity={0.6} /></mesh>
      </group>
      {/* A tank's hose, in the world: hanging from its reel, `scale.y` paid out */}
      <group ref={hose} visible={false}>
        <mesh position={[0, -0.5, 0]} material={VEHICLE_MATS.tyre}><cylinderGeometry args={[0.012, 0.012, 1, 8]} /></mesh>
      </group>
    </>
  );
}

/** Each design's hologram shape (see VehicleShape), merged once and kept. */
const SHAPES = new Map<string, THREE.BufferGeometry>();

/** A part from VEHICLE_KIT drawn in place, for VehicleShape (the model draws them instanced). */
const Kit = ({ part, ...props }: { part: string; position?: [number, number, number]; rotation?: [number, number, number]; scale?: number | [number, number, number] }) => (
  <group {...props}>{VEHICLE_KIT[part]}</group>
);

/**
 * A vehicle of `design` at rest, every part where VehicleModel puts it (facing right, drill level,
 * on its wheels), with nothing animated: what its hologram is made from.
 */
function VehicleShape({ design: d }: { design: VehicleDesign }) {
  const g = vehicleGeom(d), radii = wheelRadii(g, 1), heavyEngine = d.engine === 'heavy', boiler = BOILERS[heavyEngine ? 'heavy' : 'light'];
  const grow = d.cargo === 'large' ? 1.3 : 1, bx = g.binOnDeck ? g.bucketX : g.bucketX + (grow - 1) * 0.12;
  return (
    <>
      <HullParts design={d} sparks={false} />
      <Kit part={heavyEngine ? 'boilerHeavy' : 'boiler'} position={[g.boilerX, 0.19, 0]} scale={boiler.scale} />
      {g.stacks.map((x) => <Kit key={x} part="stack" position={[x, 0, 0]} />)}
      {heavyEngine && <Kit part="flywheel" position={[g.flywheelX, FLY_Y, 0.193]} />}
      {!g.binOnDeck && [-1, 1].map((sz) => <Kit key={sz} part="finial" position={[-(g.hw - 0.16), BODY_TOP, sz * 0.125]} scale={0.05} />)}
      <Kit part="panel" position={[g.panelX, BODY_TOP, 0]} />
      <Kit part="bayStand" position={[g.bayX, g.bayY, 0]} />
      {d.droneBay && <Kit part="bay" position={[g.bayX, g.bayY, 0]} />}
      {g.wheelXs.map((wx, n) => {
        const k = radii[n] / g.wheelR, y = axleY(g, radii[n]);
        return (
          <group key={n}>
            <Kit part={g.wheelXs.length > 2 ? 'guardShort' : 'guard'} position={[wx, y, 0]} scale={[k, k, 1]} />
            <Kit part="wheel" position={[wx, y, 0]} scale={[k, k, 1]} />
          </group>
        );
      })}
      <Kit part={d.cargo === 'tank' ? 'tank' : d.cargo === 'large' ? 'hopper' : 'bucket'} position={[-bx, g.bucketY, 0]} scale={grow} />
      <group position={[g.pivotX, g.pivotY, 0]}>
        <Kit part="boom" />
        {d.drill !== 'none' && (
          <group scale={d.drill === 'heavy' ? 1.18 : 1}>
            <Kit part="arm" />
            {d.drill === 'heavy' && <Kit part="armCoil" />}
            <group position={[0.08, 0, 0]}>
              {d.drill === 'light' && <Kit part="head" />}
              {d.drill === 'heavy' && <Kit part="bit" />}
              {d.drill === 'heavy' && [0, 1, 2].map((n) => (
                <group key={n} rotation={[(n * Math.PI * 2) / 3, 0, 0]}>
                  <Kit part="cone" position={[0.245, 0.092, 0]} rotation={[0, 0, -(Math.PI / 2 + TRICONE.journal)]} />
                </group>
              ))}
            </group>
          </group>
        )}
      </group>
    </>
  );
}

const holoAt = new THREE.Vector3(), holoScale = new THREE.Vector3();

/**
 * A vehicle of `design` as a hologram: its real model's shape (see VehicleShape), merged into one
 * mesh the first time that design is shown. A depot shows one while it builds or refits a
 * vehicle, built up from the ground as the job goes (`build`, 0-1: a bright line rising through
 * it, solid below, a faint outline above); a new vehicle fades out of one as it phases in. `fade`
 * (0-1), `facing` and `build` are read every frame. Key it by the design: its shape is made once.
 */
function VehicleHologram({ design, fade, facing, build, pick }: { design: VehicleDesign; fade: () => number; facing: () => number; build?: () => number; pick?: number }) {
  const group = useRef<THREE.Group>(null!);
  // Picking a vehicle hits this, its whole model in one mesh, hidden or not (see usePick).
  usePick(group, 'vehicle', pick ?? -1, pick !== undefined);
  const src = useRef<THREE.Group>(null);
  const holo = useMemo(() => hologramMaterial(), []);
  const key = JSON.stringify(design);
  const [shape, setShape] = useState(() => SHAPES.get(key) ?? null);
  useLayoutEffect(() => {
    if (shape || !src.current) return;
    const merged = mergeShape(src.current);
    SHAPES.set(key, merged);
    setShape(merged);
  }, [shape, key]);
  useFrame(() => {
    const f = Math.max(0, Math.min(1, fade()));
    group.current.visible = f > 0.01;
    group.current.scale.x = facing();
    // The whole model's surfaces add up where they overlap, so it's drawn fainter than a building's.
    holo.fade(f * 0.4);
    // The build line, from the bottom of the wheels to the top of the model, in the world.
    const box = shape?.boundingBox;
    if (!build || !box) { holo.cut(Infinity); return; }
    group.current.getWorldPosition(holoAt);
    group.current.getWorldScale(holoScale);
    const b = Math.max(0, Math.min(1, build()));
    holo.cut(b >= 1 ? Infinity : holoAt.y + (box.min.y + b * (box.max.y - box.min.y)) * holoScale.y);
  });
  return (
    <group ref={group}>
      {shape ? <mesh geometry={shape} material={holo.material} />
        : <group ref={src} visible={false}><VehicleShape design={design} /></group>}
    </group>
  );
}

/** A depot at work: the vehicle it's building or refitting, as a hologram on its deck, built up from the ground as it goes. */
function DepotJob({ depot, game }: { depot: Depot; game: Game }) {
  const job = depot.job!, at = game.depotSpawn(depot, job.design);
  return (
    <group position={[at.x, at.y, Z_LANE]}>
      <VehicleHologram key={JSON.stringify(job.design)} design={job.design} fade={() => 0.8 + 0.2 * (depot.job?.progress ?? 1)} facing={() => 1}
        build={() => depot.job?.progress ?? 1} />
    </group>
  );
}
