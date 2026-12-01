# Clankworks — notes for Claude

A 2.5D mining/colony game: React Three Fiber on `three/webgpu` (TSL node materials, compute
shaders), rapier2d physics, a CPU voxel grid plus GPU fields. README.md has the full design and
architecture; read its sections only when a task needs them. This file is the map.

## Where things are
- **Two threads.** The game (simulation, GPU kernels, renderer on an OffscreenCanvas) runs in a
  worker: `src/worker/run.tsx` (entry `sim.worker.ts` → `shim.ts` → `run.tsx`). The page has only
  the HUD, loading screen, input forwarding and sound: `src/App.tsx`, `src/ui/` (`sim.ts` is the
  page's side of the worker). Messages and the per-frame `HudState` are in `src/worker/protocol.ts`;
  `src/worker/state.ts` builds `HudState`.
- `src/game/Game.ts` (~5k lines): all game logic (tools, buildings, the base's wings, depot
  siting, vehicles, drones, struts, collapses, the base's voice, tutorial). `src/game/defs.ts`:
  what the HUD shares with it (tools, costs, alerts, tutorial, material key, `Mood`,
  `FACE_STYLES`), so the page never loads Game.ts. `tech.ts`: research
  tree and building constants (`DEPOT`, `GIRDER`, ...), and vehicle designs (`VehicleDesign`,
  `VEHICLE_PARTS`, `vehicleStats`, `vehicleGeom`: shared by the game, the model and the HUD's
  design panel, `src/ui/Designer.tsx`). `inspect.ts`: the Info tool's cards. `services.ts`: pipes and wires (`ServiceLines`, `Game.lines`:
  spans between nodes, their networks and the cells they run through; `PORTS` on the buildings),
  drawn by `src/render/services.tsx` at `Z_PIPE`/`Z_WIRE`. `ports.ts`: fluid ports, the built sources and sinks
  of the GPU fluid field (`Game.ports`), credited exactly from GPU flow counters.
- `src/sim/`: terrain arrays, worldgen, contours → colliders, integrity/collapse, pathfinding.
  `src/gpu/`: GpuSim and its TSL compute kernels (fluids, heat, mesher, particles).
- `src/render/`: `Scene.tsx` (camera rig, cursor/brush, holograms, post-fx, Present),
  `Entities.tsx` (~2.35k lines: drones, struts, smelter, outpost, girder, depot, vehicle, `Preload`),
  `batching.tsx` (`Baked`/`Instance`: fewer draw calls), `Base.tsx`/`baseModel.tsx` (main base and its shared kit),
  `face.tsx` (the base's face: a kaomoji acting out each mood on a widescreen scope), `stockpile.tsx` (the pallet
  racks), `sightGlass.tsx` (sight windows into the boiler and a tank: water level and slosh), `materials.ts` (terrain/rock/rust/hologram shaders), `lightPool.tsx`, `renderGate.ts`,
  `input.ts`, `mount.tsx` (WallMount).
- `src/config.ts`: world size, `CELL` (0.25m of terrain, 0.25 / `MODEL_SCALE` world units), `DEPTH` 2,
  z planes (`BAY_Z`, `Z_ACTORS`, `Z_LANE`).
  Struts stand at `Z_STRUT` (−1.44) in Entities.tsx.

## Rules that aren't obvious from one file
- **World units are the models' units, not metres of terrain.** The models are `MODEL_SCALE` (1.2)
  times the size they were built against the cells, so `CELL` is 0.25 / 1.2. Write models,
  physics and placements in world units as usual. Write terrain things in cells: anything
  sized to the models but counted in cells goes through `modelCells` (layout round the base,
  showroom bays, `maxSpan`); terrain sizes kept in world units are divided by `MODEL_SCALE`
  (dig brush, `DIG_RADIUS`); terrain shader patterns read `positionWorld * TERRAIN_UV`. Metres
  shown to the player go through `metres()`. Never write 0.25 for a cell.
- **Worker code has no DOM.** No `window`, `document`, `localStorage`, AudioContext or
  `location` in anything under game/sim/gpu/render/worker. URL flags come from `src/params.ts`;
  sounds go through `setSoundRemote` in `game/audio.ts`. The HUD sees only `HudState`; HUD
  actions are `sim.call(...)` (whitelisted in `run.tsx`) or `sim.set(...)`.
- **Vehicles are built to a design** (`Vehicle.design`/`geom`/`stats`): read hull size, wheel
  positions, bin size and torque from those, never fixed constants. Torque is the wheel motors'
  force cap, shared among the wheels held back by the load (free ones keep 5%, out of the same
  total: the wheels never push more than the engine's torque between them); mass is shared between hull and
  wheels (`VEHICLE.wheelShare`) because light wheels under a heavy hull make rapier's joints go
  soft and the vehicle stalls at any torque. Climb figures (`vehicleStats`) are calibrated on a
  26° cut ramp (the long chassis's `pull`): re-check them if the driving physics changes. The long
  chassis's middle axle moves (`Vehicle.axles`, `axleOffsets`): use those, not `geom.wheelXs`.
  Its axles are sprung: each wheel hangs on a carrier body sliding on the hull
  (`Vehicle.carriers`/`mounts`, `updateSuspension`), so anything that moves a vehicle by hand
  moves `vehicleBodies(v)`, never just the hull and wheels.
  A heavy-duty frame's rear tyres are bigger and swap ends in a turn (`Vehicle.wheelRs`,
  `wheelRadii`, `axleY`): `geom.wheelR` is only the front one's. Fittings are set out from the
  front (`geom.foreX`, `boilerX`, `stacks`, the same on every design; `panelX`, the circuit panel); the long chassis carries its bin on the frame
  (`geom.binOnDeck`, `bucketY`), and the short one can't take the large bin. The cargo slot is a
  bin or a water tank (`design.cargo`, `hasBin`), and `drill` may be `'none'`; a drill needs a
  bin. The drill cuts to a floor line (`Vehicle.bore`, `boreLine`): it follows the front wheel
  until it has cut rock, then stays fixed in the world while the aim holds; re-aimed, it carries
  on from the floor already cut. `levelDrill` (C) swings the aim to exactly 0. Parts other than
  the starting ones need research (`PART_TECH`, `lockedParts`): the design
  panel hides them, `buildVehicle` refuses them; the debug level and showroom unlock them all.
- Levels: `normal`, `debug`, `lines` (the lines demo: the debug level in a taller bedrock cavern, with pipes and wires
  hung over it, `setUpLinesDemo`), `vehicles` (the showroom, `?level=vehicles`: the 82 buildable designs, `buildableDesigns`, in a
  bedrock gallery of rows of 16 (`showroomRows`), `layout.gallery`, with a depot at its left end), `turns` (the turn demo: a
  vehicle per `TURN_STYLES` entry on each wheelbase, on autopilot via `Vehicle.demo`) and `faces`
  (the face demo: the base talking through a line in each mood).
- **The start is laid out for the tutorial** (worldgen.ts): the cavern stops just right of the
  boiler, and the depot's site beyond is dirt the player levels first (`Game.depotSiteClear`;
  `digDepotSite` clears it at once for the face demo and tests). Its copper lens is the only copper
  near the base (`COPPER_CLEAR`); the rest lies below the floor. The struts (`strutCols`, in cells)
  and `WINGS` are set out together, evenly spaced: move one, re-space the others.
- **The base keeps one drone** (`MAIN_PADS`, one pad at `PAD_X`, derived from `FACE` so it sits
  in the deck's room right of the face). The furnace (a `Smelter`) and its vehicle depot aren't
  placed: `deployFurnace`/`deployDepot` unfold them left of the stockpile racks and from the
  base's right (`WINGS` in base.ts; the depot is `wing`, its left ramp in front of the base). The start
  cavern's struts stand clear of them. `placeDepot` stays for the showroom and tests.
- Buildings' rust (world-space `rustMaterial`) is light and patchy; vehicles' and drones' (`local`)
  is heavier and streakier. Both are the one `rustGraph` per space, so tune it there.
- **The research tree is rings** (`RINGS`, `Tech.ring`/`track`/`angle` in tech.ts), drawn by
  `src/ui/TechTree.tsx`. A ring's gate (`gate: true`, on the barrier inside it) opens it: check
  prerequisites with `techNeeds(t)`, never `t.requires` alone. `Tech.condition` is a threshold
  (`Game.techCondition`, `HudState.conditions`); outposts need the `outposts` gate.
- **The boiler powers the base** (`Game.boiler`, `updatePower`; `BOILER`, `POWER_DRAW` in tech.ts):
  powered machines work at `boiler.ratio` of their speed. Research is timed (`Game.researching`);
  tests finish a project at once with `researchNow`.
- **The base talks**: it's K.O.I., the helper AI on its face. `info`/`warn` also `say` the line
  (`Game.voice`, a short queue, with a `Mood`); the HUD's `Koi` bubble (Hud.tsx) types it out
  over the face, and holds the tutorial step (`TUTORIAL` lines are K.O.I.'s), a conversation
  (`koiConverse`, clicked through) or an offer (`makeKoiOffer`). `HudState.koi`.
- Driving the other way reverses; a vehicle only turns round on `turnVehicle` (Q), or the turn
  demo's autopilot. It turns round as its `turnStyle` has it (`turnStyleFor(design)`: hop for the short
  light-duty one, jack and spin otherwise; `turnTime(v)`, not a constant); `turnPoses` in
  Entities.tsx poses it, and `turnLift` (Game.ts) is how far it lifts, so a docked drone follows. The `whole` styles draw the whole model mirrored when facing left, so
  wheels and mudguards are placed in the turning `body` group, not from physics, during a turn;
  the others mirror the `hull` group's fittings by `facing`.
- **Vehicles are drawn baked and instanced** (`src/render/batching.tsx`): each draw costs ~13µs
  of CPU, so a model of many little meshes doesn't scale. A design-dependent fitting goes in the
  hull's `<Baked>` in VehicleModel; one every design shares goes in `VEHICLE_KIT` with an
  `<Instance part=...>` where it sits. Anything that moves or toggles inside either (a ref'd
  mesh, spinning rings) must sit outside `Baked` or be marked `userData={{ live: true }}`, or it
  freezes. Local rust reads `positionGeometry`, since instancing overwrites `positionLocal`.
- Depots build and refit as timed jobs (`Depot.job`, `updateDepots`; tests call
  `finishDepotJobs`); a new vehicle phases in from `VehicleHologram` (`Vehicle.age`). A tank's
  water and hose are `Vehicle.water`/`hose`; the hose's nozzle is a fluid port (`ports.ts`, one
  port per cell: the first keeps a shared cell). `releaseWater` pours water back into the world.
- Pipes and wires are spans between nodes, not cells (`ServiceLines`): a drag's ends snap to a
  port, node or span (`snap`), `check` says why a span can't go, `cut` splits spans where cells
  fill in. Pumps (`Game.pumps`, `updatePumps`) join the networks with a span through their 3×3
  cells; the base's cells and ports (`baseCells`) are where pipes reach the boiler and wires take
  its power. Pipe ports sit on a building's back plate (on the wall, `PLATE_FRONT` in
  services.tsx): `lineBits` bends a pipe ending at one back into it, so it takes the ports. Pipes
  can't run through wall-hung buildings' cells (`ServiceLines.walled`; depots are exempt). The renderer merges each kind's spans into a few meshes with `userData.pickIds`, so
  `pickRay` gives a pipe or wire pick the span's id.
