# Clankworks: Rustbucket Logistics

A vertical-slice prototype of the colony sim described in [`design.md`](design.md), built with
React Three Fiber, three.js `WebGPURenderer`, and Rapier 2D. Every parallel per-cell workload
runs as a WGSL compute kernel, written with three.js `wgslFn()`.

```sh
npm install
npm run dev        # http://localhost:5287 — needs a WebGPU browser (recent Chrome / Edge)
npm run smoke      # end-to-end test in Chromium (see Testing)
npm run smoke:win  # same test from WSL, in Windows Chrome on the real GPU
npm run debug-level:win  # checks the debug level, the vehicle turning around, designed vehicles, the showroom and the turn demo
npm run build
```

## Playing

The world is 128m wide and 192m deep. A shift opens with your steam-age base drilling its own
shaft from the surface down to a flat-floored cavern 30m underground, then deploying: brackets
clamp it to the back wall, and the stockpile racks, lamps and bulbs unfold (`Space` skips). Everything you haven't explored is hidden under fog of war; the drones' lamps and
the base push it back as they go. Underground there is very little ambient light, so the base's
gas lamps, the drones' headlamps, glowing machinery and magma provide most of it.

A short tutorial follows, a one-on-one with K.O.I. (the Knowledge Operations Interface), the
base's helper AI on its face: each step is a line in its speech bubble, with a checklist under it
that ticks itself as you do things. K.O.I. cheers when the last box is ticked, and the next step
starts a moment after:
1. Pan and zoom the camera.
2. Hover the inventory bar at the top.
3. Pick the Dig tool, then a building, then go back to Select.
4. Show the Material layer, toggle a material in its key, and go back to Normal.

Each tour step points a line from the bubble at the part of the HUD it describes, and can be
skipped. With the face out of view, the bubble waits at the screen's edge, pointing back at it;
clicking it brings the face into view.

K.O.I. can also hold a conversation (`Game.koiConverse`): lines the player clicks through. And it
can make an offer (`makeKoiOffer`), which waits in the bubble to be taken up (Yes, please) or
turned down; taking it up starts the conversation the offer brings.

