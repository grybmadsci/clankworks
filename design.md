# Game Design Document: Clankworks: Rustbucket Logistics

## 1. High-Level Concept
* **Title:** Clankworks: Rustbucket Logistics
* **Genre:** Vertical Underground Base-Building & Engineering Sim
* **Premise:** The player is a sentient AI whose mind is somehow bound to the quantum core at the heart of a battered steam-age mining base. Guided by K.O.I., the base's chatty but non-sentient helper AI, they dig, design vehicles, and build out the base's water, power and processing systems, doing each job by hand before engineering a way to automate it. Underneath it all runs the question of how their mind came to be bound to the core, and to what end.
* **Visual Style:** 2.5D Cabinet-Style Diorama of goofy, tactile, over-engineered machinery: a steam boiler powered by quantum energy, a bit worse for wear, in matte brass, weathered copper and riveted iron, with violet quantum glow, nixie tubes and gauges, and K.O.I.'s kaomoji face on a green phosphor scope.
* **Core Inspirations:** *Hammerting* (vertical cross-section perspective), *Factorio* (process logistics and automation), *Oxygen Not Included* (environmental hazards, fluids/gases, and keeping a base's environment in check), *Dwarf Fortress* (catastrophic chain reactions), and *Deep Rock Galactic* (subterranean workplace camaraderie).

### Steam Store Short Description
> You are a mind bound to a quantum core at the bottom of a freshly drilled mine shaft, with a chatty helper AI on a phosphor screen and a quarterly quota to meet. Design and drive clanking mining vehicles, haul water to keep the boiler alive, then pipe, wire and automate your way deeper, bracing every cavern against catastrophic cave-ins. Nothing runs smoothly, everything is over-engineered, and Management believes in you, statistically.

---

## 2. Core Gameplay Pillars

### A. Engineering the Base
* **Systems, Not Belts:** Rather than endless belt buses, the base runs on a few interlocking systems the player lays out by hand: water piped from reservoirs to the boiler, power wired from the boiler to the machines, and materials carried between each base's own stockpile by vehicles and, later, fixed transport.
* **Limited Power:** The main boiler's output is capped, and every machine draws on it. Growing the base means engineering more power, not just building more.
* **Escalating Complexity:** Simple ore extraction branches into multi-step processing, water supply, power routing and environmental control, where a single bottleneck (a dry reservoir, a cut pipe, an overloaded boiler) cascades across the base.
* **Recurring Attention:** Working systems don't stay solved: reservoirs run down, demand grows, and expansion disturbs what was stable, so moving materials and keeping each base's temperature and air in check keep coming back as problems.

### B. Hands On, Then Hands Off
* **Manual First:** Every new task starts as something the player does by hand: driving a vehicle to cut a tunnel, hauling a tank of water back to the boiler, placing struts.
* **Automation as Progress:** Tech progress and resource thresholds unlock ways to automate each task (pumps and pipes, the strut-laying arm), freeing the player's attention for the next manual task further out. Supplying the boiler with water is the first.

### C. Modular Vehicles
* **The Player's Hands:** Vehicles, built and refitted at the depot from modular parts, are the main way the player digs, hauls and explores. Drones are an auxiliary tool for awkward spots around a base, not a primary mechanism.
* **Learn a Part at a Time:** Designs start very simple, and the tech tree unlocks parts one by one, so the modular system is learned gradually. Real physics (torque, mass, climb) makes each design a small engineering trade-off.

### D. Environmental Chaos & Structural Integrity
* **Hidden Hazards:** Fixed pockets of magma, toxic gas and water lie in the rock, and digging into them is how they get loose: a breached reservoir can swamp a vehicle, and deeper rock runs hotter.
* **Domino Mishaps:** Poorly supported excavations crack, count down and collapse, crushing machinery, cutting supply lines and setting off further collapses, forcing frantic bracing and emergency rerouting.

*Deferred: biological critters in climate-controlled habitats, as a delicate charge for the base's environment systems, are out of scope for now.*

---

## 3. Core Loop & Engineering Systems

### 3.1 The Tick-Tock
Play alternates between two modes, each creating the need for the other:
* **Tock: Build.** Lay out and extend the base's systems: material processing, water and steam lines, power, and the base's environment.
* **Tick: Expand.** Push drones and vehicles out to find the next resource the base needs, and establish outposts to work it. Going further and deeper turns up new hazards (heat, gas, flooding) that the base must be built up to handle before the next push.

Systems that are working still need attention from time to time: demand grows with the base, reserves run down, and expansion disturbs what was stable. Moving materials around, and keeping each base's temperature and air composition in check, are the two problems that keep coming back.

**Manual First, Then Automated.** A new task is first done by hand: the player drives, carries and places things themselves. Tech progress, or reaching a resource threshold, then unlocks a way to automate it, which frees the player's attention for the next manual task further out. Supplying the boiler with water is the first example: hauled by vehicle at first, then pumped and piped. (The strut-laying arm, which braces ceilings as a vehicle drills, is another.)

### 3.2 Power: The Quantum Core and the Main Boiler
* **Lore:** The main base is a steam boiler heated by its quantum core. The core's energy boils water into steam, and the steam drives the engine that powers the base's machinery. It is a bit worse for wear and can only produce so much.
* **Limited Output:** The main boiler's power output is capped. Every powered machine draws from that budget, so the base can't simply grow. Producing more power later in the game takes tech progression (upgrading the core and boiler, then new sources of power).
* **Water Supply:** The boiler consumes water to keep working. It starts with a limited reserve; once that runs down, it falls back to a trickle of power drawn straight from the core: enough to keep the lights on and slowly run a pump, never enough to run the base. The base can't get permanently stuck, but it can't grow either. Keeping the boiler supplied with water is the base's first and most basic engineering problem.
* **What Draws Power:** drone charging pads, the furnace's bellows, the depot while it builds a vehicle, pumps, research, and lights. Research takes time and draws power while it runs, so a starved base researches slowly. When demand exceeds supply, every machine on that network slows in proportion.
* **The First Loop:** pumps run on the boiler's power, and the boiler runs on the water they pump. The starting reserve has to last long enough to get the first pump running.
* **Power Networks:** power travels along wires, and each connected run of wire is its own power network with its own sources and its own budget. Separate networks can exist within one base, and every outpost runs on its own power. A network short of power slows only the machines on it; joining two networks with wire pools their supply.

### 3.3 Early Game Arc
1. **Tutorial:** learn the camera, HUD, digging and building, taught one-on-one by K.O.I., the base's face (see §4.1).
2. **Basic Processing:** mine copper ore, deploy the furnace, make plates, then deploy the vehicle depot, so a vehicle can help cut the way to water.
3. **Find Water:** the boiler's starting reserve is running down. Explore to find a water deposit (an aquifer), the first priority once processing is going. K.O.I.'s scans point the way: a marker at the screen's edge shows the direction of the nearest water until it's found.
4. **Haul Water:** cut a way to the reservoir with Digby, then refit it with a tank at the depot, drive back, lower its hose into the water, fill up and bring the water back to the depot for the boiler. Every trip buys time, and the trips are the first boiler-refill solution (done by hand, before it can be automated).
5. **Pump and Pipe:** dig a service tunnel to the reservoir, set a pump at it, and run pipe back to the main boiler, with power wired out to the pump. With a steady supply, the base runs at full output and the hauling stops.
6. **First Outpost:** only once the boiler's water supply is solved can Field outposts, the research tree's second gate, be researched, making the first outpost buildable and opening expansion beyond the start.

The first water deposit is reachable from the start but takes some exploring to find: it is not visible from the start cavern.

### 3.4 Vehicles & Fluid Cargo
* **Designed at the Depot:** vehicles are built to a design picked from parts (chassis, frame, cargo, drill, engine, drone bay). The first one, Digby, is the player's main tool for cutting tunnels and moving loads.
* **Simple at First:** the design panel starts with very few choices: the short chassis, light frame, light engine, light drill and small bin. The other parts (long chassis, heavy frame, large bin, heavy drill, heavy engine, drone bay) unlock through the tech tree, so the player learns the modular system a part at a time instead of facing all of it at once.
* **The Tank Comes First:** the fluid tank is the gate of the research tree's first ring (see §3.9), so every vehicle research beyond it requires it, and it is clear that hauling water is the way forward.
* **The Drone Bay Comes Late:** drones are not a primary mechanism, but an auxiliary tool for reaching awkward places around a base. The bay that lets a vehicle carry one is a later unlock.
* **No Dumping, at First:** a vehicle's bin empties only at the depot. Dumping a load on the spot is a later tech upgrade (details pending).
* **Fluid Cargo:** the cargo slot takes either a solids bin or a fluid tank (one size, for now). A drill needs a bin to keep its spoil, so a vehicle fitted with a tank carries no drill. To fill up, the vehicle stops beside the water and lowers a hose from the tank into it (the same control that switches a drill on and off); the hose draws water out of the fluid simulation until the tank is full or the hose runs dry. Larger vehicles may later carry both a drill and a tank, which will need a richer control scheme (to be designed). The tank empties only at the depot, which feeds it into the main boiler's reserve. Water has weight, so a full tank strains the engine on a climb just as a full bin of rock does.
* **Recovery:** a vehicle can get stuck, and drilling into the first reservoir and being swamped by it is expected to be a common way for it to happen. Being stuck never disables a vehicle; the player always keeps control of it.
  * **Stuck Detection:** a vehicle counts as stuck when it is completely submerged, or when the throttle has been held for more than 4 seconds in any 5-second window while the vehicle moved less than half a metre. K.O.I. then warns once, with something like "Uh oh, looks like you're stuck! Let me know if you want a hand!". If the player takes it up on the offer (by interacting with K.O.I.), it walks them through the full recovery tutorial: the winch, and recovery at the depot.
  * **Winch:** every vehicle carries a winch, so the player can try to recover it themselves. `H` readies the winch; a click fires the cable toward the mouse, in any direction from the vehicle; `W`/`S` wind it in and out; right-click or `H` again releases it. The cable anchors to rock, struts or girders. It pulls harder than the engine, but it has a maximum length (around 6m), and an anchor in soft dirt can tear out, so choosing what to anchor to matters. Winching up to a girder from below ends in a little hop that lands the vehicle on top of it.
  * **Recover at the Depot:** failing that, the depot offers a Recover option that brings the vehicle home. It is free, but takes time, played out as a short sequence: the camera pans to the stuck vehicle, which fades into a hologram and dumps what it carries (a bin's load spills where it stands, a tank's water drains out), then pans back to the depot, where the vehicle phases back in from its hologram. K.O.I.'s instructions say that the load will be dumped.
  * **Phasing In:** a newly built vehicle also phases in at the depot from its hologram, the same way.
* **Refits:** a vehicle parked at its depot can be refitted: open its design, change parts, and pay for what's added, with what's removed refunded. Switching Digby between a bin and a tank is quick, so one vehicle can alternate between digging and hauling water.

* **Ramps:** a ramp is a girder on a hinge that swings fully up or down until it meets terrain. Hinged at the edge of a ledge, lowered it connects the ledge to the floor below; raised, the lower path runs on underneath. It gives early-game access to height, and lets a vehicle choose between two paths stacked one above the other.

### 3.5 Per-Base Stockpiles & Logistics
* **Local Stock:** Each base and outpost keeps its own stockpile. What is mined near a base goes into that base's stock, and a building draws only from the stockpile of the base it belongs to.
* **Moving Materials:** Materials have to be carried between bases, by drones, by vehicles, and later by fixed transport. The distance and throughput of these supply lines become problems to engineer. Supply between bases is manual at first (the player drives the loads), then automated with programmed vehicle lines (see §3.8).
* **Outposts:** each outpost has its own stockpile and its own power (see §3.2, Power Networks). Further details (its generators, cable runs back to the main base) are still to be designed.

### 3.6 Service Layers: Pipes and Wires
The diorama's depth gains two service layers along the back wall, behind the struts and the drones' flight plane, each laid out on the cell grid independently of the terrain and of each other:
* **Fluid Pipes:** carry water (and later other fluids) between pumps, tanks, boilers and machines.
* **Electrical Wires:** carry power from the main boiler (and later generators) to the machines that draw it.
Both are built by the player and can be crossed and branched. Each sits in its own Z plane, behind the struts and the drones' flight plane (wires flat against the rock, pipes on brackets just in front of them), so pipes, wires, struts, drones and vehicles can all share a column without colliding. Buildings' wall plates take pipe and wire connections at their edges.
* **Routing Through Dug Space:** pipes and wires can only be laid through open (dug) cells, on the back wall. Reaching a deposit means digging a service tunnel to it, and cave-ins and falling debris cut the lines they hit, so a supply line must be kept braced and repaired.
* **Pipe Networks:** each connected run of pipe is a network, solved as a graph rather than simulated cell by cell. Pumps push a flow rate and can lift water only so high; pipes have a throughput by tier; consumers draw what they need. Long uphill runs need relay pumps along the way.
* **Pumps and Reservoirs:** a pump's intake draws water out of the fluid simulation around it. Reservoirs are finite pools of water with no source feeding them, so a working supply runs down over time and periodically needs a new reservoir or a longer line.
* **Fissures *(deferred)*:** every pocket in the world (water, gas, magma) holds a fixed amount until the player excavates a fissure, which then keeps producing. This comes later in the progression; details to come.

### 3.7 Environment Control *(planned)*
Each base has an operating range for temperature and air composition. Machines shed waste heat and exhaust into their cavern, deeper rock is hotter, and expansion can breach gas pockets or aquifers. Outside the range, machinery loses efficiency and then fails. The player answers with sealing, ventilation, pumping, cooling and insulation.

### 3.8 Vehicle Automation & Traffic
Driving is the first job the player does by hand, and automating it is a later step in the vehicle tree, following the Manual First theme.
* **An Unlock:** vehicle automation (Circuit programming) is a research in the vehicle tree, in ring II. Once researched, every vehicle can be programmed, through the circuit panel it already carries.
* **The Breadboard:** a vehicle's program is edited on a breadboard. Components (states, actions, conditions) are plugged into the board and joined with jumper wires, so a program looks like a little circuit rather than a script.
* **State Machines and Interrupts:** a program is a simple state machine. Each state does one thing (drive to a place, fill the tank, unload at the depot, wait), and its outgoing wires say which condition moves it to which state (arrived, tank full, bin empty, a timer). Interrupt handlers sit beside the states: when their condition fires (stuck, low on power, blocked), they take over from whatever state is running, and they can hand back to it or jump elsewhere.
* **Beacons:** places are marked in the world with beacons, numbered marker posts the player sets on the floor, so the abstract program stays anchored to the cave. Programs drive to beacons and to the vehicle's home depot.
* **Rudimentary First:** the first programs are simple loops. Mining comes first: drive to a beacon by a rock face, dig ahead until the bin is full, go home, unload, and round again. The first chips are Drive to, Dig ahead, Go home, Unload, Fill tank, Wait, Halt and Resume; the interrupts are Stuck and Full. Richer components (route-finding, conditions on stock levels, supply runs between bases) unlock later.
* **Taking the Wheel:** the player can take over a programmed vehicle at any time, which pauses its program; getting out lets it carry on.
* **Supply Lines:** programmed vehicles running between bases are the automated form of inter-base supply (§3.5).
* **Passing:** vehicles share one lane along each tunnel. When two meet head on, one pulls over to the inner side of the lane (toward the back wall) and waits for the other to pass. The vehicle the player is driving never pulls over. Between two programmed vehicles, the smaller one pulls over; if they are the same size, the lighter one does. It can't pull over where a building blocks the inner side, so it backs up until it finds a clear spot, then pulls over there.

### 3.9 Research: Rings and Gates
* **Concentric Rings:** the tech tree is laid out as rings round the quantum core, one per major phase of the game. A barrier separates each ring from the next, and one tech sits on the barrier: the gate.
* **Gates:** a phase's gate is the tech most closely tied to that phase's primary objective, and researching it opens every tech in the next ring. Water logistics (the water tank) is the first gate; field outposts, which waits for a steady water supply to the boiler, is the second. A gate can wait on a resource threshold as well as on research.
* **Rings so far:** I, Getting started (copper-plate upgrades); II, Water (iron-bar upgrades and the vehicle parts the design panel starts without); III, Expansion (titanium and the late vehicle parts). Circuit programming (vehicle automation) sits in ring II, so mining loops come early; further rings, such as supply lines between bases, are to come.
* **Look:** the tree is drawn as a circuit etched into an iron plate, in keeping with the base's brass and copper: techs are round gauges, prerequisites are copper traces, sealed barriers are riveted and hazard-striped, and sparks run along live traces and round open barriers.

---

## 4. Tone, Lore & Humor

### 4.1 Lore & Characters
* **The Player:** a sentient AI whose intelligence is somehow bound to the base's quantum core. Discovering how this came to be, and to what end, is the game's lore progression.
* **K.O.I. (Knowledge Operations Interface):** the face on the base's scope is the base's helper AI: helpful, chatty, and not sentient. It is the player's guide, and the tutorial is a one-on-one conversation with it: each step comes as a line in its speech bubble, and it reacts to what the player does. It also steps in when something goes wrong that the player may not know how to fix, such as a stuck vehicle.

### 4.2 In-Game Emotes
The world contrasts deadpan corporate logistics with expressive, clumsy scrapbots that celebrate small victories and panic comically during meltdowns. Emotes appear as floating speech bubbles, synthesized chirps, and status log entries.

| Emote / Cheer | Trigger Condition | Inspirational Nod |
| :--- | :--- | :--- |
| **"Cog and Stone!"** | Squad finishes mining a rich mineral vein or survives a cave-in together. | *Deep Rock Galactic* |
| **"Strike the Earth!"** | Deploying new scrapbots onto an unexcavated rock layer. | *Dwarf Fortress* |
| **"Losing Is Optimal!"** | A catastrophic chain reaction destroys half the base while somehow increasing ore output. | *Dwarf Fortress* + *Factorio* |
| **"The Quarry Must Grow!"** | Automating a new processing loop or expanding a vertical shaft. | *Factorio* |
| **"Oxygen Not Included!"** | A bot enters a vacuum or toxic gas pocket without caring, right before a critter panics. | *Oxygen Not Included* |
| **"For Carl!"** | A bot solemnly salutes an obsolete, broken-down Roomba-style predecessor. | *Deep Rock Galactic* |
| **"Tantrum Protocol Initiated!"** | Logic buffer overflows, causing a bot to aggressively kick a nearby boulder. | *Dwarf Fortress* |
| **"Stress Level: Nominal-ish!"** | Alarms blare and magma rises, yet a single biological critter is still happily eating snacks. | *Oxygen Not Included* |

---

## 5. Technical Architecture: Freeform Voxel World & 2.5D Rendering
To keep simulation math fast and deterministic while achieving rich, tactile depth, the game decouples a **2D freeform voxel simulation layer** from a **3D cabinet-style visual reconstruction layer**. The whole game (simulation, GPU kernels and renderer) runs in a web worker drawing to an OffscreenCanvas; the page keeps only the HUD, input and sound. Every parallel per-cell workload (fluids, heat, meshing, particles) runs as a WebGPU compute kernel.

### 5.1 Core Simulation Layer (2D Freeform Voxel Data)
* **High-Resolution 2D Density Field:** The world is a 2D grid of quarter-metre cells, each holding a continuous density value (`0.0` for empty air to `1.0` for solid rock), a material ID (soft dirt, granite, copper/iron/titanium ore, ice, fossilized junk, rubble, bedrock), and temperature data. Density and material are CPU-authoritative, because physics and AI need synchronous answers; fluids and temperature live on the GPU and are read back asynchronously a few times a second.
* **Streaming Chunks:** The world is split into `32x32`-cell chunks. A seeded world generator plans every cave, vein, aquifer, gas pocket and magma chamber up front, then builds any chunk on demand, so chunks come out identical in any order. Only the chunks the game needs (around bases, drones, collapses and the camera) stay resident; idle chunks are saved (density, material, struts, fluids, temperature) and unloaded, and read as inert solid rock meanwhile.
* **Sub-Grid Freeform Carving:** Drills, lasers and explosions subtract smooth radial falloff brushes from cell density values rather than deleting rigid square tiles, producing organic tunnels and craters. A cell ordered dug is cleared out completely once it gives way, so dug floors come out flat rather than leaving a half-dense skin.
* **Lightweight 2D Physics Colliders:** Dirty chunks run the **Marching Squares** algorithm to extract clean 2D contour edges, simplified via Ramer-Douglas-Peucker so the 2D physics engine (Rapier) calculates low-cost polyline colliders.

### 5.2 Dynamic Structural Integrity & Cave-Ins
* **Connected-Component Flood Fill:** Whenever terrain is carved, a flood from bedrock (and from the edge of a local window around the change, to keep the check cheap in a big world) detects islands of rock no longer anchored to bedrock or structural support.
* **Material Hardness & Load Limits:** Each material has a hardness (how slowly it digs) and a maximum unsupported span. Ceilings are measured against the weakest material in them: soft dirt collapses easily when undercut, granite holds wide caverns, and reinforced steel struts constructed by bots allow wide, stable subterranean chambers. The same measurement drives a stress map and a near-collapse warning before anything fails.
* **Warning Before Failure:** Newly unsupported rock doesn't fall at once: it cracks, trembles and counts down, giving the player a window to brace it. Rock still unsupported at the deadline detaches.
* **Detaching Terrain into Rigidbodies:** Unsupported floating voxel islands convert into standalone **2D dynamic rigidbodies**, each with a matching 3D mesh, so cave-ins physically tumble, crush machinery, and shatter into smaller debris on impact. Debris settles back into the grid as rubble, which can undermine further rock (the domino effect).

### 5.3 Fluids, Gases & Thermal Bleed
* **Cellular Automata Overlay:** A 2D cellular simulation runs on the GPU over the same grid for water, magma, breathable oxygen and toxic gas, using `0.0` density cells as open pathways and solid cells as containment walls. It is written as a gather (each cell recomputes its pairwise transfers), so mass is conserved without atomics. It includes boiling and quenching.
* **Fixed Pockets:** World generation fills reservoirs, gas pockets and magma chambers with fixed amounts, and nothing in the world replenishes them: fluid only moves, changes phase, or is pumped away.
* **World Emitters:** The simulation keeps a short list of world emitters for sources placed by world generation, but world generation places none for now.
* **Built Sources & Sinks:** Fluid enters or leaves the simulation only through what the player builds or excavates: vehicle tank hoses and pump intakes now, and later fissures. Each one writes its rate into a per-cell source/sink buffer that the fluid step reads, so their number costs nothing per cell, and sinks never take a cell below empty.
* **Thermal Propagation:** Voxel cells conduct heat with per-material conductivity over a geothermal baseline, allowing magma pockets to warm adjacent rock walls and threaten nearby temperature-sensitive machinery unless insulated or vented.

### 5.4 2.5D Cabinet-Style Visual Reconstruction
* **Extruded Contour Mesher:** A GPU compute mesher runs marching squares per cell and extrudes the contour walls back through a shallow Z-depth slice (2m) in noise-displaced bands, so excavated walls look naturally craggy rather than flatly extruded. Each resident chunk owns a slot in one vertex buffer and is drawn with an indirect draw; only changed chunks are rebuilt, and the CPU never touches the mesh.
* **Depth Layout:** The slice is split into a bay along the back wall, where buildings hang off the rock and drones fly, and a lane at the front where vehicles drive past them.
* **Cutaway Cross-Section Cap:** The front Z-plane where the diorama meets the camera is a crisp cutaway face that displays material strata (ore veins, fossilized junk, layered sediment) like an ant farm.
* **Procedural 3D Rock:** Rock, dirt, and ore surfaces are shaded procedurally from world-space 3D noise (fBm plus Worley cells per material, with matching bump mapping), which needs no UVs and so doesn't stretch on newly carved vertical surfaces. Material boundaries are noise-warped so they don't follow the cell grid.
* **Multi-Layer Parallax & Z-Depth Stacking:** Dark, slightly out-of-focus rock silhouettes frame the foreground camera plane, while recessed 3D cavern walls, distant machinery, and atmospheric fog sit behind the playable Z-slice. Unexplored rock is hidden under a fog of war that drones' lamps and bases push back.
* **Lighting the Dark:** Underground there is very little ambient light: lamps on buildings, vehicles and drones, glowing machinery and magma provide most of it, sharing a fixed pool of real lights that go to the lamps nearest the view. Supported by ground-truth ambient occlusion (GTAO), bloom, and 3D particle debris, sparks and steam.
* **Selling 3D Volume on 2D Bodies:** Full 3D meshes attach to 2D rigidbodies (drones, vehicles, falling chunks) with subtle fake Z-axis tilt driven by 2D velocity.
* **3D Fluid & Gas Presentation:** Cellular fluids and gases render as layered translucent slices inside the recessed diorama cavity so water and gas visibly pool against the back wall; 3D surface meshes for liquids are a later step.
