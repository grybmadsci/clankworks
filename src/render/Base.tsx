import { useFrame } from '@react-three/fiber';
import { useMemo, useRef } from 'react';
import * as THREE from 'three/webgpu';
import { BAY, BAY_Z } from '../config';
import { HUB, PAD_X, WINGS } from '../game/base';
import { DEPLOY_TIME, type Game } from '../game/Game';
import { rustMaterial } from './materials';
import { BaseModel } from './baseModel';
import { PoolLight, type PooledLight } from './lightPool';
import { FaceScreen } from './face';
import { Stockpile, stockpilePreloadMeshes } from './stockpile';

// Bay coordinates: the base is drawn as if the slice were BAY deep and pushed back by BAY_Z (see config).
const Z_HUB = -BAY * 0.62;
const Z_ACTORS = -BAY * 0.45;
/** Just in front of the cavern's back wall, where everything is bolted on. */
const Z_WALL = -BAY + 0.03;

/** A horizontal arm from the back wall out to depth z, at (x, y). */
function WallArm({ x, y, z, r = 0.014 }: { x: number; y: number; z: number; r?: number }) {
  const len = z - Z_WALL;
  return (
    <>
      <mesh position={[x, y, Z_WALL + len / 2]} rotation={[Math.PI / 2, 0, 0]} material={M.darkIron}><cylinderGeometry args={[r, r, len, 8]} /></mesh>
      <mesh position={[x, y, Z_WALL]} rotation={[Math.PI / 2, 0, 0]} material={M.iron}><cylinderGeometry args={[r * 3, r * 3, 0.02, 10]} /></mesh>
    </>
  );
}

const mat = (color: string, metalness = 0.6, roughness = 0.45) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
// Worn, dusty metal: modest metalness and fairly rough, so it doesn't read as polished chrome.
const M = {
  iron: mat('#3b3530', 0.4, 0.75),
  darkIron: mat('#25221f', 0.4, 0.72),
  brass: mat('#b8934a', 0.55, 0.52),
  verdigris: mat('#5f8f7c', 0.4, 0.6),
  // Neglect: rust on the boiler's iron, verdigris on its copper ends.
  rustIron: rustMaterial('#3b3530', 0.75),
  rustDark: rustMaterial('#25221f', 0.5),
  verdigris2: rustMaterial('#ad6038', 0.5, ['#2f5a48', '#6aa486']),
  enamel: mat('#e8dcc0', 0.1, 0.4),
  black: mat('#141210', 0.3, 0.7),
};

/**
 * One of each mesh the base only shows once it has filled its stockpile, for the preload to
 * compile ahead (see Preload in Entities).
 */
export function basePreloadMeshes(): THREE.Object3D[] {
  return stockpilePreloadMeshes();
}

/** Lathe-turned profile (radius, height pairs), for domes, stacks and finials. */
function lathe(profile: [number, number][], segments = 24) {
  return new THREE.LatheGeometry(profile.map(([r, h]) => new THREE.Vector2(r, h)), segments);
}

/** 0 → 1 with a little overshoot, for parts snapping into place. */
const easeOutBack = (x: number) => 1 + 2.7 * (x - 1) ** 3 + 1.7 * (x - 1) ** 2;
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Show a group at a scale from 0 (hidden) to 1. */
function grow(g: THREE.Object3D, f: number) {
  g.visible = f > 0.001;
  g.scale.setScalar(Math.max(0.001, f));
}

