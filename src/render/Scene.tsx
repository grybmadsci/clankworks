import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { float, mix, pass, screenUV, vec4 } from 'three/tsl';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { CELL, DEPTH, H, MODEL_SCALE, SKY_ROWS, W, Z_PIPE, Z_WIRE, toCell } from '../config';
import { enabled } from '../debug';
import { BRUSH, type Game, type Pump } from '../game/Game';
import { Entities, Preload, GirderBody, OutpostBody, RampBody, StrutBody, Z_ACTORS } from './Entities';
import { brush, gameTime, hologramMaterial, materialMask, overlayMode } from './materials';
import { quality } from './quality';
import { drawFrame, renderGate } from './renderGate';
import { input, onInput } from './input';
import { BackWall, Fluids, Foreground, Particles, TerrainMesh } from './World';
import { PumpModel, spanShape } from './services';
import { pickRay } from './pick';
import { mergeShape } from './batching';

const WORLD_W = W * CELL, WORLD_H = H * CELL;
/** Camera distances: the default, while following the base in, and the zoom's limits. They're in
 * world units, so set by the terrain's scale (see MODEL_SCALE): the cells look the size they did. */
const CAM = { start: 16 / MODEL_SCALE, follow: 11 / MODEL_SCALE, near: 6 / MODEL_SCALE, far: 42 / MODEL_SCALE };

/** The camera and what the pointer is over, for the tools and the HUD state (see worker/state). */
export const view = {
  camera: null as THREE.PerspectiveCamera | null,
  /** Where the pointer meets the cutaway face (z = 0), or null when it is off the canvas. */
  cursor: null as { x: number; y: number } | null,
  /** The pointer's ray, refreshed every frame so it stays right while the camera moves. */
  ray: null as THREE.Ray | null,
  /** With the Scrap tool, the first model along the ray (see pick.ts), refreshed every frame. */
  pick: null as ReturnType<typeof pickRay>,
  /** Centre the camera on a world position (set up by the camera rig). */
  goto: (_x: number, _y: number) => {},
};
(globalThis as unknown as { __view: typeof view }).__view = view;

/**
 * `onProgress` (0-1) as the shaders compile and `onLoaded` once every model's are (see Preload),
 * for the loading screen.
 */