Objectives follow: **clear a site for the depot** (the start cavern stops just right of the
boiler; pick Level and flatten the dirt beyond it, about 5m out, `Game.depotSiteClear`, and
deliver 5 ore from the copper in it), deploy the furnace and make 3 plates, then save 4 plates
and deploy the vehicle depot onto the levelled ground. Then the water arc, the early game's
goal: the boiler is drinking its reserve, so **find water** (build a vehicle and explore until a
pocket of water is revealed: the first, an ice-rimmed aquifer off to the right of the start, its
water a little below the cavern's floor, is out of the base's sight; K.O.I.'s scans point the way
to the nearest water with a blue tag pinned to the screen's edge, `Game.scanHint`, until it's found), **get a water tank** (research it, then refit the vehicle with one),
**haul water** (1,000 litres into the boiler by tank), and finally **pump and pipe** it (hang a
pump over the water, pipe and wire it to the base, and pump 500 litres). Outposts can't be
researched until that's done (`Game.waterSupplied`). Then **more copper**: the start's deposit
won't last, so K.O.I.'s scans point (a copper tag this time) to a richer seam well below the
base, and suggest ramps to get down to it and back (`Game.foundCopper`: copper revealed well under
the cavern's floor). Objectives draw no pointer lines and can't be skipped.
You start with one drone and no plates.

The base is a steam boiler powered by quantum energy, a bit worse for wear
(`src/render/baseModel.tsx`): a riveted boiler hung off the back wall with its violet core seen through a
copper-framed window cut in its shell, a steam engine turning a pair of cogs, an AI brain behind
an open service door with nixie tubes turning over hex beneath it, live gauges, a side stack that
puffs, and a raised landing deck with glowing circuitry. The base keeps one mining drone, on the
one pad on that deck; more drones need more pads, an outpost's or a vehicle's drone bay. The
furnace, depot, outposts, drones and the vehicle share its look: matte brass, weathered copper
and clean iron, small violet quantum ports, red nixies, gauges and glowing circuit traces.

**Its boiler and power.** The quantum core boils the boiler's water into the steam that powers
the base (`BOILER` and `POWER_DRAW` in `src/game/tech.ts`, `Game.updatePower`). It holds 7,500
litres and makes up to 40 kW, and every kilojoule it makes boils some water off. What draws on it:
its lamps, the main base's drone pad while a drone charges, the furnace while it smelts, and
research while a project runs. When the base asks for more than the boiler makes, every one of
those works at the same fraction of its speed. Dry, the boiler falls back to 5 kW from the core
alone, so nothing stops, but everything crawls. The base warns as its water runs down (half, a
quarter, nearly dry, dry). The top bar's boiler gauge shows the water left and the power made
against the power asked for; the Info card on the base says the same, and a tall sight window
in the boiler's side shows its water at its level, simmering with bubbles while there's water to
boil (`src/render/sightGlass.tsx`). Under 10% water (`BOILER.low`) the boiler's alarm goes up
(`Game.boilerAlarm`): the sight window's glass pulses a dim yellow and a tag over it gives the
water left; under 1% (`BOILER.dry`), empty included, the glass pulses a dim red, quicker, the tag
says it's dry, the lamps outside the middle third of the screen (across) dim to save what power
there is (`LightPool`'s `dim`), and K.O.I. looks concerned between lines. Outposts' pads and vehicles' drone bays charge without it,
for now.

**Its face.** Left of the pad, the base wears K.O.I.'s face on a widescreen green phosphor scope in a
flat-fronted, round-cornered riveted iron box, its talk lamp, knobs, buttons and nameplate evenly
spaced down the right
(`src/render/face.tsx`), and talks to you through it: each log line is also said aloud, typed out
in a speech bubble over the face while its mouth moves, a few lines queued at most. The face is a
kaomoji acting out the line's mood (`Mood` in `defs.ts`, `ANTICS` in `face.tsx`): putting on
sunglasses when there's nothing much to say, waving at news, dancing when elated (an upgrade,
research, the quota), sweating more and more at warnings, flailing at cave-ins, looking about at
an order it can't carry out, and snoring after 40s of silence; while the boiler's dry it frowns,
glancing about, too uneasy to nod off. It blinks and glances toward the
cursor. The **face demo** (`?level=faces`) shows the base with both wings out, talking through a
line in each mood. The pad sits in the middle of the deck's room right of the scope (`PAD_X`).

**The base's upgrades.** The furnace and the vehicle depot aren't placed: they're upgrades that
unfold from beside the base (`WINGS` in `src/game/base.ts`). **Furnace** (`4`, 8 scrap) unfolds
on the left, beyond the stockpile racks, and smelts the stockpile. **Depot** (`7`, 6 scrap + 4 plates) unfolds on the right,
ramped down to the floor at both ends, the left ramp running in front of the boiler. Every depot
is 2m wide, so even the long chassis fits on it bin to drill tip with both ends fenced; a vehicle is
built centred on its deck by that whole length. Either can be
deployed once; a furnace lost to a cave-in or magma can be deployed again. The start cavern (9m
of floor, from just past the furnace, where Carl lies, to just past the boiler) has three struts,
set out with the wings so the row along its floor is evenly spaced, about half a unit between
each: one left of the furnace, one between it and the racks, one between the boiler and the
depot's shed. The depot's site beyond is soft dirt under a granite roof, levelled by the player
(the tutorial's first objective). Against the boiler's left end, the **stockpile** is an iron rack on the wall
with two decks of pallets, one per resource, colour-tagged: heaps of copper, iron and titanium ore
and scrap in low collars below, stacked copper plates and criss-crossed iron and titanium ingots
above, each filling as the stock grows (`src/render/stockpile.tsx`).

**Ores and expansion.** Near the base there's one copper deposit, in the depot's site: about 70
ore, enough for the depot, the first vehicle, the water arc and a few early projects. Every other
bit of copper lies below the cavern's floor, none of it within 12m of the base, so more copper
means going down for it (a richer seam lies about 13m below, which K.O.I. points to once the water's
flowing). Iron ore starts at the edge of
the starting dig range and becomes common further out; titanium ore only appears 28m or more from
the start, and deeper. The furnace cooks whichever ore you have most of: copper into plates
(2.5 s), iron into iron bars (4 s), titanium into titanium bars (6 s). To reach further, build an
**outpost** (10 copper plates + 8 iron bars, once Field outposts is researched): a satellite base with two more landing pads and its
own 11m dig range. It needs 2m of flat ground and must be at least 20m from any other base.

**Research** (`R`) takes time: one project at a time, paid for when it starts, 30s for a
copper-plate project, 60s for an iron one and 90s for a titanium one at full power (slower when
the boiler can't keep up), and it can be called off for a full refund. The tree is a set of
concentric rings round the quantum core, one per phase of the game (`RINGS`, and `ring`, `track`
and `angle` on each `Tech`). A riveted barrier seals off each ring, and one project sits on it,
the gate: the one closest to what that phase is for. Researching the gate opens the whole next
ring (`techNeeds`: a project needs its own `requires` and the gate of its ring). A gate can also
wait for a threshold (`Tech.condition`).

* **I, Getting started** (copper plates): focused lasers (drones mine 50% faster), then tuned
  rotors (fly 25% faster) and bigger cells (batteries last 50% longer); steam bellows (the furnace
  works 50% faster); riveted girders (6m), then pressed struts (1 scrap instead of 2). Its gate is
  the **water tank**, the way to the boiler's water.
* **II, Water** (iron): arc lasers (twice as fast, and cut titanium), cargo pods (carry 9),
  iron-core cells (twice as long); lattice girders (8m); and the vehicle parts the design panel
  starts without: long wheelbase, then the large bin; heavy-duty frame; heavy engine; a deep
  bucket (twice as big); a hardened bit (drill 50% faster); the heavy drill after the bit and
  the frame; and circuit programming (vehicle programs and the Beacon tool). Its gate is **field outposts**, which can't be researched until the boiler has a
  steady water supply; it unlocks the Outpost tool.
* **III, Expansion** (titanium and the late parts): titanium rotors (50% faster, after the rotors
  and iron-core cells), a riveted hopper (buckets twice again), a titanium tricone (drill twice as
  fast), the tipping bin (tip a load out on the spot, after the large bin), the drone bay (after
  the long wheelbase and heavy engine), and the strut-laying arm, which needs the hopper and
  pressed struts. It braces any ceiling a vehicle drills past 90% of its safe span: it puts a
  strut in the column nearest the ceiling's middle that isn't in the bore ahead, and warns if it
  runs out of scrap.
* **IV, Uncharted**: the next phase, still to come.

The panel (`src/ui/TechTree.tsx`) draws the tree as a circuit etched on an iron plate: projects
are round gauges joined by copper traces, sparks run along the traces out of finished projects
and round open barriers, and the quantum core hums in the middle. Drag to pan, scroll to zoom
(*Whole tree* zooms out to all of it); click a project to read it, and research it from the plaque
below (or double-click it).

**Girders** are flat steel floors one cell thick, running from the cutaway face back to just in
front of the struts (`GIRDER.depth`), so a girder can cross a strut's column and a strut braces
rock to rock straight through a girder's row. Drag one out sideways with the Girder tool: it runs
along the row you pressed on, stops at rock and at the length limit (4m, more with research), and
costs a copper plate a metre. Each end has to rest on rock, butt against a wall, a strut, another
girder or the side of a building (they all hang off the back wall), be bolted to a strut it crosses, or be bolted under the ceiling; a girder dug free at both
ends tears loose. Each end is drawn fixed as the game says it's held (`girderHold`): on rock, a
grout pad poured from the end to the rock beside, under or over it, through the girder's depth,
with an iron bearing plate (like a ramp's anchor). The game measures the pads (`Girder.ends`,
re-fitted as the rock changes) and gives each a collider of the same box, so a vehicle drives
over the joint instead of dipping into the notch between steel and a rough rim. On a strut, which stands behind the girder, a
reinforced arm, as tall as the girder and from the cutaway face back to a collar bolted round its
posts (deck that vehicles drive on, like the grout pads), with knee braces down to the
bottom chord (`GirderEnds` in Entities.tsx). Buildings count a girder as flat ground and vehicles drive on it, but drones aren't stopped by
one: a girder fills the slice from the cutaway face almost back to the drones' plane, so a drone
crossing one eases forward, out past the face, and flies by in front of it (`girderNear`,
`GIRDER_PASS_Z`). Debris still lands on girders.

**Ramps** (`K`; `RAMP`, `Game.ramps`) are hinged ramps, built like the depot's (a pair of
brass-edged track plates on trusses, one under each line of wheels), for getting a vehicle
between two paths one above the other. Press on the floor (or a girder) where the hinge goes and drag
sideways for its length: it swings fully down, or up, until its deck meets rock (75° at most),
found by sweeping it a degree at a time and then narrowing in, so it rests flush. Hinged at a
ledge's edge and lowered, it slopes down to the floor below and a vehicle can drive up onto the
ledge; raised, it's out of the way and the lower path runs on under it. Its truss closes in a V
at each end (no vertical under the deck's ends). Set on rock, its hinge is poured into a concrete
anchor (`RAMP_ANCHOR`, `rampAnchorOutline`, a collider and a grout block through the cave's whole
depth): flush with the floor, tapering into it behind, it fills the bevel the terrain's mesh cuts
at a ledge's edge so wheels roll smoothly onto the deck. With the Select cursor a ramp under the
pointer glows faintly amber; click it to raise or lower it; it swings slowly, carrying whatever
is on it. Not with a vehicle on it, though: a wheel on its deck (`rampRider`) refuses the click.
It won't come down on a vehicle: lowering is refused with one underneath, and one that drives
under it on the way down stops it short until it's clear (`rampObstacle`). The hologram and label show
where it will rest, and warn when it's steeper than 26° (a loaded vehicle may not climb it). It
costs as a girder of its length plus 2 plates for the hinge, scraps for its full cost, and falls to pieces
if its hinge's floor is dug away.

**Pipes and wires** are service lines hung on the back wall point to point (`src/game/services.ts`,
`src/render/services.tsx`): polished copper pipes on rusty iron brackets (`Z_PIPE`) carry water, and
rubber-sheathed wires on brass-capped stand-offs (`Z_WIRE`) carry power, both behind the struts
and the drones. Each is a set of spans between nodes (`ServiceLines`): drag one out with the Pipe
(`8`) or Wire (`9`) tool from where you press to where you let go, at any angle, straight through
open cave (up to 10m a span), shown as a hologram (red where it can't go) with a label of its
length and price; it costs a copper plate a metre (a wire half that). Pipes run straight and bend
smoothly round where two spans meet at an angle, with a tee where more meet; wires sag a little
between their anchors, more over longer, flatter spans. Either end of a drag snaps to a
building's port, to a node (drag on from a line's end to bend it there) or onto a span (it's split
there, for a branch), all of the same kind. Spans sharing a node are one network; spans that only
cross aren't joined. **Ports** (`PORTS`, `Game.linePorts`) are where lines meet the buildings. A
pipe port is a flanged spigot standing out of the building's back plate on the wall (the base's
high on its plate, above the cells it stands in; a pump's beside its barrel, on a plate of its
own): a pipe ending there turns back into it round a smooth quarter bend, like its bends along
the wall, and one joining runs over a port drops into it through a tee. Wire ports are a terminal
coming out of the wall over the base's plate, and one on a pump's bracket. With the Pipe or Wire tool
out, that kind's ports glow with a pulsing ring, which grows when a drag will snap to it, and a
dot marks any node or span the pointer would snap to. A line joins a building through any of the
building's cells, but the ports are where to aim. Pipes run along the wall, so they can't pass
through a building hung there (any but a depot, which stands out in front; `ServiceLines.walled`),
except where they come in to its port. A span runs only through open cells: rubble
settling into a cell cuts any span through it there, leaving what's either side, and so does
falling rock where it lands; the base warns when a line is cut. Scrap takes down the span it
points at (lit up red), for all its copper back. The Pipe and Wire tools (and the Pump) work
where the pointer's ray meets their plane on the back wall, not the cutaway face, so a line goes
where the pointer shows it. Lines stay up while their chunks are unloaded. The **lines demo**
(`?level=lines`) is the debug level in a taller bedrock cavern, with pipes and wires at all sorts
of angles over it, joined at bends, tees and a four-way junction, out to two pumps.

**Pumps** (`0`, 4 plates; `PUMP` in `tech.ts`, `Game.updatePumps`) hang on the back wall, bolted to it by a plate, over
water, their intake pipe dropping straight down up to 1.5m into it. A pump joins the pipes and
wires through its cells (the 3×3 round it; its ports are in them). Wired to the base (a wire network
through the base's cells or its ports) it has power, drawing 10 kW at the boiler's share; on a pipe network that reaches the
base, with its intake in water, it pushes up to 1.5 full cells (190 litres) a second into the
boiler, through a fluid port at its intake, so what reaches the boiler is what left the pool. One
pump lifts water about 4m: water has to climb from the lowest intake to the pipe's highest point,
and every powered pump on the pipe adds its lift, so a long climb needs relay pumps along it. A
pipe carries at most 3 cells a second. The Info card says what a pump is doing, or why not
(unpowered, no pipe, not reaching the boiler, dry, too high, the boiler full); the boiler gauge's
tooltip shows what the pumps are pouring in. While placing one, its hologram drops its intake as
far as it would reach and turns green when that's into water (`Game.pumpPreview`).

**Buildings hang off the wall.** Like the main base, the furnace, the vehicle depot and outposts
are hung off the cavern's back wall rather than standing on the floor: a riveted plate bolted to
the rock carries the furnace's hearth deck on gussets (its chimney strapped back to the plate),
the depot's roof on tie rods, and an outpost's pad deck and the bracket shelf its tank stands on.
New building models use the same `WallMount` (`src/render/mount.tsx`). The depot's floor is a
deck 15cm up on the highest ground under it, carried on gussets from the wall like the other
buildings' decks, on iron legs down to the lowest ground where it drops away (it may vary by up to
75cm). Each end follows the ground outward, column by column, as long as
it stays within 1.5m up or down of the platform, and the ramp meets it at the nearest point that
needs no steeper slope than about 30° (at least 75cm out where there's room, at most 2.5m), never
cutting into rock or a building on the way; failing that, at the least steep point under 48°.
Where there's no such ground (a sheer drop or wall, no headroom), the end is fenced off. Ramps
and fences are real colliders, so vehicles drive up onto the platform and can't fall off it. It
needs a ramp on at least one end. Each ramp is a pair of flat ribbed tracks, one under each line
of wheels, carried on open trusses of even depth like a player's ramp (`DEPOT.rampDepth`), hinged at
the platform's edge and slanting to the ground, open beneath (their colliders are slabs to match);
they reach only as deep as the vehicles' lane, so one can run in front of a building.

**Lights and loading.** three.js writes each point light's code into every lit material's
shader, so the number of lights sets how big, and how slow to compile, every shader is, and
changing it recompiles them all. So nothing brings its own light: buildings, vehicles, drone head
lamps, strut lamps and the base's lamps all ask the shared `LightPool` (`src/render/lightPool.tsx`)
for one of 16 lights, which go (fading in and out) to the lit lamps nearest the middle of the view.
Families of materials share one shader each: every rusty thing (`rustMaterial`), every placement
hologram and every dig-range ring reads its colours and amounts off the material as uniforms
(`materialReference`) rather than baking them in, so a new variant compiles nothing.

Loading compiles in two steps (`Preload` in `Entities.tsx`, `src/render/renderGate.ts`). The
loading screen (a pressure gauge, cogs and a glass tube filling with copper) stays up while the
scene as it stands compiles with `compileAsync`, against the post-processing pass's own render
target, and nothing is drawn until that's done: a pipeline compiled on first draw is compiled
synchronously, which stalls Chrome's GPU process and with it every frame on the page. Then the
game starts while one of every model that only turns up later (each building, a vehicle, falling
rock, the holograms, the base's stockpiles, strut footings) compiles in the background, parked
far below the world with a camera of its own. Those models stay there, hidden: three.js releases
a pipeline once nothing uses it, and the next building of that kind would compile it all over
again.

**Draw calls.** The renderer spends about 13µs of CPU on each draw, whatever its size, so a model
built of many small meshes is slow to draw many times over: a vehicle was ~240 meshes, and the
showroom's 64 of them ran at 6 fps zoomed out. `src/render/batching.tsx` cuts that two ways.
`Baked` merges a model's still meshes into one per material (a vehicle's hull, whose shape depends
on its design, in about five draws). `Instance` marks where a part every copy shares goes (a
wheel, a mudguard, the boiler, the bit and its cones: `VEHICLE_KIT` in `Entities.tsx`), and
`InstanceBatches` draws each part once for all vehicles, a draw per material, from matrices it
gathers each frame; mirrored copies (a vehicle facing left) draw a mirrored copy of the geometry.
Moving pieces are marked `userData.live`: a baked model leaves them alone, and a part's template
draws them as batches of their own that follow its animation, so a quantum port's rings still
turn on every vehicle. Instanced meshes are another shader per material, compiled by `Preload`
(`InstanceBatches preview`); three.js sizes the instance array into the shader, so every batch is
128 copies. The showroom now draws in about 7ms either way.

**Dug cells are cleared out.** A cell ordered dug is set to empty once it gives way, rather than
left just under the solid threshold, where the surface drawn through it would sit almost half a
cell proud of the open air beside it. Level also sweeps out the loose skin of open cells above its
floor that still hold some rock (along the foot of a slope), so the floor it leaves is flat.

The slice is 2m deep (`DEPTH` in `src/config.ts`). Buildings and drones keep to a bay along the
back wall (`BAY`, 1.25m), modelled as if the slice were that deep and pushed back by `BAY_Z`, so
the front 0.75m is a lane where vehicles drive past in front of the base and other buildings. The
depot reaches forward over the lane, so a vehicle parks inside it: its platform, ramps and shed run
from just behind the cutaway back to just in front of the struts (which stand 1.44m back), hung
off the wall plate behind on tie rods. Struts can stand behind it in the same columns, and they
don't count when placing it or choosing its ramps. Its ramps are fitted again whenever the ground
or the girders change (`updateDepotSides`): dig the ground out from under one and it reaches down
to the new ground, or gives way to a fence; lay a girder through it (girders may cross a depot's
ramp) and it comes to meet that instead.

**Vehicles.** The **vehicle depot** (6 scrap + 4 plates, deployed from the base's right side; see
above) builds one Victorian electro-steam mining vehicle (hubless wheels, a boiler, a
studded drill bit turning at about 50 rpm on a boom, a circuit panel with a little radar dish
sweeping on top, and a deck stand over the boiler) at a time. Clicking the depot (or `V`) opens its
**design panel**: a blueprint of the vehicle on a drafting sheet, redrawn as you pick its parts
from the list beside it (hovering a part lights it up on the drawing), with its figures along the
bottom, a title block where you can name it, and the Build lever. The parts (`VEHICLE_PARTS` in
`src/game/tech.ts`). It offers only the parts researched so far (`PART_TECH`): to start with,
the short chassis, light frame, small bin, light drill (or none) and light engine; the rest are
hidden until their research is done.

| Slot | Choices |
| --- | --- |
| Chassis | Short (two axles, 3 plates, 2 deck slots, the bin hung off its back) or long (three axles, a double one at the rear with the bin riding on the frame over it, 5 plates, 3 deck slots; it pulls about 15% less up a climb). Both are the same from the drill back along the boiler: the boiler and stacks are set out from the front |
| Frame | Light duty (rated for 2 t of fittings, a welded copper truss) or heavy duty (+2 iron bars, rated for 3.5 t, solid with a riveted I-beam under it, on bigger rear tyres) |
| Cargo | Small bin (1 plate, 1 deck slot), large bin (3 plates, 2 deck slots, long chassis only, holds 75% more: a bigger tub built up into a hopper with copper side boards, a brass rail and hazard stripes), or water tank (2 plates, 1 deck slot, 3,000 litres, no drill) |
| Drill | None (a hauler), light (2 plates: a single studded cone, its bore just clearing the vehicle and a docked drone) or heavy (+3 iron bars: a tricone that cuts 75% faster, hardness slows it less, and its bore is tall enough for an outpost). A drill needs a bin for its spoil |
| Engine | Light (2 plates) or heavy (+2 iron bars: 2.2 times the torque, a fatter, longer boiler with twin stacks and a flywheel) |
| Drone bay | None, or a landing ring and charging contacts on the deck stand for one drone (3 plates, 1 deck slot) |

The default (short, light duty, small bin, light drill and engine, no bay) is the standard
vehicle for 8 plates. Building takes the depot 5s (drawing 20 kW from the boiler; slower when
power is short), shown as a hologram of the vehicle built up from the ground on its deck: a
bright line rises through it as the job goes, solid below, a faint outline above. The hologram is
the real model's shape (`VehicleShape`, every part at rest, merged into one mesh per design,
`mergeShape` in `batching.tsx`); the vehicle then phases in out of it. With its vehicle parked on its deck, the depot's panel refits it instead:
change its parts, paying for what's added and getting back what comes off (4s, the same name).

**Parking brake.** Letting off the throttle eases the brake on rather than stopping dead: over
about 1.5s with someone at the wheel (the player or a program), so the vehicle rolls to a stop,
and in about a third of a second once you've got out. Fully on, it holds a vehicle still even on a
steep ramp.

**Stuck, winch and recovery.** Being stuck never disables a vehicle. When the one being driven
is completely under water, or the throttle has been held for more than 4s of any 5s while it
moved less than half a metre, K.O.I. offers help once ("Uh oh, looks like you're stuck!");
taking it up walks through the two ways out. Every vehicle carries a **winch**: `H` readies it,
a click fires its cable toward the mouse in any direction, and it hooks onto the first rock,
strut or girder within about 6m; `W`/`S` then wind it in and out (instead of aiming the drill),
and `H` or a right-click lets go. It pulls harder than the engine, but an anchor in soft dirt or
rubble pulled hard tears out, and winching up to a girder from underneath hops the vehicle up onto
it. Failing that, the depot's panel offers **Recover**: free, but it plays out over a few seconds:
the camera goes to the vehicle, which fades into its hologram and dumps whatever it carries where
it stands (a bin's load spills, a tank's water pours out), then comes back to the depot, where
the vehicle phases in again.

**Vehicle programs.** Once Circuit programming is researched, a depot's vehicle can run a
program by itself (`src/game/program.ts`; the program is kept by the depot, so it outlasts
refits and recoveries). **Beacons** (`N`, 1 plate) are numbered marker posts standing on the floor
where they're clicked, the places programs drive to. The **breadboard** (Program, on the driving
panel or the depot's design panel; `src/ui/Breadboard.tsx`) lays a program out as chips plugged
into a breadboard, drawn as DIP ICs straddling its hole rows, their input and signals on legs along
the bottom edge (drag a part from the tray onto a socket, or click it for the first free one; the
Vcc and GND rails over each row, and each chip's jumpers to them, are only for show):
each chip is a state that does one thing (*Drive to* a beacon or home onto
its depot, *Dig ahead* left or right, level or on a gentle slope, *Unload* on the depot, *Fill tank*, *Wait*,
*Halt*, *Resume*) and raises signals on its pins (Arrived, Full, Empty, Dry, Time up). Drag from a pin
onto a chip to run a jumper wire to what comes next (each end in a hole of its own in the rows
under the leg, bent round at square corners along the hole rows, and laid by a router that avoids
crossings first and bends second, `src/ui/breadboardRoute.ts`). The interrupt rail along the top
(each signal's label, then the hole its wire plugs into) has Start, whose wire marks the chip the
program starts on (`Program.start`), and Stuck and Full, raised whatever chip is running: wired
to a handler, it jumps there (a Resume chip goes back to the chip it broke off); Full with nothing wired is
ignored, Stuck halts. A pin that fires with nothing wired to it halts too, and K.O.I. says why.
The autopilot (`Game.autoInput`) works the same controls a driver does, so physics, the drill,
stuck detection and the winch all behave the same. Taking the wheel pauses the program; getting
out lets it carry on. A mining loop: Drive to a beacon by a rock face → Dig ahead until Full → Drive
to home → Unload → back to the start.

**Passing.** Vehicles don't collide with each other, but when two meet head on along a tunnel
(`Game.updateTraffic`), one gives way: it pulls over toward the back wall, waits until the other
is past, and pulls back out (`Vehicle.lane`, drawn by `Game.laneZ`). Only a vehicle running a
program gives way: the one the player drives never does, and of two running programs, the shorter
chassis yields, or with the same chassis, the lighter. Where a building takes the back of the
lane (a depot's deck, the base, the furnace), it first backs away from the other to a clear
stretch (8m at most) before pulling over.

**Water tank.** Fitted with the tank (and no drill), a vehicle hauls water. `Space` lowers its
hose from the reel at the back of the tank: it pays out straight down until it meets the ground
or its 1.5m reach, and its nozzle draws water out of the fluid simulation (a fluid port; see
Architecture) until the tank's 3,000 litres are full, or there's nothing left within reach, when
it reels itself in. Parked on the main base's depot, the tank empties into the boiler. A sight
window in the tank's side shows the water aboard, sloshing as it drives: the surface leans against
the vehicle's acceleration, swings back past level and settles, with waves, foam and bubbles as it's
stirred up (`sloshing` in `sightGlass.tsx`; the water shader, `sightWaterMaterial`, keeps it level
in the world however the vehicle tilts). Water weighs on it like rock in a bin. A scrapped tank pours its water back out where it stands. A design whose fittings outweigh its frame's rating, whose bin and bay
need more deck than its chassis has, with a large bin on the short chassis, or with a drill and
no bin, can't be built: the design panel stamps the sheet *Won't build* with what's wrong, marks
the parts at fault in red on the drawing and in the list (`VehicleStats.faults`), and greys out the
Build lever with the reason under it (as it does for a busy depot, a vehicle out, a refit that
changes nothing, or too few materials).
The heavy-duty frame's bigger rear tyres swap ends as it turns round (`wheelRadii` in `tech.ts`),
each axle set so every tyre stands on the same line; a bigger wheel turns slower and its motor
gets more torque, so it keeps pace and pushes as hard at the ground. Torque is real: the engine caps the wheel
motors' force (the brakes aren't capped), and mass counts, the design's and the rock in its bin,
so a big bin on a light engine can stall on the ramps it cuts once it's full. The panel shows the
steepest climb empty and full against the 26° a fully raised drill cuts, and says when it falls
short. (The mass is shared between hull and wheels in fixed proportions: on wheels too light for
the hull rapier's joints go soft and it stalls whatever the engine. The axles are locked, so the
torque goes to the wheels held back by the load, not one spinning free on a bump; a free wheel
keeps a twentieth of it, out of the same total.) The long chassis has a front axle under the drill
and a double axle at the rear: its middle axle sits just ahead of the rear one, and when it turns
around the middle axle slides across with it (its wheel rolling along), so the pair is always at
the back. All three axles ride on short-travel springs (`VEHICLE.suspension`, `updateSuspension`:
each axle on a carrier sliding on the hull): on a rigid frame of three axles, where a ramp meets
the flat the hull could end up balanced on its middle wheel, the other two spinning nearly free,
and crawl. Each spring's stiffness follows the weight on its axle (the hull's weight shared so
the axles hold it level about its centre of mass, following the middle axle across in a turn),
and its sag is preloaded out, so the hull rides at the same height full or empty. A drone that
calls a vehicle's bay home charges on it, rides along, and drops what it mines into the bin (ore
as ore, scrap as junk), which unloads at the depot like the rest; it doesn't fetch pickups. While
driving, `G` calls the nearest drone to the bay, or sends the one aboard home to a free pad at a
base. A bay counts as a landing pad, so a new drone may be built straight onto it; if the
vehicle is scrapped its drone flies home, or with no pad free is packed away for 3 plates. You drive it
yourself: click it with the Select cursor, then `A`/`D` drive, `W`/`S` aim the drill (up to
about 26° above or below level), `C` swings it back to exactly level (aimed by eye it's always a
little off, and a long tunnel's floor climbs or sinks), `Space` switches the drill on or off (a full bucket switches it off), `E` tips the bin out behind it once the Tipping bin is researched (until then it empties only at the depot), `P` calls drones
to fetch the bucket, and right-click gets out (a left-click on nothing in particular doesn't;
on another vehicle it switches to that one); the camera follows it. Driving the other way
reverses; `Q` turns it around (`F` too): the short light-duty vehicle hops, turning in the air, and
anything heavier is lifted on a jack under its middle and spun round (a drone on its bay rides
up with it). The physics holds the hull and wheels still meanwhile. The drill cuts
a bore into any rock except bedrock (slowly for the hard stuff), into a 40-cell bucket (more with
research): about 1.1m tall with the light drill, just clearing the vehicle, and 1.45m with the heavy
one, enough headroom for an outpost; aimed fully up it is 0.65m taller, and it
always clears the bit itself so the drill never sits in rock. The driving panel lists what's in
the bucket and what it will unload as, and the bucket itself is drawn with its near side cut away
so you can watch it fill. The bore's floor follows the aim along a line laid down when drilling starts (from the
rock face, if the vehicle has stopped just short of one), and its surface is shaved smooth, so
aiming up cuts a steady ramp the wheels can climb (and aiming down a steady decline), however
slowly you creep forward. Re-aimed, the new line carries on from the floor already cut, so
levelling off leaves no ledge. While the drill is cutting rock the vehicle crawls no faster than it
can cut, slower through hard rock, so it can't run up a half-cut face. The arm holds its aim relative to level ground
as the hull tilts, so the slope doesn't steepen as the vehicle climbs. Parking at its depot empties the
bucket into the stockpiles (ore as ore, spoil as a little scrap). Within a base's range, `P`
requests a pickup instead: idle drones fly to the vehicle, take up to 8 cells each and carry them
home until the bucket is empty (`P` again calls it off). A gyro keeps it from rearing over (and its wheels let go if it's pitched up a face it isn't cutting, so it can't climb walls), and if
it does end up on its back it hops upright again. Scrapping a vehicle refunds its full cost and spills its
bucket onto the ground: ore lands as ore, other rock as rubble. Each drone has a battery gauge on its flanks: green, then yellow, then blinking
red. Flying drains it, and the mining laser drains it faster. Below 25% a drone drops its job
and flies home to recharge on its pad, and it won't launch again until it's back above 70%. A
drone that runs flat limps home slowly. When you designate rock, they launch, cut it with their lasers, and fly home to
unload and dock. Dig orders only work inside the dashed ring 11m around the base. Orders show
as fine hatching. Amber means the drones can reach it: it borders space they can fly to from
the base, or it joins such rock through other orders, so they will tunnel in. Red means nothing
can get at it yet, such as a pocket sealed in solid rock. Dirt digs quickly; granite and copper ore take about twice as long as they used to. Scrap (junk) lies in specks a
cell or two across, clustered into old dumping grounds: small gears, spanners and nuts in grey,
rust-splotched fill. The furnace
turns ore into plates. New drones cost 3 plates. The pallets on the stockpile racks fill with ore,
scrap, plates and bars to match the stockpile. The
quarterly quota is 30 plates.

Structural warnings come in two stages:
- **Near collapse:** a ceiling in the drones' working area that reaches 80% of its safe span
  gets a log warning and an "⚠ Unstable" tag, while there is still time to add a strut.
- **Collapsing:** rock that loses support pales with dust, cracks along glowing fractures,
  trembles and creaks, an alarm sounds, and a countdown tag appears over it (pinned to the screen
  edge with an arrow if it is off-screen) along with an alert under the top bar. Click either to
  jump there. You get 15 seconds to brace it with a strut. If the rock is still unsupported when
  the countdown ends, it collapses.

Struts stand on poured grout bases, like steel columns: a tapered concrete plinth fills any gap
between each plate and the floor or ceiling, so plates never hang in the air over uneven or
partly dug rock. Struts
follow the rock. Dig out the floor under a strut's bottom plate (or the rock above its
top plate) and it stretches to the new floor or ceiling, up to its 4m limit. Ordering a dig
that would take it past that warns you first, and the strut gets an "⚠ Dig will undermine
strut" tag. The drones hold off on the orders around that strut, and a card pinned beside those
orders asks whether to dig anyway or cancel them. If the dig goes ahead anyway, the strut stops supporting the ceiling, goes dark
and rusty, loses its grout bases, and shows "⚠ Strut not supporting" until the gap is short
enough to brace again.

The integrity layer shows the stress map: green rock is sound, and ceilings turn yellow,
then red, as they approach their limit. Cracking rock flashes.

**Debug level.** The main menu's *Load debug level* (or `?level=debug`) starts with the base
already deployed and the tutorial skipped, 100 of every resource, and a 17m-wide start cavern,
3m tall with its ends rounding over into the roof, braced by six struts, with the furnace and vehicle depot already deployed and every vehicle part unlocked. *Restart shift* goes
back to the normal game.

**Vehicle showroom.** *Load vehicle showroom* (or `?level=vehicles`) opens on a gallery cut in
bedrock right of the base, with one vehicle of each of the 82 designs the design panel would build parked in it for
comparing. Each chassis (short light, short heavy, long light, long heavy duty, from the bottom)
takes as many tiers of 16 bays as it needs (15, 16, 23 and 28 designs: six tiers); along them the
cargo, drill, engine and bay vary, the bay fastest. Every part is unlocked here. A tag over each gives its number and build, and their lamps are lit. They can be driven like any other. A depot stands at the gallery's left end,
on the lowest tier, so new designs can be built and driven out among them.

**Turn demo.** *Load turn demo* (or `?level=turns`) tries out ways for a vehicle to turn round,
side by side: each of seven vehicles drives back and forth along its bay and turns its own way
at each end, a short wheelbase on the lower tier and a long one above (`TURN_STYLES` in
`tech.ts`, drawn by `turnPoses` in `Entities.tsx`). Four move the ends across a hull that stays
put (its fittings swap ends halfway, so the boiler stays at the front): *swing* (drill and bin tuck in and swing past each other), *over the top*
(the drill arcs over the roof, the bin over behind it), *turret* (both turn round together on a
turntable) and *retract* (both draw into the hull and push out of the other end). Three turn
the whole vehicle about, so the hull's fittings end up mirrored too: *jack and spin* (a jack
lifts it and it spins round: the game's own for all but the short light-duty vehicle), *hop* (it
crouches, jumps and turns in the air: the short light-duty one's) and *lane U-turn* (it swings
out into the lane and back). Whatever the style, the physics is the same: the hull
holds still while the long chassis's middle axle crosses under it. Nothing ever shows its far
side: a part turning edge-on swaps mirror there, and one turning right round is drawn mirrored
front to back for the second half, so it ends up exactly as drawn for the other way.

Settings (from the main menu) has a master volume slider and switches for each kind of alert:
cave-ins, near-collapse warnings, strut warnings, drone status, crew chatter, and invalid
actions or hints. They are saved in the browser.

Debug tools (from the main menu): *Give resources* adds 1000 of every resource, *Unlock the whole tech
tree* researches every project at once (`Game.unlockAllTech`, thresholds and all), *Fill the boiler*
(a toggle) keeps the boiler's water topped up, *Dig straight to
the stockpiles* (a toggle) puts everything drones and vehicles dig into the base's stock as it's
cut (their cargo and bins stay empty, so they never fill up), and *Drill
hitboxes* draws what each vehicle's drill cuts over the rock (`Game.boreShape`): the circles
stacked over the bore's floor line in amber, the bit's clearance in red, the floor line in cyan,
with a key to the colours at the top left.

Every tool, layer and resource has an icon, and the canvas cursor changes to match the active
tool. Hovering a building or a priced order shows a card that leads with its cost (red if you
can't afford it).

Drone lasers only cut rock that is ordered dug, and only with a clear line of sight to it, so
they never cut through unordered rock. Drones route around buildings; if there is no way
around, they fly past in front of them.
The toolbar has three sections:

| Section | Input | Action |
| --- | --- | --- |
| Orders | Right-click Select | The default plain cursor: a right-click (without dragging) returns to it from any tool, and gets out of a vehicle |
| Menu | `Esc` | Opens the main menu (Resume, Settings, Debug tools, Restart shift, Load debug level, Load vehicle showroom, Load turn demo) from anywhere and pauses the game; `Esc` again backs out |
| Orders | `I` Info | Hover anything (a drone, strut, the base, rock or open cave) for a card of basic facts about it |
| Orders | `1` Dig / `2` Cancel | Paint or erase dig designations (left-drag). Dig orders go through the whole depth, so the brush shows as a cylinder through the cave, and the rock it would dig (or the orders it would erase) is hatched where it is, on the cutaway and the cave walls: amber to dig, red to erase or when out of range |
| Orders | `L` Level | Dig down to the lowest ground in the brush where you first click, and no lower: drag to carve a level floor at that height. The cylinder is cut off at that floor |
| Orders | `X` Scrap | Take down what the crosshair points at, picked by the pointer's ray against the models themselves (`src/render/pick.ts`) and highlighted red, for everything it cost back (whatever it was built of): a strut (whatever it held up is re-checked), a girder, ramp, pump, beacon, span of pipe or wire, or a vehicle, spilling its bucket. The plain cursor picks vehicles, ramps and depots the same way |
| Buildings | `3` Strut | Floor-to-ceiling steel support, up to 4m, hung with small lamps (2 scrap). A hologram previews the span. Wide ceilings collapse without them; one placed under cracking rock saves it |
| Buildings | `4` Furnace | Unfold the furnace left of the stockpile racks (8 scrap): ore → plates or bars, one ore per batch, picking whichever ore you have most of. The Info tool shows the batch's progress and the recipe |
| Buildings | `8` Pipe / `9` Wire | Click and drag: a straight span on the back wall through open cave, 1 plate a metre (wire half that). Ends snap to the base's and pumps' ports (glowing while the tool's out), to line ends (a bend) and onto lines (a branch). A hologram and a label show its length, price and what it connects to |
| Buildings | `0` Pump | Hang a pump on the wall over water (4 plates); pipe it and wire it to the base and it fills the boiler. A hologram shows it with its intake dropped as far as it would reach: green into water, cyan dry, red where it can't hang |
| Buildings | `6` Girder | Click and drag sideways: a flat steel floor up to 4m long (more with research), 1 plate a metre, crossing struts. A hologram and a label show its length and price |
| Buildings | `K` Ramp | Press on the floor and drag sideways: a hinged girder that swings down or up until it meets rock; click it to raise or lower it. 1 plate a metre + 2 |
| Buildings | `7` Depot | Unfold the vehicle depot from the base's right side (6 scrap + 4 plates) |
| Buildings | `N` Beacon | A numbered marker post on the floor (1 plate), for vehicle programs to drive to. Shown once Circuit programming is researched |
| Buildings | `5` Outpost | A satellite base (10 plates + 8 iron bars) with two pads and its own dig range, 20m or more from other bases |
| Buildings | `R` Research | Open the tech tree |
| Buildings | `B` Drone | Build a drone (3 plates), one per landing pad: the base's one, an outpost's two, a vehicle's drone bay |
| Buildings | `V` Vehicle | Open the design panel at a depot without its vehicle out (clicking a depot does too; `Esc` closes it); Build makes the vehicle (from 8 plates) and takes the wheel. If every depot's vehicle is out, take the wheel of one |
| Driving | `A`/`D`, `W`/`S`, `C`, `Space`, `E`, `P`, `G`, `H`, `Q`, right-click | Drive (forward or in reverse), aim the drill (or wind the winch), level the drill, toggle the drill (or a tank's hose), ready or release the winch (`H`; a click fires it), tip out the bin (Tipping bin research), request (or call off) a drone pickup, call a drone to (or send it home from) the drone bay, turn around (`F` too), get out |
| Layers (top right) | `T` cycles, or click | Normal, heat, oxygen, structural integrity and material views. The material view shows each material in a high-contrast pastel, with a key you can click to hide or show each one |
| | Right-drag / WASD, wheel | Pan, zoom |

Drones shout the emotes from the design doc when their triggers fire (cave-in
survivors, passing Carl at the cavern's left end, losses that still increased ore output, and so on). A drone stuck on its
way for a while quietly gives up on that job for 20s and looks for another.

## Architecture

**Threads (`src/worker`, `src/ui/sim.ts`).** The game runs in a web worker: the simulation, the
GPU kernels and the renderer, which draws on the page's canvas handed over as an OffscreenCanvas
(R3F's `createRoot` on it, in `src/worker/run.tsx`). Building shaders, meshing terrain and
stepping physics therefore never hold up the page. The page's main thread only has the HUD, the
loading screen, input and sound (`src/App.tsx`, `src/ui`). They talk in messages
(`src/worker/protocol.ts`):
- the page forwards pointer, wheel and key events (`src/render/input.ts` replays them for the
  camera rig and tools), HUD actions as whitelisted game calls or settings patches, and resizes;
- the worker sends loading progress, every frame a `HudState` snapshot of everything the HUD
  shows (with world positions it pins things to already projected to the screen, and the Info
  tool's card), and the sounds the game plays, which the page synthesises (the worker has no
  AudioContext).
What the HUD shares with the game (tools, costs, alerts, the tutorial, the material key) lives in
`src/game/defs.ts`, so the page never loads the simulation's code. URL flags reach the worker
through `src/params.ts`.

The simulation is split between a CPU-authoritative 2D voxel grid and GPU-resident fields.

**Scale (`src/config.ts`).** A cell is a quarter metre of terrain as drawn, and the models (the
base, buildings, drones, struts and vehicles) are `MODEL_SCALE` (1.2) times the size they were
first built against it. World units are the models' units, so `CELL` is 0.25 / 1.2 world units:
the models, their physics and everything tuned to them keep their numbers, and stand 1.2 times
as tall against the rock. The camera sits that much closer and the terrain's shaders read its
position scaled back up (`TERRAIN_UV`), so the rock looks as it did. What's sized to the models
but counted in cells is scaled with `modelCells`: the layout round the base and the showroom's
bays, and the rock's spans (`maxSpan`), which the struts and the base's cavern were laid out
against. Readouts in metres measure the terrain (`metres`: a cell is 0.25m), as do the dig brush
and a base's dig range.

**Chunks (`src/game/chunks.ts`, `src/sim/worldgen.ts`).** The 512×768-cell world is split into
32×32-cell chunks (8m of terrain square). `WorldGen` plans every cave, vein, aquifer, gas pocket and magma
chamber from the seed up front, then generates any chunk on demand by applying the features that
overlap it, so chunks come out identical whatever order they are built in. `ChunkStreamer` keeps
resident the chunks the game needs: everything within dig range of the base, around each drone
and its target, falling debris, cracking rock, and what the camera sees plus a margin, up to 128.
Chunks that haven't been needed for 3 seconds are saved and unloaded. The save holds density,
material, struts, flags, and the fluid and temperature read back from the GPU. Saves go to an
in-memory cache backed by IndexedDB. An unloaded chunk's cells become inert bedrock, so physics,
pathfinding and the GPU treat it as solid. Revisiting the chunk restores it from the save. Each
page load starts a new world and clears the old saves; entities and resources are not saved.

**CPU (`src/sim`, `src/game`).** These parts need synchronous answers for physics and AI:
- `terrain.ts`: world-sized arrays of density, material, struts and per-cell flags (dig orders,
  reachability, fog of war, stress, cracking). Changes are queued as rectangles, so only the
  rows that changed are uploaded to the GPU. Carving subtracts a smoothstep radial brush, so
  tunnels are organic rather than square.
- `contours.ts`: per-chunk marching squares, then Ramer-Douglas-Peucker simplification, then
  Rapier polyline colliders for resident chunks. Only dirty chunks are rebuilt.
- `integrity.ts`: a flood from bedrock and from rock at the edge of a window around the change
  finds islands that are no longer anchored. Keeping the window local keeps the check cheap in
  a big world. "Ceiling components" measure unsupported spans against each material's limit
  (dirt 9 cells, granite 26). The span is measured across, not along the slope, and a ceiling
  that arches (rises to one crown from both ends, both ends bearing on rock or a strut for a few
  rows down) counts as less than its width, down to about a third of it once it rises a sixth of
  its width (`archSpan`). A roof that only slopes one way, two domes side by side, or an arch with
  an end dug out from under it counts its whole width. A ceiling running into a chunk not yet
  streamed in isn't judged until it's all there (`Ceiling.whole`). The same ceilings feed the stress map behind the integrity
  overlay and the near-collapse warnings. `Game.queueCollapses` turns new failures into pending collapses. Their crack start time
  goes into spare bits of the per-cell `digMark` buffer, so the terrain shader animates the
  cracks and tremble from a game-time uniform with no per-frame uploads. A recheck every 0.4s
  drops cells that are supported again. At the deadline, whatever is still unsupported detaches
  into Rapier rigidbodies that tumble, crush things, shatter on impact, and then settle back into
  the grid as rubble. Settling can trigger further collapses (the domino effect).
- `pathfind.ts`: A* for the hovering drones. Nodes are 2×2-cell blocks on a 1-cell stride, so
  any tunnel two cells wide is navigable wherever it runs.
- `game/base.ts`: dig range and landing-pad layout, shared by the drone AI and the base model
  (`render/Base.tsx`).

**GPU (`src/gpu/kernels.ts`, all `wgslFn` compute kernels).**
- Every kernel is dispatched over lists of chunks: fluids and heat are only stepped in resident
  chunks, and unloaded neighbours read as solid rock.
- `fluidStep`: a cellular automaton for water, magma, oxygen and toxic gas. It is written as a
  *gather* (every cell recomputes its pairwise transfers from the source buffer), so mass is
  conserved with no atomics or races. Liquids level out sideways only with what a cell holds
  over a thin film (surface tension: 0.04 of a cell of water, 0.1 of magma), so a spill stops as
  a shallow puddle rather than thinning out over every floor. The film holds only between two
  cells whose floors are level (the rock surface, where the density crosses 0.5, at the same
  height under both, or liquid filling the cells below): over a drop or down a slope it runs on,
  so water doesn't sit on each step of a slope. It includes boiling and quenching. World generation fills
  its pockets (aquifers, gas pockets, magma chambers) once, with fixed amounts; nothing in the
  world tops them up (the world emitter list is kept for later, but empty).
- Fluid ports (`src/game/ports.ts`): what the player builds that adds or drains fluid (pump
  intakes, vehicle hoses) writes a rate, channel and port slot into a per-cell source buffer that
  `fluidStep` reads, so their number costs nothing per cell. A sink never takes a cell below
  empty, and the step counts what each port actually moved on its slot (fixed-point atomics), so
  the game credits it exactly once the counters are read back.
- `thermalStep`: heat conduction with per-material conductivity, magma as a heat source, and a
  geothermal baseline.
- `meshCell`: the 2.5D terrain mesher. Each cell runs marching squares and emits a fan-triangulated
  front cutaway cap plus contour walls extruded along −Z in three noise-displaced bands. Each
  resident chunk owns a slot in the vertex buffer and its own indirect draw args, and only
  changed chunks are rebuilt. Cells reserve space in their slot with `atomicAdd` (stream
  compaction). That counter is also the slot's `drawIndirect` vertex count, so the CPU never
  touches the mesh. All slots draw from one geometry, one indirect draw each.
- `particleSpawn` / `particleStep`: ring-buffer debris, spark and steam particles that bounce
  off the density field.
- Fluids, temperature glow, dig marks, fog of war and the overlays are drawn by reading the
  same storage buffers in TSL fragment shaders. Standing liquid is drawn as a level, not a haze:
  each cell fills by its share of the cell (`liquidCell`) from its bottom, or from the floor the
  terrain mesh draws where that's lower, so on a slope it lines up with the next column's level;
  a cell full up to a rock ceiling counts as covered (no surface line under an overhang),
  smoothed between columns (`liquidAt`; a column in the rock takes its neighbour's level and
  flags), with thin films kept at least a pixel and a half thick and a bright surface line. It's
  drawn on one slice just behind the cutaway face, which steps each view ray back to the depth
  buffer's opaque surface or the back wall and adds up the stretch under water: water is a dim
  teal filter whose opacity follows that length and whose colour darkens with depth below the
  surface (`liquidDepth`, continuous and held at four cells; rock overhead counts as depth), so it thins smoothly against rock
  and submerged machines and has no layers to part in perspective. The low tier draws the slice
  alone. Falling liquid stays a soft haze. A lid (`waterLidMaterial`, an instanced quad per column
  boundary round the camera) draws the open surface from the slice back to the wall, as seen from
  a little above: nearly clear looked down into, more reflective at a glancing angle (Fresnel), so
  a film reads as wet, glossy rock. Rock and the back wall under water show drifting caustics
  (`caustics`, scaling their albedo, so only where lit), cut off at the level the water is drawn
  at, and laid on along sideways-facing walls rather than across them; the cutaway face takes none. The slice and the
  lid look up the fog where the view ray crosses the cutaway face (`onFace`). Fog edges blend the explored flags between cells
  and drift with noise, so they look like haze rather than squares. Gameplay reads a snapshot of
  the fluid and temperature fields asynchronously twice a second.

**Render (`src/render`).** Procedural rock evaluated in world-space 3D (`rock.ts`): gradient-noise
fBm plus Worley cells give each material its own grain (granite crystals, copper flecks and
malachite veins, soil pebbles, ice cracks, rubble chunks), with a matching height field for
derivative bump mapping. It needs no UVs and has no triplanar seams. Material boundaries are
looked up through a noise warp so they meander instead of following the cell grid. The low tier
swaps all this for two octaves of 2D noise. Also: ray-measured fluid in the diorama cavity, parallax foreground silhouettes, GTAO ambient occlusion with bloom, and
a velocity-driven fake Z tilt on the 2D bodies.

`GpuSim.Buf` exists because TSL's `storage(...).toReadOnly()` mutates the node it is called on.
Each kernel gets its own storage node over the shared attribute.

## Testing

- `npm run smoke` boots the game in Chromium, watches the base drill down and deploy, checks the
  toolbar sections, and fast-forwards the simulation through drone
  mining, the dig range limit, a cave-in warning and collapse chain, a strut saving a
  cracking ceiling, a strut stretching, warning about and then losing its footing, a
  near-collapse warning, fog of war, streaming a far chunk out and back in
  with its changes intact, a magma chamber heating rock, and real toolbar, canvas and hotkey
  input. It checks that the GPU
  kernels changed the state (no NaNs, heat spreading into rock, compacted mesh size) and saves
  `smoke-*.png` screenshots.
- `tests/gpu.html` (served by `npm run dev`) builds the starting world and dispatches the
  kernels in stages. `?only=spawn` runs one stage; `?loop=readback` stress-tests the full update.
- The game lives in a worker, so test scripts reach it through `inSim(page, fn, arg)` (and
  `waitForSim`) from `scripts/browser.mjs`: it sends `fn`'s source to the worker, where `window`
  stands for the worker's globals (`window.__game`, `window.__view`), and returns the result.
  Checks on the HUD itself stay in `page.evaluate`.
- Debug flags: `?no=post,mesh,fluid,particles,entities,sim,readback,meshfx,lamps,laser` disables
  subsystems.
  `?quality=low|high` overrides the automatic quality tier. Software adapters such as
  SwiftShader get the low tier: cheaper shading, a plain fluid slice, no post-processing.

**WSL:** Linux Chromium under WSL only gets the SwiftShader (CPU) WebGPU adapter, and headless
it cannot present WebGPU canvases at all. Run browser scripts through `scripts/win.mjs` instead:

```sh
npm run smoke:win
node scripts/win.mjs scripts/inspect.mjs "?quality=low" 10
node scripts/win.mjs scripts/run-page.mjs "tests/gpu.html?only=mesh"
```

`win.mjs` serves the app from WSL on `127.0.0.1:5288`, which Windows reaches through WSL
localhost forwarding. It then runs the script with Windows Node (`node.exe`), so Playwright
drives the Windows install of Chrome (`channel: 'chrome'`) on the real GPU, headless by default.
`HEADLESS`, `VIEWPORT` and `CHROME_ARGS` pass through. Run directly in WSL (`npm run smoke`),
the scripts launch a headed Chromium through WSLg instead.

## Not yet built (relative to the design doc)

- Only the world streams: drones, buildings, resources and the log are not saved, so reloading
  the page starts a new game.
- Logistics are one global stockpile: per-base stockpiles and hauling between them (design.md
  §3.5) are next, with the outpost details. Vehicle programs have no route-finding: *Drive to*
  follows the floor straight toward its beacon, so a route has to be one continuous floor. No pneumatic chutes or multi-stage chemistry yet.
- Power reaches only pumps by wire; the base's own machines are wired to it by default.
- Environment control (design.md §3.7), fissures, critters, explosions and the boiler's later
  power upgrades are still to come.
- The terrain uses extruded marching squares with Z noise, not true 3D marching cubes or surface
  nets.
- Fluids render as one translucent slice that measures the water behind it, with a lid over standing liquid, rather than true surface meshes.
- Insulation, ice melting, and magma solidifying into rock are not simulated.
- Carving and structural checks run on the CPU because Rapier needs their results in the same
  frame.
