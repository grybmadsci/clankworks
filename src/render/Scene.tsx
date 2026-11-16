import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { float, mix, pass, screenUV, vec4 } from 'three/tsl';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { CELL, DEPTH, H, SKY_ROWS, W } from '../config';
import { enabled } from '../debug';
import { unlockAudio } from '../game/audio';
import { BRUSH, type Game } from '../game/Game';
import { DepotBody, type DepotGround, Entities, Preload, GirderBody, OutpostBody, SmelterBody, StrutBody, Z_ACTORS } from './Entities';
import { brush, gameTime, hologramMaterial, materialMask, overlayMode } from './materials';
import { quality } from './quality';
import { renderGate } from './renderGate';
import { BackWall, Fluids, Foreground, Particles, TerrainMesh } from './World';

const WORLD_W = W * CELL, WORLD_H = H * CELL;

/** Shared with the DOM HUD, which projects speech bubbles itself. */
export const view = {
  camera: null as THREE.PerspectiveCamera | null,
  /** Where the pointer meets the cutaway face (z = 0), or null when it is off the canvas. */
  cursor: null as { x: number; y: number } | null,
  /** The pointer's ray, refreshed every frame so it stays right while the camera moves. */
  ray: null as THREE.Ray | null,
  /** Pointer position in CSS pixels, for HUD tooltips. */
  mouse: { x: 0, y: 0 },
  /** Centre the camera on a world position (set up by the camera rig). */
  goto: (_x: number, _y: number) => {},
};
(window as unknown as { __view: typeof view }).__view = view;

/**
 * `onProgress` (0-1) as the shaders compile and `onLoaded` once every model's are (see Preload),
 * for the loading screen.
 */
export function Scene({ game, onLoaded, onProgress }: { game: Game; onLoaded?: () => void; onProgress?: (f: number) => void }) {
  const [loading, setLoading] = useState(true);
  const setDpr = useThree((s) => s.setDpr);
  useEffect(() => { if (quality.low) setDpr(0.75); }, [setDpr]);
  useFrame((_, dt) => {
    if (!game.paused) game.update(dt);
    overlayMode.value = game.overlay;
    materialMask.value = game.materialMask;
    gameTime.value = game.time;
  }, -1);
  return (
    <>
      <color attach="background" args={['#050506']} />
      <fog attach="fog" args={['#050506', 22, 55]} />
      {/* Underground: barely any ambient light, so lamps, glowing machinery and magma do the work. */}
      <hemisphereLight args={['#8a96aa', '#2a1e16', 0.32]} />
      <directionalLight position={[8, 20, 14]} intensity={0.3} color="#ffe9cf" />
      <directionalLight position={[-10, 4, 6]} intensity={0.08} color="#8fb4ff" />
      <BackWall game={game} />
      {enabled('mesh') && <TerrainMesh game={game} />}
      {enabled('fluid') && <Fluids game={game} />}
      {enabled('particles') && <Particles game={game} />}
      {enabled('entities') && <Entities game={game} />}
      <Foreground />
      <DigRange game={game} />
      <SmelterHologram game={game} />
      <StrutHologram game={game} />
      <OutpostHologram game={game} />
      <DepotHologram game={game} />
      <GirderHologram game={game} />
      <ScrapHighlight game={game} />
      <Cursor game={game} preview={loading} />
      {enabled('entities') && <Preload game={game} onProgress={onProgress} onDone={() => { setLoading(false); onLoaded?.(); }} />}
      {loading && !enabled('entities') && <Loaded onDone={() => { setLoading(false); onLoaded?.(); }} />}
      <CameraRig game={game} />
      {enabled('post') && !quality.low && <PostFx />}
      <Present />
    </>
  );
}

/**
 * Cabinet-style perspective camera: WASD / arrow keys or right-drag to pan, wheel to zoom.
 * Left mouse applies the active tool on the z=0 cutaway plane.
 */