export function Scene({ game, onLoaded, onProgress }: { game: Game; onLoaded?: () => void; onProgress?: (f: number) => void }) {
  const [loading, setLoading] = useState(true);
  // The intro waits behind the loading screen (see Game.introHeld), so the player sees it all.
  const done = () => { game.introHeld = false; setLoading(false); onLoaded?.(); };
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
      <StrutHologram game={game} />
      <OutpostHologram game={game} />
      <GirderHologram game={game} />
      <PumpHologram game={game} />
      <ScrapHighlight game={game} />
      <Cursor game={game} preview={loading} />
      {enabled('entities') && <Preload game={game} onProgress={onProgress} onDone={done} />}
      {loading && !enabled('entities') && <Loaded onDone={done} />}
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
  const { camera } = useThree();
  const state = useRef({ x: game.layout.depot.x, y: game.layout.depot.y + 1, dist: CAM.start, following: true, ndc: null as THREE.Vector2 | null, recast: null as null | (() => void), keys: new Set<string>(), painting: false, panning: null as null | { x: number; y: number }, rightClick: null as null | { x: number; y: number } });

  useEffect(() => {
    view.camera = camera as THREE.PerspectiveCamera;
    const s = state.current;
    view.goto = (x, y) => { s.x = x; s.y = y; };
    const raycaster = new THREE.Raycaster();
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
    const ndcOf = (x: number, y: number) => new THREE.Vector2((x / input.size.width) * 2 - 1, -(y / input.size.height) * 2 + 1);
    // Where the pointer is, in the plane the tool works in: pipes, wires and pumps are laid on the
    // back wall, so those tools take where the ray meets their plane; the rest, the cutaway face.
    const toolPlane = () => {
      const t = game.tool;
      plane.constant = -(t === 'wire' ? Z_WIRE : t === 'pipe' || t === 'pump' ? Z_PIPE : 0);
    };
    const toWorld = (x: number, y: number) => {
      toolPlane();
      raycaster.setFromCamera(ndcOf(x, y), camera);
      const hit = new THREE.Vector3();
      return raycaster.ray.intersectPlane(plane, hit) ? { x: hit.x, y: hit.y } : null;
    };
    // Re-cast the pointer every frame (the camera pans, zooms and shakes under a still mouse).
    s.recast = () => {
      if (!s.ndc) { view.cursor = null; view.ray = null; view.pick = null; return; }
      toolPlane();
      raycaster.setFromCamera(s.ndc, camera);
      const hit = new THREE.Vector3();
      view.ray = raycaster.ray.clone();
      view.cursor = raycaster.ray.intersectPlane(plane, hit) ? { x: hit.x, y: hit.y } : null;
      // The plain cursor only hovers ramps (to show they can be clicked): cast against those alone,
      // as it's the default tool and this runs every frame.
      view.pick = game.tool === 'scrap' ? pickRay(view.ray) : game.tool === 'select' && game.ramps.length ? pickRay(view.ray, 'ramp') : null;
    };
    // Input comes from the page (see render/input): positions are CSS px relative to the canvas.
    return onInput((e) => {
      switch (e.kind) {
        case 'pointerdown': {
          if (e.button === 2 || e.button === 1) {
            s.panning = { x: e.x, y: e.y };
            // A right-click that doesn't drag (see pointerup) resets the cursor; dragging pans.
            s.rightClick = e.button === 2 ? { x: e.x, y: e.y } : null;
            return;
          }
          const p = toWorld(e.x, e.y);
          if (!p) return;
          s.painting = true;
          // Scrap and Select act on the model the ray hits first, not on what's round the point.
          const picking = game.tool === 'scrap' || game.tool === 'select';
          const hit = picking ? pickRay(raycaster.ray) : null;
          game.useTool(p.x, p.y, false, picking ? hit && { kind: hit.kind, id: hit.id, x: hit.x, y: hit.y } : undefined);
          return;
        }
        case 'pointermove': {
          s.ndc = e.over ? ndcOf(e.x, e.y) : null;
          const p = toWorld(e.x, e.y);
          if (s.panning) {
            const scale = s.dist * 0.0012;
            s.x -= (e.x - s.panning.x) * scale;
            s.y += (e.y - s.panning.y) * scale;
            s.panning = { x: e.x, y: e.y };
          } else if (s.painting && p) {
            game.useTool(p.x, p.y, true);
          }
          return;
        }
        case 'pointerup': {
          const rc = s.rightClick;
          s.rightClick = null;
          if (e.button === 2 && rc && Math.hypot(e.x - rc.x, e.y - rc.y) < 6) {
            s.painting = false; s.panning = null;
            game.resetCursor();
            return;
          }
          if (s.painting) game.toolUp(toWorld(e.x, e.y)?.x);
          s.painting = false; s.panning = null;
          return;
        }
        case 'wheel':
          s.dist = Math.min(CAM.far, Math.max(CAM.near, s.dist * (1 + Math.sign(e.deltaY) * 0.1)));
          return;
        case 'keydown': case 'keyup': {
          if (e.kind === 'keydown') s.keys.add(e.key.toLowerCase()); else s.keys.delete(e.key.toLowerCase());
          // The same keys drive a vehicle, when the player is driving one. Space toggles the drill.
          const k = (...names: string[]) => names.some((n) => s.keys.has(n)) ? 1 : 0;
          const toggle = e.kind === 'keydown' && e.key === ' ' && !e.repeat && !!game.driving;
          game.drive = { throttle: k('d', 'arrowright') - k('a', 'arrowleft'), tilt: k('w', 'arrowup') - k('s', 'arrowdown'), drill: game.drive.drill !== toggle };
        }
      }
    });
  }, [camera, game]);

  useFrame((_, dt) => {
    const s = state.current;
    // Follow the base down its shaft, and land on it when the intro ends (or is skipped).
    if (game.intro.phase !== 'done' || s.following) {
      const d = game.layout.depot;
      s.x = d.x;
      s.y = d.y + game.intro.offset + 0.9;
      s.dist += (CAM.follow - s.dist) * Math.min(1, dt * 2);
      s.keys.clear();
      s.following = game.intro.phase !== 'done';
    }
    const k = (...names: string[]) => names.some((n) => s.keys.has(n)) ? 1 : 0;
    const v = game.driving;
    if (game.focus) {
      // Something is playing out (a recovery): the camera goes where the game says.
      s.x += (game.focus.x - s.x) * Math.min(1, dt * 3.5);
      s.y += (game.focus.y - s.y) * Math.min(1, dt * 3.5);
    } else if (v) {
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
    game.pointer = view.cursor;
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
 * drones' range. The plain cursor, Scrap (which picks by the pointer's ray, see ScrapHighlight)
 * and the hologram tools get none.
 */
function Cursor({ game, preview }: { game: Game; preview: boolean }) {
  const { cage, floorPlate, tint } = useMemo(() => {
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
    return { cage, floorPlate, tint };
  }, []);
  useEffect(() => () => { brush.mode.value = 0; }, []);
  useFrame(() => {
    if (preview) {
      // Behind the loading screen: everything shown in mid-view, so its shaders compile then.
      for (const o of [cage, floorPlate]) { o.visible = true; o.position.set(game.view.x, game.view.y, 0); }
      return;
    }
    const c = view.cursor;
    const tool = game.tool;
    const isBrush = !!c && (tool === 'dig' || tool === 'level' || tool === 'cancel');
    cage.visible = isBrush;
    floorPlate.visible = false;
    brush.mode.value = isBrush ? (tool === 'cancel' ? 2 : 1) : 0;
    brush.floor.value = -1e6;
    if (!c) return;
    const bad = tool === 'cancel' || !game.inDigRange(c.x, c.y);
    tint.value.set(bad ? '#ff5544' : '#ffbe2e');
    brush.tint.value.copy(tint.value);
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
    </>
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

/**
 * With the Pump tool, a hologram of the pump where it would hang, its intake dropped as far as it
 * would reach: green when that's into water, cyan when it can hang there but would come up dry,
 * red when it can't hang there.
 */
function PumpHologram({ game }: { game: Game }) {
  const group = useRef<THREE.Group>(null!);
  const { material, tint } = useMemo(hologramMaterial, []);
  const pump = useMemo<Pump>(() => ({ id: -1, x: 0, y: 0, intake: { len: 0, port: null }, status: 'dry', flow: 0 }), []);
  useFrame(() => {
    const c = view.cursor, show = game.tool === 'pump' && !!c;
    group.current.visible = show;
    if (!show) return;
    const site = game.pumpPreview(c.x, c.y);
    // The group carries the cursor's place; the model hangs at its own (0, 0) inside it.
    group.current.position.set(site.x, site.y, 0);
    pump.intake.len = Math.max(0.05, site.reach);
    tint.value.set(site.error ? '#ff4a3a' : site.wet ? '#5aff7a' : '#5fe3ff');
  });
  return <group ref={group} visible={false} renderOrder={15}><PumpModel pump={pump} material={material} /></group>;
}

/**
 * With the Girder tool, a hologram of the girder: while dragging, the span the drag would build
 * (clipped to rock and the length limit); before that, a short stub at the cursor.
 */
function GirderHologram({ game }: { game: Game }) {
  const { material, tint } = useMemo(hologramMaterial, []);
  const [site, setSite] = useState<{ x: number; y: number; length: number; key: string; ramp?: { angle: number; dir: 1 | -1; anchored: boolean } } | null>(null);
  useFrame(() => {
    const c = view.cursor, drag = game.girderDrag;
    let next: typeof site = null;
    // A ramp: drawn where it will come to rest, lowered.
    if (game.tool === 'ramp' && (drag || c)) {
      const r = drag ? game.rampSite(drag.x0, drag.y0, drag.x1) : game.rampSite(c!.x, c!.y, c!.x + CELL);
      next = { x: r.hx, y: r.hy, length: r.len, key: `r${r.hx}:${r.hy}:${r.dir}:${r.len}:${r.rest.down.toFixed(3)}`, ramp: { angle: r.rest.down, dir: r.dir, anchored: r.anchored } };
      const bad = drag ? !!r.error : /open space|floor/.test(r.error ?? '');
      tint.value.set(bad ? '#ff4a3a' : '#5fe3ff');
    }
    if (game.tool === 'girder' && (drag || c)) {
      const g = drag ? game.girderSite(drag.x0, drag.y0, drag.x1) : game.girderSite(c!.x, c!.y, c!.x + CELL);
      const length = (g.i1 - g.i0 + 1) * CELL;
      next = { x: g.i0 * CELL + length / 2, y: (g.j + 0.5) * CELL, length, key: `${g.i0}:${g.i1}:${g.j}` };
      // Before the drag starts, only being in rock (or a building) counts as an error.
      const bad = drag ? !!g.error : /open space/.test(g.error ?? '');
      tint.value.set(bad ? '#ff4a3a' : '#5fe3ff');
    }
    if (next?.key !== site?.key) setSite(next);
  });
  if (site?.ramp) return <group key={site.key} position={[site.x, site.y, 0]} renderOrder={15}><RampBody length={site.length} angle={site.ramp.angle} dir={site.ramp.dir} anchored={site.ramp.anchored} material={material} /></group>;
  return site ? <group key={site.key} position={[site.x, site.y, 0]} renderOrder={15}><GirderBody length={site.length} material={material} /></group> : null;
}

/**
 * With the Scrap tool, whatever the pointer's ray hits first (view.pick) lights up red: the thing
 * itself, as its model's shape, or for a pipe or wire, the span of it Scrap would take down. With
 * the plain cursor, a ramp under the pointer glows faintly amber, to show a click will swing it.
 */
function ScrapHighlight({ game }: { game: Game }) {
  const { mesh, holo } = useMemo(() => {
    const holo = hologramMaterial();
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), holo.material);
    mesh.matrixAutoUpdate = false;
    mesh.renderOrder = 15; mesh.frustumCulled = false; mesh.visible = false;
    return { mesh, holo };
  }, []);
  const seen = useRef('');
  useFrame(() => {
    const scrap = game.tool === 'scrap';
    const p = scrap ? view.pick : game.tool === 'select' && view.pick?.kind === 'ramp' ? view.pick : null;
    // A whole model's surfaces add up where they overlap: half strength reads as one red glow.
    holo.tint.value.set(scrap ? '#ff5a2a' : '#ffb347');
    holo.fade(scrap ? 0.5 : 0.16);
    // A pipe or wire lights up the span Scrap would take down; depots can't be scrapped, so they don't light up.
    const span = p && (p.kind === 'pipe' || p.kind === 'wire') ? game.lines.spans.get(p.id) : undefined;
    const root = p && !span && p.kind !== 'pipe' && p.kind !== 'wire' && p.kind !== 'depot' ? p.root : null;
    // A ramp's shape changes as it swings: merged again at each new angle.
    const swing = p?.kind === 'ramp' ? game.ramps.find((r) => r.id === p.id)?.angle.toFixed(3) : '';
    const key = span ? `span:${span.id}:${game.lines.version}` : root ? `${p!.kind}:${p!.id}:${root.uuid}:${swing}` : '';
    if (key !== seen.current) {
      // A new thing under the pointer: its shape, merged once while it stays there.
      seen.current = key;
      mesh.geometry.dispose();
      mesh.geometry = span ? spanShape(span.kind, ...game.lines.ends(span)) : root ? mergeShape(root) : new THREE.BufferGeometry();
    }
    mesh.visible = !!(span || root);
    if (root) { root.updateWorldMatrix(true, false); mesh.matrix.copy(root.matrixWorld); } else mesh.matrix.identity();
  });
  return <primitive object={mesh} />;
}

/** Dashed ring marking how far from the base the drones will dig; brighter with the Dig tools. */
function DigRange({ game }: { game: Game }) {
  // One ring per base: rebuild the set when a base is added.
  const [count, setCount] = useState(game.bases.length);
  useFrame(() => { if (game.bases.length !== count) setCount(game.bases.length); });
  return <>{game.bases.slice(0, count).map((b) => <DigRing key={b.id} game={game} x={b.x} y={b.y + 1} />)}</>;
}

/**
 * The rings' shader, shared by every ring (its opacity read off the material, as rustMaterial's
 * colours are), so an outpost's ring doesn't compile one of its own.
 */
let digRingGraph: { color: any; opacity: any } | null = null;
function digRingMaterial() {
  const { atan, materialReference, positionLocal, step, time } = TSL as any;
  // 90 dashes that creep slowly around the ring.
  digRingGraph ??= {
    color: TSL.color('#7fd8ff'),
    opacity: step(0.45, atan(positionLocal.y, positionLocal.x).mul(90 / (2 * Math.PI)).add(time.mul(0.6)).fract()).mul(materialReference('ringOpacity', 'float')),
  };
  const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthTest: false, depthWrite: false });
  Object.assign(m, { ringOpacity: 0.2 });
  m.colorNode = digRingGraph.color;
  m.opacityNode = digRingGraph.opacity;
  return m as THREE.MeshBasicNodeMaterial & { ringOpacity: number };
}

function DigRing({ game, x, y }: { game: Game; x: number; y: number }) {
  const mesh = useMemo(() => {
    const r = game.digRadius;
    const mesh = new THREE.Mesh(new THREE.RingGeometry(r - 0.05, r, 360), digRingMaterial());
    mesh.position.set(x, y, 0.06);
    mesh.renderOrder = 19;
    // Never culled, so the loading screen's compile includes it while it's out of view.
    mesh.frustumCulled = false;
    return mesh;
  }, [game, x, y]);
  useFrame(() => {
    mesh.material.ringOpacity = game.tool === 'dig' || game.tool === 'level' || game.tool === 'cancel' || game.tool === 'outpost' ? 0.75 : 0.18;
  });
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
    if (renderGate.open) drawFrame(gl as unknown as THREE.WebGPURenderer, scene, camera);
  }, 1);
  return null;
}
