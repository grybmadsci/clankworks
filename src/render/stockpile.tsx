import { useFrame } from '@react-three/fiber';
import { useMemo } from 'react';
import * as THREE from 'three/webgpu';
import { BAY_Z, type Resource } from '../config';
import type { Game } from '../game/Game';
import { Baked } from './batching';
import { ELECTRO, Finial, Scroll } from './electro';
import { rustMaterial } from './materials';
import { WallMount } from './mount';

/**
 * The base's stockpile: an iron rack hung off the back wall left of the base (see WINGS), two
 * decks of wooden pallets, one per resource. What's on each shows how much the base holds: heaps
 * of ore and scrap in low pallet collars on the bottom deck, stacked copper plates and
 * criss-crossed iron and titanium ingots on the top one. Each pallet fills up to `max` items and
 * stays full beyond it. Origin at the floor, centred on the rack, in the base's bay coordinates.
 */

const std = (color: string, metalness: number, roughness: number) => new THREE.MeshStandardMaterial({ color, metalness, roughness });
const M = {
  wood: std('#6a4a2a', 0, 0.85),
  woodDark: std('#4a321c', 0, 0.9),
  band: rustMaterial('#3b3530', 0.6),
  ore: std('#a5602f', 0.25, 0.8),
  ironOre: std('#7a3a2a', 0.3, 0.8),
  tiOre: std('#4c5664', 0.4, 0.65),
  scrap: std('#8a8f95', 0.45, 0.6),
  plates: std('#b4683c', 0.6, 0.45),
  ironBars: std('#55585e', 0.65, 0.5),
  tiBars: std('#b9c6d4', 0.75, 0.32),
};

/** Pallet footprint (x by z), its height, and the bottom-deck collars' height. */
const PALLET = { w: 0.3, d: 0.26, h: 0.055, collar: 0.07 };
/** The rack: its width, deck heights (tops), and depth (the decks reach out from the wall to `front`). */
const RACK = { w: 1.36, decks: [0.1, 0.64], front: 0.2, z: -0.72 };

type Kind = { res: Resource[]; max: number; tag: string; build: () => THREE.InstancedMesh };

/** Instances at `at`, all built but drawn only up to `count` (set each frame from the stockpile). */
function items(geo: THREE.BufferGeometry, material: THREE.Material, at: THREE.Matrix4[]) {
  const m = new THREE.InstancedMesh(geo, material, at.length);
  at.forEach((x, k) => m.setMatrixAt(k, x));
  m.count = 0;
  m.frustumCulled = false;
  return m;
}

/** Seeded random numbers, so a heap looks the same every visit. */
function rng(seed: number) {
  let a = seed;
  return () => ((a = (a * 16807) % 2147483647) / 2147483647);
}

/** A heap of `count` lumps of about `size` on a pallet, lowest first, rounding off as it grows. */
function heap(count: number, size: number, seed: number, flat = 0.85) {
  const rand = rng(seed), q = new THREE.Quaternion(), e = new THREE.Euler();
  const w = PALLET.w - 0.03, d = PALLET.d - 0.03, cols = 4, rows = 3;
  return Array.from({ length: count }, (_, n) => {
    const layer = Math.floor(n / (cols * rows)), cell = n % (cols * rows), shrink = 1 - layer * 0.16;
    const p = new THREE.Vector3(
      (-w / 2 + size / 2 + (cell % cols) * ((w - size) / (cols - 1))) * shrink + (rand() - 0.5) * size * 0.4,
      size * 0.4 + layer * size * 0.75 + rand() * size * 0.2,
      (-d / 2 + size / 2 + Math.floor(cell / cols) * ((d - size) / (rows - 1))) * shrink + (rand() - 0.5) * size * 0.4,
    );
    return new THREE.Matrix4().compose(p, q.setFromEuler(e.set(rand() * 6, rand() * 6, rand() * 6)), new THREE.Vector3(1, flat, 1));
  });
}