function CameraRig({ game }: { game: Game }) {
  const { camera, gl } = useThree();
  const state = useRef({ x: game.layout.depot.x, y: game.layout.depot.y + 1, dist: 16, following: true, ndc: null as THREE.Vector2 | null, recast: null as null | (() => void), keys: new Set<string>(), painting: false, panning: null as null | { x: number; y: number }, rightClick: null as null | { x: number; y: number } });

  useEffect(() => {
    view.camera = camera as THREE.PerspectiveCamera;
    const el = gl.domElement;
    const s = state.current;
    view.goto = (x, y) => { s.x = x; s.y = y; };
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const toWorld = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(plane, hit) ? { x: hit.x, y: hit.y } : null;
    };
    // Re-cast the pointer every frame (the camera pans, zooms and shakes under a still mouse).
    s.recast = () => {
      if (!s.ndc) { view.cursor = null; view.ray = null; return; }
      raycaster.setFromCamera(s.ndc, camera);
      const hit = new THREE.Vector3();
      view.ray = raycaster.ray.clone();
      view.cursor = raycaster.ray.intersectPlane(plane, hit) ? { x: hit.x, y: hit.y } : null;
    };
    const track = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      view.mouse = { x: e.clientX, y: e.clientY };
      const over = e.target === el && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      s.ndc = over ? new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1) : null;
    };
    const down = (e: PointerEvent) => {
      unlockAudio();
      if (e.button === 2 || e.button === 1) {
        s.panning = { x: e.clientX, y: e.clientY };
        // A right-click that doesn't drag (see `up`) resets the cursor; dragging pans.
        s.rightClick = e.button === 2 ? { x: e.clientX, y: e.clientY } : null;
        return;
      }
      const p = toWorld(e);
      if (!p) return;
      s.painting = true;
      el.setPointerCapture(e.pointerId);
      game.useTool(p.x, p.y, false);
    };
    const move = (e: PointerEvent) => {
      track(e);
      const p = toWorld(e);
      if (s.panning) {
        const scale = s.dist * 0.0012;
        s.x -= (e.clientX - s.panning.x) * scale;
        s.y += (e.clientY - s.panning.y) * scale;
        s.panning = { x: e.clientX, y: e.clientY };
      } else if (s.painting && p) {
        game.useTool(p.x, p.y, true);
      }
    };
    const up = (e: PointerEvent) => {
      const rc = s.rightClick;
      s.rightClick = null;
      if (e.button === 2 && rc && Math.hypot(e.clientX - rc.x, e.clientY - rc.y) < 6) {
        s.painting = false; s.panning = null;
        game.resetCursor();
        return;
      }
      if (s.painting) game.toolUp(toWorld(e)?.x);
      s.painting = false; s.panning = null;
    };
    const wheel = (e: WheelEvent) => { e.preventDefault(); s.dist = Math.min(42, Math.max(6, s.dist * (1 + Math.sign(e.deltaY) * 0.1))); };
    const key = (e: KeyboardEvent) => {
      if (e.type === 'keydown') s.keys.add(e.key.toLowerCase()); else s.keys.delete(e.key.toLowerCase());
      // The same keys drive a vehicle, when the player is driving one. Space toggles the drill.
      const k = (...names: string[]) => names.some((n) => s.keys.has(n)) ? 1 : 0;
      const toggle = e.type === 'keydown' && e.key === ' ' && !e.repeat && !!game.driving;
      game.drive = { throttle: k('d', 'arrowright') - k('a', 'arrowleft'), tilt: k('w', 'arrowup') - k('s', 'arrowdown'), drill: game.drive.drill !== toggle };
    };
    const menu = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('contextmenu', menu);
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', key);
    return () => {
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('contextmenu', menu);
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', key);
    };
  }, [camera, gl, game]);

  useFrame((_, dt) => {
    const s = state.current;
    // Follow the base down its shaft, and land on it when the intro ends (or is skipped).
    if (game.intro.phase !== 'done' || s.following) {
      const d = game.layout.depot;
      s.x = d.x;
      s.y = d.y + game.intro.offset + 0.9;
      s.dist += (11 - s.dist) * Math.min(1, dt * 2);
      s.keys.clear();
      s.following = game.intro.phase !== 'done';
    }
    const k = (...names: string[]) => names.some((n) => s.keys.has(n)) ? 1 : 0;
    const v = game.driving;
    if (v) {
      // Driving: the keys steer the vehicle (see `key`) and the camera keeps it in view.
      const p = v.body.translation();
      s.x += (p.x - s.x) * Math.min(1, dt * 3);
      s.y += (p.y + 0.6 - s.y) * Math.min(1, dt * 3);
    } else {
      const speed = s.dist * 0.9 * dt;
      s.x -= k('a', 'arrowleft') * speed;
      s.x += k('d', 'arrowright') * speed;
      s.y += k('w', 'arrowup') * speed;
      s.y -= k('s', 'arrowdown') * speed;
    }
    s.x = Math.min(WORLD_W, Math.max(0, s.x));
    s.y = Math.min(WORLD_H - SKY_ROWS * CELL * 0.5, Math.max(0, s.y));
    const shake = game.shake * 0.15;
    const sx = (Math.random() - 0.5) * shake, sy = (Math.random() - 0.5) * shake;
    // Slightly above and looking down into the diorama, cabinet style.
    camera.position.set(s.x + sx, s.y + s.dist * 0.16 + sy, s.dist);
    camera.lookAt(s.x + sx * 0.5, s.y + sy * 0.5, -0.6);
    camera.updateMatrixWorld();
    s.recast?.();
    // Tell the game what is on screen, so it can stream the chunks in.
    const cam = camera as THREE.PerspectiveCamera;
    const halfH = (s.dist + 0.6) * Math.tan((cam.fov * Math.PI) / 360);
    game.view = { x: s.x, y: s.y, halfW: halfH * cam.aspect, halfH };
  });
  return null;
}