/** Gas lamp on a wall bracket; flickers and lights the cavern warmly once `power()` is up. */
function Lantern({ x, z, h, power }: { x: number; z: number; h: number; power: () => number }) {
  const light = useRef<PooledLight>(null!);
  const flame = useRef<THREE.MeshBasicMaterial>(null!);
  const phase = useMemo(() => Math.random() * 10, []);
  const cap = useMemo(() => lathe([[0.001, 0.09], [0.05, 0.05], [0.075, 0.0]], 12), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime + phase;
    const f = 0.85 + Math.sin(t * 13) * 0.05 + Math.sin(t * 29) * 0.04 + (Math.random() - 0.5) * 0.05;
    const p = power();
    light.current.intensity = 3.2 * f * p;
    flame.current.color.setRGB(3.2 * f * p, 1.6 * f * p, 0.45 * f * p);
  });
  return (
    <group position={[x, 0, z]}>
      <group position={[-x, 0, -z]}><WallArm x={x} y={h + 0.27} z={z} /></group>
      <mesh position={[0, h + 0.24, 0]} material={M.darkIron}><cylinderGeometry args={[0.006, 0.006, 0.06, 4]} /></mesh>
      <mesh position={[0, h + 0.02, 0]} material={M.brass}><cylinderGeometry args={[0.05, 0.04, 0.03, 12]} /></mesh>
      <mesh position={[0, h + 0.1, 0]}><cylinderGeometry args={[0.045, 0.045, 0.13, 12]} /><meshBasicMaterial ref={flame} /></mesh>
      {[0, 1, 2, 3].map((n) => (
        <mesh key={n} position={[Math.cos(n * Math.PI / 2) * 0.05, h + 0.1, Math.sin(n * Math.PI / 2) * 0.05]} material={M.brass}>
          <cylinderGeometry args={[0.006, 0.006, 0.14, 4]} />
        </mesh>
      ))}
      <mesh position={[0, h + 0.17, 0]} geometry={cap} material={M.brass} />
      <PoolLight ref={light} position={[0, h + 0.1, 0.25]} color="#ffb46b" distance={7} decay={1.3} />
    </group>
  );
}

/**
 * The starting base: a quantum-cored steam boiler hung off the back wall, under a raised landing
 * deck (see BaseModel). In the opening it rides a spinning drill bit down its shaft, then
 * deploys: the stockpile racks, lamps and bulbs unfold round it. Its pad ring shows whether its
 * drone is docked (green) or out (amber). Its face stands on the deck beside the pad (see
 * FaceScreen); its wings, the furnace and vehicle depot, are drawn as buildings (see Entities).
 */