/** Ingots in criss-crossed layers of six: two rows of three one way, then the other. */
function ingotStack(count: number) {
  const q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), one = new THREE.Vector3(1, 1, 1);
  return Array.from({ length: count }, (_, n) => {
    const layer = Math.floor(n / 6), k = n % 6, across = layer % 2 === 0;
    const a = (Math.floor(k / 2) - 1) * 0.085, b = (k % 2 - 0.5) * 0.13;
    const p = new THREE.Vector3(across ? b : a, 0.016 + layer * 0.031, across ? a : b);
    return new THREE.Matrix4().compose(p, q.setFromAxisAngle(up, across ? 0 : Math.PI / 2), one);
  });
}

/** An ingot: a long frustum, narrower on top, as it comes out of the mould. */
function ingotGeometry() {
  const g = new THREE.CylinderGeometry(0.022 * Math.SQRT2, 0.03 * Math.SQRT2, 0.028, 4, 1);
  g.rotateY(Math.PI / 4);
  g.scale(4.2, 1, 1);
  return g;
}

/** The bottom deck's pallets, then the top's: what each holds, how many it shows at most, its tag colour. */
const KINDS: { bottom: Kind[]; top: Kind[] } = {
  bottom: [
    { res: ['ore'], max: 40, tag: '#ff9a6b', build: () => items(new THREE.DodecahedronGeometry(0.04), M.ore, heap(40, 0.07, 11)) },
    { res: ['ironOre'], max: 40, tag: '#ff7a8a', build: () => items(new THREE.DodecahedronGeometry(0.04), M.ironOre, heap(40, 0.07, 17)) },
    { res: ['tiOre'], max: 40, tag: '#f5f2a0', build: () => items(new THREE.DodecahedronGeometry(0.04), M.tiOre, heap(40, 0.07, 29)) },
    { res: ['scrap'], max: 40, tag: '#b4f59a', build: () => items(new THREE.BoxGeometry(0.08, 0.018, 0.035), M.scrap, heap(40, 0.065, 23, 1)) },
  ],
  top: [
    {
      res: ['plates'], max: 30, tag: '#e8a060',
      build: () => items(new THREE.BoxGeometry(0.25, 0.009, 0.22), M.plates, Array.from({ length: 30 }, (_, k) => new THREE.Matrix4().compose(
        new THREE.Vector3((k % 3 - 1) * 0.004, 0.006 + k * 0.0095, ((k * 7) % 3 - 1) * 0.004),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(0, (k % 4 - 1.5) * 0.025, 0)), new THREE.Vector3(1, 1, 1)))),
    },
    { res: ['ironBars'], max: 36, tag: '#9aa0aa', build: () => items(ingotGeometry(), M.ironBars, ingotStack(36)) },
    { res: ['tiBars'], max: 36, tag: '#d8e6f5', build: () => items(ingotGeometry(), M.tiBars, ingotStack(36)) },
  ],
};

/** A wooden pallet: three top boards, three stringers under them, two bottom boards. `collar`: a low box round it. */
function Pallet({ collar }: { collar?: boolean }) {
  const { w, d, h } = PALLET;
  return (
    <>
      {[-1, 0, 1].map((n) => <mesh key={`t${n}`} position={[0, h - 0.006, n * (d / 2 - 0.035)]} material={M.wood}><boxGeometry args={[w, 0.012, 0.07]} /></mesh>)}
      {[-1, 0, 1].map((n) => <mesh key={`s${n}`} position={[n * (w / 2 - 0.02), h / 2, 0]} material={M.woodDark}><boxGeometry args={[0.04, h - 0.024, d]} /></mesh>)}
      {[-1, 1].map((n) => <mesh key={`b${n}`} position={[0, 0.006, n * (d / 2 - 0.035)]} material={M.wood}><boxGeometry args={[w, 0.012, 0.07]} /></mesh>)}
      {collar && (
        <group position={[0, h + PALLET.collar / 2, 0]}>
          {/* Low at the front, so the heap shows over it; iron corner bands */}
          <mesh position={[0, -0.012, d / 2 - 0.006]} material={M.wood}><boxGeometry args={[w, PALLET.collar - 0.024, 0.012]} /></mesh>
          <mesh position={[0, 0, -d / 2 + 0.006]} material={M.wood}><boxGeometry args={[w, PALLET.collar, 0.012]} /></mesh>
          {[-1, 1].map((s) => <mesh key={s} position={[s * (w / 2 - 0.006), 0, 0]} material={M.woodDark}><boxGeometry args={[0.012, PALLET.collar, d]} /></mesh>)}
          {[-1, 1].map((s) => <mesh key={`c${s}`} position={[s * (w / 2 - 0.004), 0, d / 2 - 0.004]} material={M.band}><boxGeometry args={[0.018, PALLET.collar + 0.004, 0.018]} /></mesh>)}
        </group>
      )}
    </>
  );
}