/** Without the entities to preload, the scene is ready once it has drawn a couple of frames. */
function Loaded({ onDone }: { onDone: () => void }) {
  useEffect(() => { renderGate.open = true; let n = 0; const tick = () => (++n > 2 ? onDone() : requestAnimationFrame(tick)); tick(); }, []);
  return null;
}

/**
 * What the active tool will touch. Dig, Level and Cancel act on whole cells through the full depth,
 * so their brush is drawn as a cylinder through the cave (rings front and back, ribbed sides) and
 * the rock it would dig is hatched where it is (see `brush` in materials). Level cuts the cylinder
 * off at the floor it will leave, drawn as a plane. Amber to dig, red to erase or when out of the
 * drones' range. Scrap gets a small ring; the plain cursor and the hologram tools none.
 */
function Cursor({ game, preview }: { game: Game; preview: boolean }) {
  const { cage, ring, floorPlate, tint } = useMemo(() => {
    const { abs, color, fract, fwidth, positionWorld, smoothstep, step, uniform, uv } = TSL as any;
    const tint = uniform(color('#ffbe2e'));
    const node = (opacity: any) => {
      const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
      m.colorNode = tint;
      // Nothing below the Level tool's floor (brush.floor is far below otherwise).
      m.opacityNode = opacity.mul(step(brush.floor, positionWorld.y));
      return m;
    };
    const cage = new THREE.Group();
    // The sides: faint, with ribs along the depth, fading towards the back.
    const ribs = smoothstep(0.93, 0.97, abs(fract(uv().x.mul(24)).sub(0.5)).mul(2));
    const side = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, DEPTH, 64, 1, true).rotateX(Math.PI / 2).translate(0, 0, -DEPTH / 2),
      node(ribs.mul(0.25).add(0.03).mul(uv().y.mul(0.6).add(0.4))));
    const rim = (z: number, opacity: number) => {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.975, 1, 64), node(TSL.float(opacity)));
      m.position.z = z;
      return m;
    };
    cage.add(side, rim(0.08, 0.7), rim(-DEPTH + 0.02, 0.3));
    cage.children.forEach((c) => { c.renderOrder = 19; });
    // Level's floor: a hatched plate across the cylinder at the cut, with a bright front edge.
    const u = positionWorld.x.add(positionWorld.z).mul(9);
    const hatch = smoothstep(TSL.float(0.42).sub(fwidth(u)), fwidth(u).add(0.42), abs(fract(u).sub(0.5)));
    const plate = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    plate.colorNode = tint;
    plate.opacityNode = hatch.mul(0.2).add(0.04).add(step(0.07, positionWorld.z).mul(0.5));
    const floorPlate = new THREE.Mesh(new THREE.PlaneGeometry(1, DEPTH + 0.1).rotateX(-Math.PI / 2).translate(0, 0, -DEPTH / 2 + 0.05), plate);
    floorPlate.renderOrder = 19;
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.95, 1, 40), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthTest: false }));
    ring.renderOrder = 20;
    return { cage, ring, floorPlate, tint };
  }, []);
  useEffect(() => () => { brush.mode.value = 0; }, []);
  useFrame(() => {
    if (preview) {
      // Behind the loading screen: everything shown in mid-view, so its shaders compile then.
      for (const o of [cage, floorPlate, ring]) { o.visible = true; o.position.set(game.view.x, game.view.y, 0); }
      return;
    }
    const c = view.cursor;
    const tool = game.tool;
    const isBrush = !!c && (tool === 'dig' || tool === 'level' || tool === 'cancel');
    cage.visible = isBrush;
    ring.visible = !!c && tool === 'scrap';
    floorPlate.visible = false;
    brush.mode.value = isBrush ? (tool === 'cancel' ? 2 : 1) : 0;
    brush.floor.value = -1e6;
    if (!c) return;
    const bad = tool === 'cancel' || (tool !== 'scrap' && !game.inDigRange(c.x, c.y));
    tint.value.set(bad ? '#ff5544' : '#ffbe2e');
    brush.tint.value.copy(tint.value);
    (ring.material as THREE.MeshBasicMaterial).color.set(bad ? '#ff5544' : '#ffd23f');
    ring.position.set(c.x, c.y, 0.08);
    ring.scale.setScalar(0.25);
    if (!isBrush) return;
    // Game.designate takes the cells whose centres are within the brush radius; with the rock's
    // surface drawn between cell centres, what's left is a hole about half a cell wider.
    const r = (tool === 'cancel' ? BRUSH.cancel : BRUSH.dig) + CELL / 2;
    cage.position.set(c.x, c.y, 0);
    cage.scale.set(r, r, 1);
    brush.center.value.set(c.x, c.y);
    brush.radius.value = r;
    if (tool === 'level') {
      const y = (game.levelLock ?? game.levelRow(c.x, c.y)) * CELL;
      brush.floor.value = y;
      const dy = y - c.y;
      if (Math.abs(dy) < r) {
        floorPlate.visible = true;
        floorPlate.position.set(c.x, y, 0);
        floorPlate.scale.set(2 * Math.sqrt(r * r - dy * dy), 1, 1);
      }
    }
  });
  return (
    <>
      <primitive object={cage} />
      <primitive object={floorPlate} />
      <primitive object={ring} />
    </>
  );
}