export function Base({ game }: { game: Game }) {
  const d = game.layout.depot;
  const geo = useMemo(() => {
    const festoon = Array.from({ length: 9 }, (_, n) => {
      const f = n / 8;
      return new THREE.Vector3(-1.42 + f * 1.97, 1.95 - f * 0.25 - Math.sin(f * Math.PI) * 0.25, -0.98 + f * 0.03);
    });
    const bit = new THREE.ConeGeometry(0.95, 0.82, 20);
    bit.rotateX(Math.PI);
    bit.translate(0, -0.41, 0);
    return {
      festoon,
      wire: new THREE.TubeGeometry(new THREE.CatmullRomCurve3(festoon), 32, 0.004, 4, false),
      padRing: new THREE.TorusGeometry(0.15, 0.006, 6, 32),
      // A cable that came loose and hangs from the festoon hook.
      looseCable: new THREE.TubeGeometry(new THREE.CatmullRomCurve3([
        new THREE.Vector3(-1.42, 1.93, -0.98), new THREE.Vector3(-1.5, 1.6, -0.95), new THREE.Vector3(-1.44, 1.32, -0.93), new THREE.Vector3(-1.52, 1.12, -0.92),
      ]), 24, 0.006, 4, false),
      bit,
    };
  }, []);
  const ref = {
    bulbs: useRef<THREE.Group>(null!), pad: useRef<THREE.MeshBasicMaterial>(null!),
    root: useRef<THREE.Group>(null!), drill: useRef<THREE.Group>(null!), festoon: useRef<THREE.Group>(null!),
    lamps: useRef<THREE.Group>(null!), stock: useRef<THREE.Group>(null!),
  };
  /** Seconds into deployment: -1 while drilling, large once deployed. */
  const deployed = () => (game.intro.phase === 'done' ? 99 : game.intro.phase === 'deploy' ? game.intro.t : -1);
  // Stage times below are laid out for a 3s deployment and stretched to DEPLOY_TIME.
  const pace = DEPLOY_TIME / 3;
  const stage = (a: number, b: number) => clamp01((deployed() - a * pace) / ((b - a) * pace));
  /** Where the base stands now (it rides down its shaft in the opening), for the model's steam. */
  const at = useMemo(() => ({ x: d.x, y: d.y }), [d]);

  useFrame(({ clock }, dt) => {
    const t = clock.elapsedTime;
    // Opening: ride down the shaft on the drill, retract it, then unfold onto the wall.
    const intro = game.intro;
    ref.root.current.position.y = d.y + intro.offset;
    at.y = d.y + intro.offset;
    const drill = ref.drill.current;
    drill.rotation.y += dt * (intro.phase === 'drill' ? 18 : 4);
    grow(drill, intro.phase === 'drill' ? 1 : 1 - stage(0, 0.6));
    grow(ref.festoon.current, easeOutBack(stage(1.6, 2.6)));
    grow(ref.lamps.current, easeOutBack(stage(1.4, 2.2)));
    grow(ref.stock.current, easeOutBack(stage(1.0, 1.8)));
    ref.bulbs.current.children.forEach((c, n) => {
      const on = Math.floor(t * 4) % 9 === n ? 1 : 0.35;
      ((c as THREE.Mesh).material as THREE.MeshBasicMaterial).color.setRGB(3 * on, 1.8 * on, 0.6 * on);
    });
    // The pad ring: green while its drone is docked, slow amber blink while it's out, dark with none.
    const drone = game.bots.find((b) => !b.dead && b.pad === 'main:0'), blink = Math.sin(t * 3) > 0;
    if (drone?.state === 'docked') ref.pad.current.color.setRGB(0.22, 1.6, 0.45);
    else if (drone) ref.pad.current.color.setRGB(blink ? 1.8 : 0.25, blink ? 0.9 : 0.12, 0);
    else ref.pad.current.color.setRGB(0.12, 0.07, 0.05);
  });

  return (
    <group ref={ref.root} position={[d.x, d.y, BAY_Z]}>
      {/* Drill bit the base rides down on: a fluted cone with teeth round the rim */}
      <group ref={ref.drill} position={[0, 0.08, Z_HUB]}>
        <mesh geometry={geo.bit} material={M.darkIron} />
        {[-0.15, -0.35, -0.55].map((y, n) => <mesh key={y} position={[0, y, 0]} rotation={[Math.PI / 2, 0, 0]} material={M.brass}><torusGeometry args={[0.82 - n * 0.27, 0.025, 6, 32]} /></mesh>)}
        {Array.from({ length: 12 }, (_, n) => (
          <mesh key={n} position={[Math.cos(n * Math.PI / 6) * 0.92, -0.06, Math.sin(n * Math.PI / 6) * 0.92]} rotation={[0, -n * Math.PI / 6, 0.5]} material={M.iron}>
            <boxGeometry args={[0.08, 0.14, 0.06]} />
          </mesh>
        ))}
      </group>
      {/* The boiler house itself: the quantum-cored boiler hung off the back wall, its steam
          engine, AI brain, nixies and the raised landing deck (see BaseModel) */}
      <BaseModel game={game} at={at} />
      {/* The pad's status ring, and the face beside it */}
      <mesh geometry={geo.padRing} position={[PAD_X, HUB.h + 0.012, Z_ACTORS]} rotation={[Math.PI / 2, 0, 0]}>
        <meshBasicMaterial ref={ref.pad} color="black" />
      </mesh>
      <FaceScreen game={game} y={HUB.h - 0.005} z={Z_ACTORS - 0.03} />
      {/* Festoon of bulbs strung from a wall hook to the stack */}
      <group ref={ref.festoon}>
        <WallArm x={-1.42} y={1.95} z={-0.98} />
        <mesh geometry={geo.wire} material={M.black} />
        <mesh geometry={geo.looseCable} material={M.black} />
        <group ref={ref.bulbs}>
          {geo.festoon.map((p, n) => (
            <mesh key={n} position={[p.x, p.y - 0.03, p.z]}><sphereGeometry args={[0.022, 8, 6]} /><meshBasicMaterial /></mesh>
          ))}
        </group>
      </group>
      <group ref={ref.stock} position={[WINGS.stockpile, 0, 0]}><Stockpile game={game} x={0} /></group>
      <group ref={ref.lamps}>
        <Lantern x={WINGS.stockpile} z={Z_ACTORS + 0.1} h={1.25} power={() => stage(1.4, 2.2)} />
        <Lantern x={3.8} z={Z_ACTORS + 0.1} h={1.45} power={() => stage(1.4, 2.2)} />
      </group>
      <PoolLight position={[0, 1.6, 0.8 - BAY_Z]} intensity={2} distance={6} color="#ffcf99" />
    </group>
  );
}