/** An enamel tag in the resource's colour, riveted to the deck's front edge under its pallet. */
function Tag({ color }: { color: string }) {
  const m = useMemo(() => std(color, 0.1, 0.45), [color]);
  return (
    <group>
      <mesh material={ELECTRO.brass}><boxGeometry args={[0.1, 0.034, 0.006]} /></mesh>
      <mesh position={[0, 0, 0.004]} material={m}><boxGeometry args={[0.084, 0.022, 0.004]} /></mesh>
    </group>
  );
}

export function Stockpile({ game, x }: { game: Game; x: number }) {
  const meshes = useMemo(() => ({ bottom: KINDS.bottom.map((k) => k.build()), top: KINDS.top.map((k) => k.build()) }), []);
  useFrame(() => {
    const r = game.resources;
    (['bottom', 'top'] as const).forEach((deck) => KINDS[deck].forEach((k, n) => {
      const have = k.res.reduce((s, res) => s + r[res], 0);
      meshes[deck][n].count = Math.min(k.max, Math.floor(have));
    }));
  });
  const pitch = RACK.w / 4;
  const slot = (deck: 'bottom' | 'top', n: number) => (n - (KINDS[deck].length - 1) / 2) * pitch;
  return (
    <group position={[x, 0, RACK.z]}>
      <Baked>
        <WallMount z={RACK.z + BAY_Z} width={RACK.w + 0.06} height={RACK.decks[1] + 0.46} deckWidth={RACK.w} deckTop={RACK.decks[0]} front={RACK.front} gussets={3} />
        <WallMount z={RACK.z + BAY_Z} width={RACK.w} height={0} plate={false} deckWidth={RACK.w} deckTop={RACK.decks[1]} front={RACK.front} gussets={3} />
        {/* Brass trim along each deck's front, finials on the top corners, a scroll under each end */}
        {RACK.decks.map((y) => <mesh key={y} position={[0, y - 0.03, RACK.front - 0.006]} material={ELECTRO.brass}><boxGeometry args={[RACK.w, 0.014, 0.014]} /></mesh>)}
        {[-1, 1].map((s) => <Finial key={s} height={0.08} position={[s * (RACK.w / 2 - 0.03), RACK.decks[1], RACK.front - 0.04]} />)}
        {[-1, 1].map((s) => <Scroll key={`s${s}`} size={0.05} flip={s > 0} position={[s * (RACK.w / 2 - 0.05), RACK.decks[1] - 0.09, RACK.front - 0.02]} />)}
        {(['bottom', 'top'] as const).map((deck, level) => KINDS[deck].map((k, n) => (
          <group key={`${deck}${n}`} position={[slot(deck, n), RACK.decks[level], 0]}>
            <Pallet collar={deck === 'bottom'} />
            <group position={[0, -0.03, RACK.front + 0.006]}><Tag color={k.tag} /></group>
          </group>
        )))}
      </Baked>
      {(['bottom', 'top'] as const).map((deck, level) => meshes[deck].map((m, n) => (
        <primitive key={`${deck}${n}`} object={m} position={[slot(deck, n), RACK.decks[level] + PALLET.h, 0]} />
      )))}
    </group>
  );
}

/**
 * One of each stockpile mesh that only shows once something is stocked, for the preload to
 * compile ahead (see Preload in Entities).
 */
export function stockpilePreloadMeshes(): THREE.Object3D[] {
  return [...KINDS.bottom, ...KINDS.top].map((k) => {
    const m = k.build();
    m.count = 1;
    return m;
  });
}