/**
 * With the Smelter tool, a hologram of the building follows the cursor, snapped to where it
 * would actually stand: cyan when it can be built there, red when it can't.
 */
function SmelterHologram({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null!);
  const { material, tint } = useMemo(hologramMaterial, []);
  useFrame(() => {
    const c = view.cursor;
    const show = game.tool === 'smelter' && !!c;
    group.current.visible = show;
    if (!show) return;
    const site = game.smelterSite(c.x, c.y);
    group.current.position.set(site.x, site.y, Z_ACTORS);
    tint.value.set(site.error ? '#ff4a3a' : '#5fe3ff');
  });
  return (
    <group ref={group} visible={false} renderOrder={15}>
      <SmelterBody material={material} />
      <mesh position={[0, 0.005, 0]} rotation={[-Math.PI / 2, 0, 0]} material={material}><ringGeometry args={[0.5, 0.56, 32]} /></mesh>
    </group>
  );
}

/**
 * With the Strut tool, a hologram of the strut spans the gap under the cursor, floor to ceiling:
 * cyan when it can be built, red when it can't (too tall, no floor or ceiling, no scrap).
 */
function StrutHologram({ game }: { game: Game }) {
  const { material, tint } = useMemo(hologramMaterial, []);
  const [site, setSite] = useState<{ i: number; j0: number; j1: number; key: string } | null>(null);
  useFrame(() => {
    const c = view.cursor;
    const s = game.tool === 'strut' && c ? game.strutSite(c.x, c.y) : null;
    // Nothing to preview when pointing into rock.
    const next = s && s.j1 > s.j0 ? { i: s.i, j0: s.j0, j1: s.j1, key: `${s.i}:${s.j0}:${s.j1}` } : null;
    if (s) tint.value.set(s.error ? '#ff4a3a' : '#5fe3ff');
    if (next?.key !== site?.key) setSite(next);
  });
  return site ? <group key={site.key} renderOrder={15}><StrutBody strut={site} material={material} /></group> : null;
}