- Stuck vehicles (`checkStuck`) get K.O.I.'s offer of help; the winch is `Vehicle.winch`
  (`toggleWinch`, `fireWinch`, `updateWinch`, a spring capped at `VEHICLE.winch.pull` times its
  weight); `recoverVehicle` plays a sequence (`Game.recovery`, `Game.focus` steers the camera,
  `Vehicle.ghost` fades it into its hologram) ending in a `recover` depot job.
- Vehicle programs (`program.ts`: chips, jumper wires, the interrupt rail) are kept on the
  `Depot`; `Vehicle.auto` is the run. `autoInput` drives through the same input as the player
  (`updateVehicles`), so anything a driven vehicle does, a programmed one does too. The HUD's
  breadboard (`src/ui/Breadboard.tsx`, `HudState.program`) edits it with `setProgram`; its jumpers
  are laid by `src/ui/breadboardRoute.ts`, and the Start interrupt's wire is `Program.start` (UI
  only, not a `Jumper`). Drive to goes to a beacon or `home`. Beacons are `Game.beacons`. Passing (`updateTraffic`, `yieldInput`) only moves a vehicle's drawn depth
  (`Vehicle.lane`, `Game.laneZ`): use `laneZ(v)`, not `Z_LANE`, for anything drawn on a vehicle.
