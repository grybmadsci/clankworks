import { useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three/webgpu';
import { CELL, DEPTH, H, MAX_PARTICLES, W } from '../config';
import type { Game } from '../game/Game';
import { quality } from './quality';
import { FLUID_Z, LID, backWallMaterial, fluidMaterial, lidOrigin, overlayMaterial, particleMaterial, terrainMaterial, waterLidMaterial } from './materials';

const WORLD_W = W * CELL, WORLD_H = H * CELL;

/**
 * Terrain mesh produced by the GPU mesher. Vertex positions come from a storage buffer and each
 * active chunk's vertex count from GPU-written indirect draw args, so the CPU never sees the mesh.
 */
export function TerrainMesh({ game }: { game: Game }) {
  const mesh = useMemo(() => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    // One indirect draw per active-chunk slot.
    geo.setIndirect(game.gpu!.meshDrawArgs, game.gpu!.slotOffsets);
    const m = new THREE.Mesh(geo, terrainMaterial(game.gpu!));
    m.frustumCulled = false;
    return m;
  }, [game]);
  return <primitive object={mesh} />;
}

/**
 * Fluids as translucent slices stacked through the diorama depth, pooling against the back wall.
 * The front one is just behind the cutaway face, in front of the vehicles' lane, so water a
 * vehicle drives into covers its wheels (on low quality it's the only one). With more than one,
 * a lid (waterLidMaterial) draws the open surface between them, seen from a little above.
 */
export function Fluids({ game }: { game: Game }) {
  const meshes = useMemo(() => {
    // One material for every slice: they differ only in where they stand.
    const material = fluidMaterial(game.gpu!);
    return (quality.low ? [FLUID_Z.front] : [FLUID_Z.front, -DEPTH * 0.44, FLUID_Z.back]).map((z, layer) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), material);
      m.position.set(WORLD_W / 2, WORLD_H / 2, z);
      m.renderOrder = 2 + layer;
      return m;
    });
  }, [game]);
  const lid = useMemo(() => {
    if (quality.low) return null;
    // A unit quad lying flat, x across a column boundary and z back through the slice.
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 1]), 3));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    geo.instanceCount = LID.cols * LID.rows;
    const m = new THREE.Mesh(geo, waterLidMaterial(game.gpu!));
    m.frustumCulled = false;
    // After the slices: it lies in front of the back ones where it shows.
    m.renderOrder = 5;
    return m;
  }, [game]);
  useFrame(({ camera }) => {
    lidOrigin.value.set(Math.floor(camera.position.x / CELL) - LID.cols / 2, Math.floor(camera.position.y / CELL) - LID.rows / 2);
  });
  const overlay = useMemo(() => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W, WORLD_H), overlayMaterial(game.gpu!));
    m.position.set(WORLD_W / 2, WORLD_H / 2, 0.05);
    m.renderOrder = 10;
    return m;
  }, [game]);
  return <>{meshes.map((m, n) => <primitive key={n} object={m} />)}{lid && <primitive object={lid} />}<primitive object={overlay} /></>;
}

export function Particles({ game }: { game: Game }) {
  const mesh = useMemo(() => {
    // Tetrahedral chips: 12 vertices each keeps 16k instances cheap.
    const chip = new THREE.TetrahedronGeometry(0.8);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', chip.getAttribute('position'));
    geo.setAttribute('normal', chip.getAttribute('normal'));
    geo.instanceCount = MAX_PARTICLES;
    const m = new THREE.Mesh(geo, particleMaterial(game.gpu!));
    m.frustumCulled = false;
    return m;
  }, [game]);
  return <primitive object={mesh} />;
}

/** Back wall of the cavity, plus a sky backdrop above the surface. */
export function BackWall({ game }: { game: Game }) {
  const mesh = useMemo(() => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(WORLD_W + 40, WORLD_H + 30), backWallMaterial(game.gpu!));
    m.position.set(WORLD_W / 2, WORLD_H / 2 + 10, -DEPTH - 0.01);
    return m;
  }, [game]);
  return <primitive object={mesh} />;
}

/** Dark out-of-focus rock framing the foreground and the world edges, for parallax depth. */
export function Foreground() {
  const rocks = useMemo(() => {
    const out: { x: number; y: number; z: number; w: number; h: number; r: number }[] = [];
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    // Edge pillars that frame the diorama.
    for (const x of [-1.2, WORLD_W + 1.2]) out.push({ x, y: WORLD_H / 2 - 4, z: 1.2, w: 2.6, h: WORLD_H, r: 0 });
    // Slim stalactite silhouettes hugging the world edges, close to the camera.
    for (let n = 0; n < 160; n++) {
      const side = n % 2 ? -0.3 - rnd() * 0.8 : WORLD_W + 0.3 + rnd() * 0.8;
      out.push({ x: side, y: rnd() * (WORLD_H - 6), z: 1.6 + rnd() * 1.2, w: 0.15 + rnd() * 0.3, h: 0.8 + rnd() * 2.2, r: (rnd() - 0.5) * 0.5 });
    }
    // Solid rock beyond the side and bottom walls.
    out.push({ x: -12, y: WORLD_H / 2 - 6, z: -0.4, w: 24, h: WORLD_H + 12, r: 0 });
    out.push({ x: WORLD_W + 12, y: WORLD_H / 2 - 6, z: -0.4, w: 24, h: WORLD_H + 12, r: 0 });
    out.push({ x: WORLD_W / 2, y: -6, z: -0.4, w: WORLD_W + 48, h: 12, r: 0 });
    return out;
  }, []);
  return (
    <group>
      {rocks.map((r, n) => (
        <mesh key={n} position={[r.x, r.y, r.z]} rotation={[0, 0, r.r]}>
          <boxGeometry args={[r.w, r.h, n < 162 ? 0.6 : 1.5]} />
          <meshStandardMaterial color={n < 162 ? '#141110' : '#2a2421'} roughness={1} />
        </mesh>
      ))}
    </group>
  );
}