/** With the Outpost tool, a hologram of the outpost where it would stand: cyan if allowed, red if not. */
function OutpostHologram({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null!);
  const { material, tint } = useMemo(hologramMaterial, []);
  useFrame(() => {
    const c = view.cursor;
    const show = game.tool === 'outpost' && !!c;
    group.current.visible = show;
    if (!show) return;
    const site = game.outpostSite(c.x, c.y);
    group.current.position.set(site.x, site.y, 0);
    tint.value.set(site.error ? '#ff4a3a' : '#5fe3ff');
  });
  return <group ref={group} visible={false} renderOrder={15}><OutpostBody material={material} /></group>;
}

/** With the Depot tool, a hologram of the depot where it would stand: cyan if allowed, red if not. */
function DepotHologram({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null!);
  const { material, tint } = useMemo(hologramMaterial, []);
  // The ramps and fences follow the ground the site probed, so re-render when that changes.
  const [ground, setGround] = useState<DepotGround>({ foot: 0, sides: [null, null] });
  const key = useRef('');
  useFrame(() => {
    const c = view.cursor;
    const show = game.tool === 'depot' && !!c;
    group.current.visible = show;
    if (!show) return;
    const site = game.depotSite(c.x, c.y);
    group.current.position.set(site.x, site.y, 0);
    tint.value.set(site.error ? '#ff4a3a' : '#5fe3ff');
    const next = { foot: site.foot - site.y, sides: site.sides.map((r) => r && { run: r.run, y: r.y - site.y }) };
    const k = JSON.stringify(next);
    if (k !== key.current) { key.current = k; setGround(next); }
  });
  return <group ref={group} visible={false} renderOrder={15}><DepotBody material={material} ground={ground} /></group>;
}

/**
 * With the Girder tool, a hologram of the girder: while dragging, the span the drag would build
 * (clipped to rock and the length limit); before that, a short stub at the cursor.
 */
function GirderHologram({ game }: { game: Game }) {
  const { material, tint } = useMemo(hologramMaterial, []);
  const [site, setSite] = useState<{ x: number; y: number; length: number; key: string } | null>(null);
  useFrame(() => {
    const c = view.cursor, drag = game.girderDrag;
    let next = null;
    if (game.tool === 'girder' && (drag || c)) {
      const g = drag ? game.girderSite(drag.x0, drag.y0, drag.x1) : game.girderSite(c!.x, c!.y, c!.x + 0.25);
      const length = (g.i1 - g.i0 + 1) * 0.25;
      next = { x: g.i0 * 0.25 + length / 2, y: (g.j + 0.5) * 0.25, length, key: `${g.i0}:${g.i1}:${g.j}` };
      // Before the drag starts, only being in rock (or a building) counts as an error.
      const bad = drag ? !!g.error : /open space/.test(g.error ?? '');
      tint.value.set(bad ? '#ff4a3a' : '#5fe3ff');
    }
    if (next?.key !== site?.key) setSite(next);
  });
  return site ? <group key={site.key} position={[site.x, site.y, 0]} renderOrder={15}><GirderBody length={site.length} material={material} /></group> : null;
}