- Girders run from the cutaway face to `GIRDER.depth`, in front of the struts: they cross strut
  columns, and struts brace through girder rows (strut search uses `isOpen`, not `isClear`).
  Ramps (`Game.ramps`) are hinged girders with a collider posed by `poseRamp` (an attached
  collider must be moved with `setTranslationWrtParent`, not `setTranslation`); on rock, a fixed
  anchor collider too (`Ramp.anchor`, `rampAnchorOutline`, shared with the model). A ramp with a
  vehicle on it can't be swung (`rampRider`). Girder end fittings follow `girderHold`;
  their grout pads and strut arms are measured in the game (`Girder.ends`, `fitGirderEnds`) and
  collide as drawn.
  A girder end may also butt against a building's side (an `occupied` cell). Depots' ramps are
  refitted whenever the terrain or girders change (`updateDepotSides`, `girderEdits`); girders may
  run through a depot ramp's cells (`Depot.sideCells`), which then come to meet them. Girders
  don't block drones (not in `nodeOpen`, no `G_BOT` in their collider): a drone crossing one is
  drawn in front of the cutaway face (`girderNear`, `GIRDER_PASS_Z` in Entities.tsx).
- With no throttle the parking brake eases on (`Vehicle.brake`, `VEHICLE.parking`: slowly with a
  driver or program at the wheel, quickly with nobody), up to hard (`VEHICLE.brake`); once it's
  fully on, a vehicle that's all but still is held where it stopped (`Vehicle.parked`). Anything
  that moves vehicles by hand should expect that.
- **Picking is by ray against the models** (`src/render/pick.ts`): a model that can be scrapped
  or selected registers its group with `usePick(ref, kind, id)`, and the Scrap and Select tools act
  on `pickRay`'s first hit (`useTool`'s `pick`, `Game.scrapPicked`), not on what's round the
  cutaway-face point. A vehicle registers its hologram's merged shape, since most of it is drawn
  instanced. Pipe, Wire and Pump take `view.cursor` on their own back-wall plane (`Z_PIPE`/`Z_WIRE`).
- Right-click (`resetCursor`) puts a tool down first; only with the plain cursor does it get out
  of the vehicle. A left-click never gets out (`selectAt`). The plain cursor casts against ramps
  alone every frame (`pickRay(ray, 'ramp')`, for the hover glow in `ScrapHighlight`): casting
  against every model each frame slows the worker enough to break the GPU-timed tests.
- A vehicle's drone bay is a landing pad (`vehicle<id>:0` in `Game.pads`); its drone unloads
  into the bin, not the stockpiles.
- **Never add a `<pointLight>`.** Use `PoolLight` (`lightPool.tsx`): the scene has a fixed pool of
  16 real lights. Changing the light count recompiles every shader.
- **Material variants share one shader.** Don't bake per-variant constants into TSL graphs; build
  the graph once and read values with `materialReference` (see `rustGraph`, `hologramGraph`,
  `digRingMaterial`). Each distinct graph is another slow shader compile on Windows.
- **Anything that first appears mid-game goes in `Preload`** (Entities.tsx), or it compiles on
  first draw and stalls the game. Check with the renderer's
  `_pipelines.programs.fragment` count before and after.
- **Buildings hang off the back wall** via `WallMount`, and use the base's kit
  (baseModel.tsx). Keep their depth clear of the strut plane (the depot runs z −1.18 to −0.08).