/** With the Scrap tool, the vehicle, girder or strut under the cursor lights up red. */
function ScrapHighlight({ game }: { game: Game }) {
  const { material, tint } = useMemo(hologramMaterial, []);
  const [target, setTarget] = useState<{ kind: 'strut' | 'girder' | 'vehicle'; i: number; j0: number; j1: number; key: string } | null>(null);
  const box = useRef<THREE.Mesh>(null!);
  useMemo(() => tint.value.set('#ff5a2a'), [tint]);
  useFrame(() => {
    const c = view.cursor;
    let next: typeof target = null;
    if (game.tool === 'scrap' && c) {
      const v = game.vehicleAt(c.x, c.y), g = v ? undefined : game.girderAt(c.x, c.y), s = v || g ? undefined : game.strutAt(c.x, c.y);
      if (v) next = { kind: 'vehicle', i: 0, j0: 0, j1: 0, key: `v${v.id}` };
      else if (g) next = { kind: 'girder', i: g.i0, j0: g.j, j1: g.i1, key: `g${g.id}` };
      else if (s) next = { kind: 'strut', i: s.i, j0: s.j0, j1: s.j1, key: `${s.id}:${s.j0}:${s.j1}` };
      if (v && box.current) {
        const p = v.body.translation();
        box.current.position.set(p.x, p.y + 0.05, Z_ACTORS);
        box.current.rotation.z = v.body.rotation();
      }
    }
    if (next?.key !== target?.key) setTarget(next);
  });
  if (!target) return null;
  if (target.kind === 'vehicle') return <mesh ref={box} material={material} renderOrder={15}><boxGeometry args={[1.25, 0.5, 0.55]} /></mesh>;
  if (target.kind === 'girder') {
    const length = (target.j1 - target.i + 1) * 0.25;
    return <group key={target.key} position={[target.i * 0.25 + length / 2, (target.j0 + 0.5) * 0.25, 0]} renderOrder={15}><GirderBody length={length} material={material} /></group>;
  }
  return <group key={target.key} renderOrder={15}><StrutBody strut={target} material={material} /></group>;
}

/** Dashed ring marking how far from the base the drones will dig; brighter with the Dig tools. */
function DigRange({ game }: { game: Game }) {
  // One ring per base: rebuild the set when a base is added.
  const [count, setCount] = useState(game.bases.length);
  useFrame(() => { if (game.bases.length !== count) setCount(game.bases.length); });
  return <>{game.bases.slice(0, count).map((b) => <DigRing key={b.id} game={game} x={b.x} y={b.y + 1} />)}</>;
}

function DigRing({ game, x, y }: { game: Game; x: number; y: number }) {
  const { mesh, opacity } = useMemo(() => {
    const { atan, positionLocal, step, time, uniform } = TSL as any;
    const opacity = uniform(0.2);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
    m.colorNode = TSL.color('#7fd8ff');
    // 90 dashes that creep slowly around the ring.
    const dash = step(0.45, atan(positionLocal.y, positionLocal.x).mul(90 / (2 * Math.PI)).add(time.mul(0.6)).fract());
    m.opacityNode = dash.mul(opacity);
    const r = game.digRadius;
    const mesh = new THREE.Mesh(new THREE.RingGeometry(r - 0.05, r, 360), m);
    mesh.position.set(x, y, 0.06);
    mesh.renderOrder = 19;
    return { mesh, opacity };
  }, [game, x, y]);
  useFrame(() => { opacity.value = game.tool === 'dig' || game.tool === 'level' || game.tool === 'cancel' || game.tool === 'outpost' || game.tool === 'depot' ? 0.75 : 0.18; });
  return <primitive object={mesh} />;
}

/** Screen-space ambient occlusion (GTAO from depth) and bloom for magma, sparks and lamps. */
function PostFx() {
  const { gl, scene, camera } = useThree();
  const pipeline = useMemo(() => {
    const renderer = gl as unknown as THREE.WebGPURenderer;
    const p = new THREE.RenderPipeline(renderer);
    const scenePass = pass(scene, camera);
    const color = scenePass.getTextureNode('output');
    const depth = scenePass.getTextureNode('depth');
    const aoPass = ao(depth, null as never, camera);
    aoPass.resolutionScale = 0.5;
    const occlusion = mix(float(0.35), float(1), aoPass.getTextureNode().sample(screenUV).r);
    const lit = vec4(color.rgb.mul(occlusion), color.a);
    p.outputNode = lit.add(bloom(lit, 0.55, 0.35, 0.85));
    renderGate.pass = scenePass;
    return p;
  }, [gl, scene, camera]);
  useEffect(() => {
    renderGate.post = pipeline;
    return () => { renderGate.post = null; renderGate.pass = null; pipeline.dispose(); };
  }, [pipeline]);
  return null;
}

/**
 * Draws each frame (taking over from R3F's own render), through the post-processing pipeline if
 * there is one; nothing until the shaders are compiled (see renderGate).
 */
function Present() {
  const { gl, scene, camera } = useThree();
  useFrame(() => {
    if (!renderGate.open) return;
    if (renderGate.post) renderGate.post.render();
    else (gl as unknown as THREE.WebGPURenderer).render(scene, camera);
  }, 1);
  return null;
}