- Holograms reuse the building's `*Body` component with `material={holo}` (the pump's is
  `PumpModel` with `material`); lights and glow materials are skipped when `material` is passed.
  A vehicle's hologram is `VehicleShape` (the kit parts drawn in place at rest, plus `HullParts`)
  merged once per design: place a new fitting in it as well as in VehicleModel. `holo.cut(y)` builds
  a hologram up to a world height (a depot job's progress).
- Dig orders: cells whose centres are inside the brush; a dug cell is zeroed once it gives way
  (terrain.ts `carve`).
- Ceilings (integrity.ts `ceilings`) are judged on `span`, which arch credit (`archSpan`) can make
  less than `width`; use `width` for anything about how wide a ceiling is. Skip ceilings that aren't
  `whole` (they run into an unloaded chunk, whose cells read as bedrock).
- Liquid is drawn as a level per cell (`liquidCell`, smoothed between columns by `liquidAt` in
  materials.ts), sitting on the floor the mesher draws; the slice, the lid (`waterLidMaterial`,
  drawn by `Fluids`) and the caustics must agree on it, so change the level or the ripple
  (`surfaceRipple`) in one place. Above the low tier the one fluid slice marches each view ray back
  to the depth buffer (`viewportDepthTexture`) or the back wall and tints by the length under water.
  Water colours are linear: keep them dark (a filter over what's behind), or it glows pale in an
  unlit pit. Storage reads in those shaders go through `liquidBufs`: each `Buf.ro()` is a binding
  of its own, and a fragment shader may have only 8 storage buffers. `fluidStep`'s surface-tension
  film holds only between cells on level floors, so slopes drain.

## Testing (WSL)
- `npm run typecheck`, `npx vite build`.
- Browser tests run in Windows Chrome on the real GPU (WSL Chromium can't do WebGPU):
  `VIEWPORT=1280x800 HEADLESS=1 node scripts/win.mjs scripts/smoke.mjs` (80 checks, ~4 min) and
  `... scripts/debug-level.mjs` (49 checks). `HEADLESS=0` for profiling.
- The game lives in the worker: tests use `inSim(page, fn, arg)` / `waitForSim` from
  `scripts/browser.mjs` (in `fn`, `window` means the worker's globals: `window.__game`,
  `window.__view`, `window.__quality`, and `__CELL`, which the scripts also copy to Node's global).
  Only HUD/DOM checks use `page.evaluate`. Cell offsets laid out round the base or a vehicle scale
  with the models (`S(n)` in the scripts). Step the game with `await g.advance(seconds, each?)`,
  never a loop of `g.update`: it holds the live frame loop paused, so steps are exact, and waits
  for each fluid readback where it falls due, so what the game sees of the GPU's fluids is the
  same however busy the GPU is (played live, readbacks land whenever the GPU gets to them).
  `g.settleFluids()` before comparing a fluid snapshot with what ports or vehicles were credited.
- Terrain streams in by 32-cell chunks round the camera (`wantedChunks`): a test that writes cells
  away from the base must first have them loaded (`isLoadedCell`), or the writes are lost when the
  chunk's generator fills it in. `g.advance` holds back the drawn frames that report the camera,
  so set `g.view` as well as `__view.goto`. The start aquifer lies just under the cavern floor to
  the right of the depot: a test building there fills it in.
- The ramp climb (debug-level) runs until the vehicle is clearly up or clearly rolling back, so
  how long the heavy engine takes doesn't decide it.
- Throwaway check scripts go in `scripts/_*.mjs` and get deleted afterwards; screenshots
  (`smoke-*.png`, `check-*.png`) aren't committed.

## Conventions
- Work and commit on `main` until told otherwise (no other branches); don't push unless asked.
- Before any push: check this file against the codebase (what changed since `origin/main`) and
  commit any updates first. A hook (`.claude/hooks/claude-md-before-push.mjs`) blocks `git push`
  until the check is recorded for the current HEAD; its message gives the steps.
- Comments explain why, in plain sentences, matching the surrounding density. Keep README.md's
  relevant section in step with behaviour changes.
