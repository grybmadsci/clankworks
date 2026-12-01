// The debug level and the vehicle turning around: loads the debug level from the main menu,
// checks its start (stock, buildings, a braced cavern), then builds a vehicle from the design
// panel, drives it both ways and screenshots a turn part-way through. Later, designed vehicles:
// one built from the panel's parts, light and heavy engines on a cut ramp with a full bin, and a
// drone landing on a vehicle's bay. Then the vehicle showroom and the turn demo.
//
//   node scripts/win.mjs scripts/debug-level.mjs     (WSL: Windows Chrome on the real GPU)
import { baseUrl, gotoApp, inSim, launchBrowser, newPage, waitForSim } from './browser.mjs';

const server = baseUrl ? null : await (await import('vite')).createServer({ server: { port: 5288, strictPort: true }, logLevel: 'error' });
await server?.listen();
const browser = await launchBrowser();
const page = await newPage(browser);
// The game runs in a worker: these run code there (see browser.mjs).
const sim = (fn, arg) => inSim(page, fn, arg);
const waitSim = (fn, arg, opts) => waitForSim(page, fn, arg, opts);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

let failed = false;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed = true; };
// Exact frames, each fluid readback waited for where it falls due (Game.advance), so the fluids
// come out the same however busy the GPU is.
const fastForward = (seconds) => sim((s) => window.__game.advance(s), seconds);
const vehicle = () => sim(() => { const g = window.__game, v = g.vehicles[0]; return { facing: v.facing, turning: !!v.turn, x: v.body.translation().x - g.layout.depot.x }; });

try {
  await gotoApp(page, baseUrl ?? 'http://localhost:5288/');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Load debug level' }).click();
  await page.waitForURL(/level=debug/);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await waitSim(() => !!window.__game?.debug, null, { timeout: 60000 });
  // World units per cell (see MODEL_SCALE in config.ts), for the checks run here as well as in the sim.
  globalThis.__CELL = await sim(() => __CELL);
  const start = await sim(() => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL);
    // Open cells straight up from the floor, across the cavern.
    const heights = [];
    // Cell counts round the base are sized to the models (see MODEL_SCALE in config.ts).
    const S = (n) => Math.round((n * 0.25) / __CELL);
    for (let i = i0 - S(23); i <= i0 + S(22); i++) { let n = 0; while (n < 20 && t.density[(j0 + n) * 512 + i] <= 0.5) n++; heights.push(n); }
    // Width of the open floor, and of the room half-way up its rounded ends.
    const width = (j) => { let a = i0, b = i0; while (t.density[j * 512 + a - 1] <= 0.5) a--; while (t.density[j * 512 + b + 1] <= 0.5) b++; return b - a + 1; };
    return { floorW: width(j0), topW: width(j0 + S(11)), phase: g.intro.phase, res: { ...g.resources }, smelters: g.smelters.length, depots: g.depots.length, struts: g.struts.length, minH: Math.min(...heights) };
  });
  console.log('start', JSON.stringify(start));
  check(start.phase === 'done' && Object.values(start.res).every((n) => n >= 98), `the debug level starts deployed with 100 of every resource (the furnace may already be at work: ${JSON.stringify(start.res)})`);
  check(start.smelters === 1 && start.depots === 1, 'the furnace and vehicle depot are deployed from the base');
  const S = (n) => Math.round((n * 0.25) / __CELL);
  check(start.floorW >= S(64) && start.floorW <= S(74) && start.minH >= S(12), `the start cavern is about 17m wide (${(start.floorW * __CELL).toFixed(1)}m in world units, ${start.floorW} cells) and 3m tall across its middle 12m`);
  check(start.topW < start.floorW - S(8), `its ends round over into the roof (${(start.topW * __CELL).toFixed(1)}m wide at the top)`);
  await fastForward(8);
  const settled = await sim(() => ({ detail: JSON.stringify({ u: window.__game.unstable, s: window.__game.struts.map((s) => [s.i - Math.floor(window.__game.layout.depot.x / __CELL), s.j0, s.j1, s.broken, s.atRisk]) }), unstable: window.__game.unstable.length, broken: window.__game.struts.filter((s) => s.broken || s.atRisk).length, struts: window.__game.struts.length }));
  console.log('settled', settled.detail);
  check(settled.unstable === 0 && settled.broken === 0 && settled.struts >= 5, `its struts brace the roof: nothing unstable (${settled.struts} struts)`);
  await page.screenshot({ path: 'smoke-debug-level.png' });

  // V opens the design panel at the depot; the default design builds the standard vehicle.
  await page.keyboard.press('v');
  await page.waitForSelector('.designer', { timeout: 5000 });
  const panel = await page.evaluate(() => ({ cost: document.querySelector('.designer-act .cost')?.textContent, build: !document.querySelector('.designer-act button')?.disabled }));
  await page.screenshot({ path: 'smoke-designer.png' });
  await page.locator('.designer-act button', { hasText: 'Build' }).click();
  // The depot takes a few seconds to build it: hurry it along.
  await sim(() => window.__game.finishDepotJobs());
  await fastForward(1);
  const first = await sim(() => { const g = window.__game, v = g.vehicles[0]; return { n: g.vehicles.length, wheels: v?.wheels.length, design: v && JSON.stringify(v.design), open: g.designing }; });
  check(panel.cost === '8' && panel.build && first.n === 1 && first.wheels === 2 && first.open === null && first.design === JSON.stringify({ length: 'short', frame: 'light', cargo: 'small', drill: 'light', engine: 'light', droneBay: false }),
    `V opens the vehicle design panel; its default design costs 8 plates and Build makes the standard vehicle (${JSON.stringify({ panel, first })})`);

  // Down the depot's ramp (it's fenced where it meets the base), then drive left: it reverses,
  // drill still pointing right (with the throttle off it brakes hard, so it's held down a while).
  // Q turns it round in place, and then it drives off drill first.
  await page.keyboard.down('d');
  await fastForward(0.8);
  await page.keyboard.up('d');
  await fastForward(2.5);
  const parked = await vehicle();
  await page.keyboard.down('a');
  await fastForward(0.5);
  await page.keyboard.up('a');
  await fastForward(1);
  const reversed = await vehicle();
  await page.keyboard.press('q');
  await fastForward(0.5);
  const mid = await vehicle();
  await fastForward(2.5);
  await page.keyboard.down('a');
  await fastForward(1.5);
  await page.keyboard.up('a');
  const left = await vehicle();
  console.log('turn', JSON.stringify({ parked, reversed, mid, left }));
  check(parked.facing === 1 && reversed.facing === 1 && !reversed.turning && reversed.x < parked.x - 0.1, `driving the other way reverses, drill still leading the other way (${(reversed.x - parked.x).toFixed(2)}m)`);
  check(mid.turning && Math.abs(mid.x - reversed.x) < 0.05, `Q turns the vehicle round while it holds still (${JSON.stringify(mid)}, from ${reversed.x.toFixed(2)})`);
  check(left.facing === -1 && !left.turning && left.x < reversed.x - 0.5, 'then it drives off with the drill leading');

  // A turn part-way through, for a look.
  await sim(() => { const g = window.__game, p = g.vehicles[0].body.translation(); g.paused = true; window.__view.goto(p.x, p.y + 0.2); });
  await page.mouse.move(640, 400);
  for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, -100); await page.waitForTimeout(30); }
  await page.waitForTimeout(800);
  for (const t of [0.2, 0.55, 0.9]) {
    await sim((t) => { const v = window.__game.vehicles[0]; v.turn = { t, to: 1 }; v.facing = t >= 0.55 ? 1 : -1; }, t);
    await page.waitForTimeout(300);
    await page.screenshot({ path: `smoke-turn-${t}.png` });
  }
  await sim(() => { const g = window.__game; g.vehicles[0].turn = null; g.paused = false; });

  // Vehicle research: bigger buckets, and the strut-laying arm bracing a tunnel dug into soft dirt
  // (which only spans about 2m) at the cavern's right end.
  const research = await sim(() => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL);
    const sizes = [g.bucketSize];
    // The strut-laying arm also needs Pressed struts, from the engineering branch.
    for (const id of ['girder1', 'pressed']) g.researchNow(id);
    for (const id of ['bucket1', 'bucket2', 'autostrut']) { g.researchNow(id); sizes.push(g.bucketSize); }
    const S = (n) => Math.round((n * 0.25) / __CELL);
    for (let j = j0 - 1; j <= j0 + S(20); j++) for (let i = i0 + S(33); i <= i0 + S(65); i++) { const k = j * 512 + i; t.density[k] = 1; t.material[k] = 1; }
    // The start's aquifer lies just under the cavern floor out here: fill it with rock, or the
    // tunnel's floor is a thin crust over it that caves in whatever the arm does overhead.
    for (let j = j0 - S(14); j < j0 - 1; j++) for (let i = i0 + S(33); i <= i0 + S(65); i++) { const k = j * 512 + i; t.density[k] = 1; t.material[k] = 2; }
    t.markDirty(i0 + S(33) - 1, j0 - S(14) - 1, i0 + S(65) + 1, j0 + S(20) + 1);
    g.resources.scrap = 100;
    return { sizes, struts: g.struts.length, wall: (i0 + S(33)) * __CELL - d.x, done: ['bucket1', 'bucket2', 'autostrut'].every((id) => g.researched.has(id)) };
  });
  await page.keyboard.press(' ');
  await page.keyboard.down('d');
  let braced = null;
  for (let n = 0; n < 20 && !braced; n++) {
    await fastForward(1);
    braced = await sim((n0) => {
      const g = window.__game, d = g.layout.depot, s = g.struts.slice(n0);
      return s.length ? { struts: s.map((x) => [+((x.i + 0.5) * __CELL - d.x).toFixed(2), +((x.j1 - x.j0 + 1) * __CELL).toFixed(2)]), x: g.vehicles[0].body.translation().x - d.x } : null;
    }, research.struts);
  }
  await page.keyboard.up('d');
  await page.keyboard.press(' ');
  await fastForward(16);
  const after = await sim((n0) => ({ kept: window.__game.struts.slice(n0).filter((s) => !s.broken).length, debris: window.__game.debris.length, unstable: window.__game.unstable.length }), research.struts);
  await sim(() => { const p = window.__game.vehicles[0].body.translation(); window.__view.goto(p.x - 0.5, p.y + 0.4); });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'smoke-autostrut.png' });
  console.log('vehicle research', JSON.stringify({ research, braced, after }));
  check(research.done && research.sizes.join() === '40,80,160,160', `bucket research grows the bucket (${research.sizes.join(' → ')} cells)`);
  check(braced && braced.struts.every(([x]) => x > research.wall) && after.kept >= 1 && after.debris === 0,
    `the strut-laying arm braces a tunnel the vehicle digs before its ceiling gives (strut at ${braced?.struts.map(([x, h]) => `+${x}m, ${h}m tall`).join('; ')})`);

  // Designed vehicles. Clicking the depot opens its design panel; pick a long, heavy-duty chassis
  // with every heavy fitting but the engine, and a drone bay.
  await sim(() => { const g = window.__game; for (const v of [...g.vehicles]) { v.bucket = {}; g.scrapVehicle(v); } g.resources.plates = 100; g.resources.ironBars = 100; });
  await sim(() => { const g = window.__game, d = g.depots[0]; g.tool = 'select'; g.useTool(d.x + 0.5, d.y + 0.6, false); });
  await page.waitForSelector('.designer', { timeout: 5000 });
  for (const part of ['Long wheelbase', 'Heavy duty', 'Large bin', 'Heavy drill', 'Drone bay']) await page.locator('.parts button', { hasText: part }).first().click();
  const drawn = await page.evaluate(() => ({ cost: document.querySelector('.designer-act .cost')?.textContent, note: document.querySelector('.designer-act p')?.textContent, axles: document.querySelectorAll('.blueprint circle[r="0.14"]').length, rear: document.querySelectorAll('.blueprint circle[r="0.17"]').length }));
  await page.screenshot({ path: 'smoke-designer-built.png' });
  await page.locator('.title-block input').fill('Big Bertha');
  // The smelter is still at work, so measure what Build takes right around the click.
  const stock = await sim(() => ({ plates: window.__game.resources.plates, bars: window.__game.resources.ironBars }));
  await page.locator('.designer-act button', { hasText: 'Build' }).click();
  await sim(() => window.__game.finishDepotJobs());
  await fastForward(0.5);
  const big = await sim((stock) => {
    const g = window.__game, v = g.vehicles[0];
    return {
      name: v.name, wheels: v.wheels.length, cap: g.bucketCap(v), cost: JSON.stringify(v.stats.cost), bay: g.pads.includes(`vehicle${v.id}:0`),
      paid: [+(stock.plates - g.resources.plates).toFixed(1), +(stock.bars - g.resources.ironBars).toFixed(1)],
    };
  }, stock);
  console.log('designed', JSON.stringify({ drawn, big }));
  check(drawn.axles === 1 && drawn.rear === 2 && /Underpowered when full/.test(drawn.note) && big.name === 'Big Bertha' && big.wheels === 3 && big.cap === 280 && big.bay
    && big.cost === JSON.stringify({ plates: 15, ironBars: 5 }) && Math.abs(big.paid[0] - 15) <= 1 && Math.abs(big.paid[1] - 5) <= 1,
    `clicking the depot opens its design panel: a long heavy-duty build with a large bin, heavy drill and drone bay is drawn on three axles (bigger tyres on the rear two), warns it's underpowered full, costs 15 plates and 5 iron bars, and builds as designed (${big.wheels} wheels, a ${big.cap}-cell bin)`);

  // A 26° ramp, shaved smooth like a drilled one, rising to the right of the depot: with a full
  // bin a light engine stalls at its foot, a heavy engine climbs it until its drill meets the dirt
  // wall the strut-laying test built at the cavern's end (about 2.6m up it).
  const ramp = await sim(() => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL);
    const S = (n) => Math.round((n * 0.25) / __CELL);
    const foot = i0 + S(20), slope = Math.tan((26 * Math.PI) / 180);
    for (let i = foot - 1; i <= i0 + S(35); i++) {
      const line = j0 * __CELL + Math.max(0, (i + 0.5 - foot) * __CELL) * slope;
      for (let j = j0; j <= j0 + S(14); j++) {
        const k = j * 512 + i, dens = Math.max(0, Math.min(1, 0.5 + (line - (j + 0.5) * __CELL) / __CELL));
        if (dens > t.density[k]) { t.density[k] = dens; t.material[k] = 1; }
        // Rubble from the strut-laying test's collapses (how much, and where, depends on timing)
        // is cleared off the ramp, so the climb is the same every run.
        else if (dens < 0.5 && t.material[k] === 6) { t.density[k] = 0; t.material[k] = 0; }
      }
    }
    t.markDirty(foot - 1, j0 - 1, i0 + S(35) + 1, j0 + S(14) + 1);
    return { footX: foot * __CELL, y0: j0 * __CELL };
  });
  const climb = (ramp) => sim(async (ramp) => {
    // The game's own frame loop held paused, so the climb is the same exact steps every run.
    const g = window.__game, v = g.vehicles[0], paused = g.paused;
    g.paused = true;
    g.driving = v;
    g.drive = { throttle: 1, tilt: 0, drill: false };
    let maxX = -1e9, filled = false;
    // Until it's clearly made it or clearly stalled: past 2.4m up, or rolled back from its highest
    // point (a crawl can dip back a few cm), so how long the heavy engine takes doesn't decide it.
    await g.advance(20, () => {
      // Filled once it's clear of the depot (or it would unload there), just short of the ramp.
      if (!filled && v.body.translation().x > ramp.footX - 0.9) { v.bucket = { 1: g.bucketCap(v) }; filled = true; }
      const x = v.body.translation().x;
      maxX = Math.max(maxX, x);
      return maxX - ramp.footX > 2.4 || (filled && x > ramp.footX && x < maxX - 0.25);
    });
    g.drive = { throttle: 0, tilt: 0, drill: false };
    g.paused = paused;
    return +(maxX - ramp.footX).toFixed(2);
  }, ramp);
  const light = await climb(ramp);
  await sim(() => {
    const g = window.__game, v = g.vehicles[0];
    v.bucket = {}; g.scrapVehicle(v);
    g.buildVehicle({ ...v.design, engine: 'heavy' });
    g.finishDepotJobs();
  });
  const heavy = await climb(ramp);
  console.log('ramp', JSON.stringify({ light, heavy }));
  check(light < 1.5 && heavy >= 2.4, `with a full bin a light engine stalls at the foot of a 26° cut ramp (${light}m up it) and a heavy engine climbs it (${heavy}m)`);

  // The drone bay: G calls the nearest drone, which lands on it, rides along, and drops what it
  // mines into the bin.
  await sim(() => { const g = window.__game, v = g.vehicles[0]; v.bucket = {}; g.driving = v; });
  await page.keyboard.press('g');
  let aboard = null;
  for (let n = 0; n < 30 && !aboard; n++) {
    await fastForward(0.5);
    aboard = await sim(() => { const g = window.__game, v = g.vehicles[0], b = g.bayDrone(v); return b && b.state === 'docked' ? b.name : null; });
  }
  await page.keyboard.down('a');
  await fastForward(2);
  await page.keyboard.up('a');
  const riding = await sim((ramp) => {
    const g = window.__game, v = g.vehicles[0], b = g.bayDrone(v), s = g.padPos(b.pad), p = b.body.translation();
    b.cargo = { ore: 2, scrap: 0.5 };
    g.unload(b);
    return { state: b.state, off: +Math.hypot(p.x - s.x, p.y - s.y).toFixed(3), bin: { ...v.bucket }, cargo: { ...b.cargo }, moved: +(v.body.translation().x - ramp.footX).toFixed(2) };
  }, ramp);
  await sim(() => { const p = window.__game.vehicles[0].body.translation(); window.__view.goto(p.x, p.y + 0.3); });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: 'smoke-drone-bay.png' });
  console.log('bay', JSON.stringify({ aboard, riding }));
  check(!!aboard && riding.state === 'docked' && riding.off < 0.05 && riding.bin[3] === 2 && riding.bin[7] === 0.5 && !Object.keys(riding.cargo).length,
    `G calls a drone onto the vehicle's bay (${aboard}); it rides along as the vehicle drives (${riding.off}m off its deck) and unloads into the bin, ore as copper ore and scrap as junk`);

  // The long chassis keeps its double axle at the rear: turning round, the middle axle crosses
  // over, its wheel following it, while the hull holds level. A fresh one, settled on the depot's
  // flat deck: where the last one ends up on the ramp depends on the drone's timing, and on a
  // slope a turn can let it slide.
  await sim(() => { const g = window.__game, v = g.vehicles[0]; v.bucket = {}; g.scrapVehicle(v); g.buildVehicle({ ...v.design, droneBay: false }); g.finishDepotJobs(); });
  await fastForward(1.5);
  const axle = () => sim(() => {
    const g = window.__game, v = g.vehicles[0], p = v.body.translation(), a = v.body.rotation();
    const local = (w) => { const q = w.translation(); return +((q.x - p.x) * Math.cos(a) + (q.y - p.y) * Math.sin(a)).toFixed(3); };
    return { facing: v.facing, mid: +v.axles[1].toFixed(3), wheel: local(v.wheels[1]), rot: +a.toFixed(3), rs: v.wheels.map((w) => +w.collider(0).radius().toFixed(3)) };
  });
  const a0 = await axle();
  // Halfway through the turn (however long its turn style takes), and once it's done.
  await sim(() => { const g = window.__game; g.driving = g.vehicles[0]; g.turnVehicle(); });
  let a1 = null;
  for (let n = 0; n < 60; n++) {
    await fastForward(0.05);
    const half = await sim(() => { const v = window.__game.vehicles[0]; return !v.turn || v.facing === v.turn.to; });
    if (half && !a1) a1 = await axle();
    if (await sim(() => !window.__game.vehicles[0].turn)) break;
  }
  await fastForward(0.45);
  const a2 = await axle();
  console.log('axles', JSON.stringify({ a0, a1, a2 }));
  check(a0.mid === -a0.facing * 0.11 && Math.abs(a1.mid) < 0.1 && a2.mid === -a2.facing * 0.11 && a2.facing === -a0.facing
    && Math.abs(a2.wheel - a2.mid) < 0.02 && Math.abs(a1.rot - a0.rot) < 0.05 && Math.abs(a2.rot - a0.rot) < 0.05,
    `turning round, the long chassis's middle axle crosses over so the double axle stays at the rear (${a0.mid} → ${a1.mid} → ${a2.mid}, its wheel at ${a2.wheel})`);
  // It's heavy duty: bigger tyres on the rear pair, the end ones swapping sizes as it turns.
  check(a0.rs.join() === (a0.facing === 1 ? '0.17,0.17,0.14' : '0.14,0.17,0.17') && a2.rs.join() === [...a0.rs].reverse().join(),
    `a heavy-duty frame's rear tyres are bigger, and swap ends as it turns round (${a0.rs} → ${a2.rs})`);
  // The water tank: a hauler lowers its hose into a pit of water behind it and draws it up (the
  // GPU counts exactly what it took), reels the hose in once there's nothing left to draw; parked
  // on the depot, a tank empties into the boiler; and a parked vehicle can be refitted.
  const tanker = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, paused = g.paused;
    g.paused = true;
    const step = (s) => g.advance(s);
    // A chamber in the rock under the cavern, with a pit 3 cells wide and 6 deep at its left end.
    const cx = Math.floor(d.x / __CELL), cj = Math.floor(d.y / __CELL) - 30, px = cx - 10;
    window.__view.goto(d.x, cj * __CELL + 1);
    await step(1);
    for (let j = cj - 10; j <= cj + 12; j++) for (let i = cx - 20; i <= cx + 20; i++) {
      const k = j * 512 + i, open = (j >= cj && j < cj + 10 && i > cx - 18 && i < cx + 18) || (j >= cj - 6 && j < cj && i >= px - 1 && i <= px + 1);
      t.density[k] = open ? 0 : 1; t.material[k] = open ? 0 : 2;
    }
    t.markDirty(cx - 21, cj - 11, cx + 21, cj + 13, false);
    await step(1);
    const pitWater = () => { const f = g.gpu.fluidSnapshot; let w = 0; for (let j = cj - 8; j < cj + 2; j++) for (let i = px - 3; i <= px + 3; i++) w += f[(j * 512 + i) * 4]; return w; };
    g.releaseWater((px + 0.5) * __CELL, (cj - 3) * __CELL, 14);
    for (let n = 0; n < 20 && g.pours.length; n++) await step(1);
    const design = { length: 'short', frame: 'light', cargo: 'tank', drill: 'none', engine: 'light', droneBay: false };
    const v = g.spawnVehicle({ x: (px + 0.5) * __CELL + 0.61 + 0.06, y: cj * __CELL + 0.32 }, -1, design, 'Tanker');
    await step(1);
    await g.settleFluids();
    const before = pitWater();
    g.driving = v; g.drive.drill = true;
    await step(14);
    // The tank's water and the pit's both as of one readback (see Game.settleFluids).
    await g.settleFluids();
    const filled = { water: v.water, fell: before - pitWater(), down: v.hose.down, port: v.hose.port?.rate ?? null };
    for (let n = 0; n < 20 && v.hose.down; n++) await step(1);
    const raised = { down: v.hose.down, warned: g.log.some((l) => /found no water/.test(l.text)) };
    g.driving = null; g.removeVehicle(v);
    // At the base's depot: a tank vehicle built there, holding water, empties into the boiler, then is refitted with a bin and drill.
    window.__view.goto(d.x, d.y + 1);
    for (const o of [...g.vehicles]) g.removeVehicle(o);
    const depot = g.depots.find((o) => o.baseId === 'main');
    g.buildVehicle(design, depot.id); g.finishDepotJobs();
    const hauler = g.vehicles.find((o) => o.depotId === depot.id);
    await step(1);
    hauler.water = 10; g.boiler.water = 20;
    await step(4);
    const unloaded = { boiler: g.boiler.water, tank: hauler.water, parked: !!g.parkedAt(depot) };
    const res0 = { ...g.resources };
    g.refitVehicle({ ...design, cargo: 'small', drill: 'light' }, depot.id);
    const job = depot.job?.kind, paid = g.resources.plates - res0.plates;
    await step(4.5);
    const refitted = g.vehicles.find((o) => o.depotId === depot.id);
    g.paused = paused;
    return { filled, raised, unloaded, job, refit: refitted && { name: refitted.name, design: refitted.design, plates: paid }, name: hauler.name };
  });
  console.log('tanker', JSON.stringify(tanker));
  check(tanker.filled.water > 11 && Math.abs(tanker.filled.water - tanker.filled.fell) < 0.3,
    `a tank's hose draws water out of a pit into the tank (${tanker.filled.water.toFixed(1)} cells aboard, the pit fell ${tanker.filled.fell.toFixed(1)})`);
  check(!tanker.raised.down && tanker.raised.warned, 'the hose reels itself in once there is no water left to draw');
  check(tanker.unloaded.parked && tanker.unloaded.tank === 0 && tanker.unloaded.boiler > 29.5 && tanker.unloaded.boiler <= 30, `parked on the depot, a tank empties into the boiler (${JSON.stringify(tanker.unloaded)})`);
  check(tanker.job === 'refit' && tanker.refit?.name === tanker.name && tanker.refit.design.cargo === 'small' && tanker.refit.design.drill === 'light' && tanker.refit.plates === -1,
    `a vehicle parked on its depot is refitted under the same name, paying only for what's added (${JSON.stringify(tanker.refit)})`);
  // A fresh debug level for these: the checks above leave the ground round the depot dug about.
  await page.keyboard.press('Escape');
  await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Load debug level' }).click()]);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await waitSim(() => !!window.__game?.debug && window.__game.time > 1, null, { timeout: 60000 });
  // Stuck, winch and recovery: a vehicle held fast while the throttle is down gets K.O.I.'s offer
  // of help (taken up, it walks through recovery); its winch hooked onto the ceiling hauls it up;
  // and Recover brings it home to the depot, dumping its load where it stood.
  const rescue = await sim(async () => {
    const g = window.__game, d = g.layout.depot, paused = g.paused;
    g.paused = true;
    const step = (s) => g.advance(s);
    const depot = g.depots.find((o) => o.baseId === 'main');
    for (const o of [...g.vehicles]) g.removeVehicle(o);
    g.buildVehicle(undefined, depot.id); g.finishDepotJobs();
    const v = g.vehicles.find((o) => o.depotId === depot.id);
    await step(1);
    g.koiOffer = null; g.koiTalk = null;
    // Off the depot, then held fast with the throttle down.
    for (const b of g.vehicleBodies(v)) { const q = b.translation(); b.setTranslation({ x: q.x + 2.2, y: q.y }, true); }
    await step(1.5);
    g.driving = v;
    v.body.lockTranslations(true, true);
    g.drive = { throttle: 1, tilt: 0, drill: false };
    await step(5);
    const offer = g.koiOffer?.id ?? null;
    g.koiClick();
    const talk = g.koiTalk?.lines.length ?? 0;
    for (let n = 0; n < 4; n++) g.koiNext();
    g.drive = { throttle: 0, tilt: 0, drill: false };
    v.body.lockTranslations(false, true);
    await step(1);
    // The winch, fired at the ceiling overhead and wound in.
    const p0 = v.body.translation(), m = g.winchMount(v);
    g.toggleWinch();
    g.fireWinch(v, m.x, m.y + 6);
    const hooked = v.winch.anchor?.kind ?? null, len0 = v.winch.len;
    g.drive = { throttle: 0, tilt: 1, drill: false };
    await step(2.5);
    const lifted = v.body.translation().y - p0.y, len1 = v.winch.len;
    g.resetCursor();
    const released = !v.winch.anchor && g.driving === v;
    g.drive = { throttle: 0, tilt: 0, drill: false };
    // Let go of it too, so the parking brake comes on quickly and it settles.
    g.driving = null;
    await step(3);
    // Recover, with something in the bin.
    v.bucket = { 1: 5 };
    // Counted round where it stands, so rock falling elsewhere in the meantime doesn't count.
    const vp = v.body.translation(), ci = Math.floor(vp.x / __CELL), cj = Math.floor(vp.y / __CELL);
    const away = !g.parkedAt(depot), solid = () => { let n = 0; for (let j = cj - 10; j <= cj + 6; j++) for (let i = ci - 12; i <= ci + 12; i++) if (g.terrain.density[j * 512 + i] > 0.5) n++; return n; };
    const s0 = solid();
    g.recoverVehicle(depot.id);
    const focused = [];
    for (let n = 0; n < 12; n++) { await step(0.5); focused.push(!!g.focus); }
    const home = g.vehicles.find((o) => o.depotId === depot.id);
    await step(1.5);
    g.paused = paused;
    return { offer, talk, hooked, len0, len1, lifted, released, away, spilled: solid() - s0, focused: focused.filter(Boolean).length, home: !!home && !!g.parkedAt(depot), name: home?.name === v.name, empty: home && Object.keys(home.bucket).length === 0, focusAfter: g.focus };
  });
  console.log('rescue', JSON.stringify(rescue));
  check(rescue.offer === 'stuck' && rescue.talk === 4, `a vehicle that won't budge with the throttle down gets K.O.I.'s offer of help, which walks through recovery (${rescue.offer}, ${rescue.talk} lines)`);
  check(rescue.hooked === 'rock' && rescue.len1 < rescue.len0 - 0.5 && rescue.lifted > 0.3 && rescue.released,
    `the winch hooks onto the rock overhead and winds the vehicle up toward it; right-click lets it go (${rescue.lifted.toFixed(2)} up, cable ${rescue.len0.toFixed(2)} → ${rescue.len1.toFixed(2)})`);
  check(rescue.away && rescue.home && rescue.name && rescue.empty && rescue.spilled === 5 && rescue.focused >= 6 && rescue.focusAfter === null,
    `Recover brings a vehicle home to its depot, dumping its load where it stood, the camera following along (${JSON.stringify(rescue)})`);
  // Pipes and wires: spans hung point to point through open cave, crossing without joining;
  // dragging on from a line's end bends it there; Scrap takes a span down, for all its copper back;
  // a cell filling in cuts a span there, leaving what's either side.
  const lines = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, paused = g.paused;
    g.paused = true;
    const j = Math.floor(d.y / __CELL) + Math.round(1.8 / __CELL), i0 = Math.floor(d.x / __CELL) - 10, i1 = i0 + 20, ic = i0 + 10;
    const at = (i, jj) => [(i + 0.5) * __CELL, (jj + 0.5) * __CELL];
    const drag = (kind, a, b) => {
      g.tool = kind; g.useTool(...at(...a), false); g.useTool(...at(...b), true);
      const s = { cells: +(g.serviceDrag.length / __CELL).toFixed(2), cost: g.serviceDrag.cost, error: g.serviceDrag.error };
      g.toolUp();
      return s;
    };
    const plates0 = g.resources.plates;
    const pipe = drag('pipe', [i0, j], [i1, j]), wire = drag('wire', [ic, j - 4], [ic + 3, j + 4]);
    g.update(1 / 30);
    const laid = { pipe, wire, pipes: g.lines.nets.pipe.length - 1, wires: g.lines.nets.wire.length - 1, spans: g.lines.spans.size, paid: plates0 - g.resources.plates };
    const pb = g.resources.plates;
    drag('pipe', [i1, j], [i1 + 4, j + 4]);
    g.update(1 / 30);
    const bentCost = pb - g.resources.plates;
    const bent = { pipes: g.lines.nets.pipe.length - 1, spans: g.lines.spans.size, nodes: g.lines.nodes.size };
    const blocked = drag('pipe', [i0, j], [i0, j - 12]);
    g.tool = 'scrap';
    const p1 = g.resources.plates;
    g.useTool(...at(i1 + 2, j + 2), false);
    g.update(1 / 30);
    const scrapped = { spans: g.lines.spans.size, refund: g.resources.plates - p1, cost: bentCost };
    const k = j * 512 + i1 - 6;
    t.density[k] = 1; t.material[k] = 6; t.markDirty(i1 - 6, j, i1 - 6, j, false);
    g.update(1 / 30);
    const cut = { warned: g.log.some((l) => /line was cut/.test(l.text)), pipes: g.lines.nets.pipe.length - 1, through: g.lines.byCell.has(k) };
    t.density[k] = 0; t.material[k] = 0; t.markDirty(i1 - 6, j, i1 - 6, j, false);
    for (const id of [...g.lines.spans.keys()]) g.lines.remove(id);
    g.tool = 'select'; g.paused = paused;
    return { laid, bent, blocked: blocked.error, scrapped, cut };
  });
  console.log('lines', JSON.stringify(lines));
  check(lines.laid.pipe.cells === 20 && lines.laid.pipe.cost === 5 && lines.laid.wire.cost === 2 && lines.laid.paid === 7 && lines.laid.pipes === 1 && lines.laid.wires === 1 && lines.laid.spans === 2,
    `a pipe and a slanting wire hang point to point, crossing without joining, one network each (${JSON.stringify(lines.laid)})`);
  check(lines.bent.pipes === 1 && lines.bent.spans === 3 && lines.bent.nodes === 5 && !!lines.blocked,
    `dragging on from a pipe's end bends it there, one network still; it won't go through rock (${JSON.stringify(lines.bent)}, ${lines.blocked})`);
  check(lines.scrapped.spans === 2 && lines.scrapped.refund > 0 && lines.scrapped.refund === lines.scrapped.cost, `Scrap takes a span down, for all its copper back (${JSON.stringify(lines.scrapped)})`);
  check(lines.cut.warned && lines.cut.pipes === 2 && !lines.cut.through, `rubble filling a cell on a pipe cuts it there (${JSON.stringify(lines.cut)})`);
  // Pumps: hung over a pit of water beside the base, piped and wired to it, a pump fills the
  // boiler with what it draws out of the pit. A pipe climbing higher than it can lift stops it,
  // until a second pump along the pipe adds its lift.
  const pumping = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, paused = g.paused;
    g.paused = true;
    const step = (s) => g.advance(s);
    const j0 = Math.round(d.y / __CELL), pi = Math.floor((d.x + 1.45) / __CELL), bi = Math.floor((d.x + 0.9) / __CELL);
    const at = (i, j) => [(i + 0.5) * __CELL, (j + 0.5) * __CELL];
    const line = (kind, a, b) => { g.tool = kind; g.useTool(...at(...a), false); g.useTool(...at(...b), true); g.toolUp(); };
    for (let j = j0 - 8; j < j0; j++) for (let i = pi - 2; i <= pi + 2; i++) { t.density[j * 512 + i] = 0; t.material[j * 512 + i] = 0; }
    t.markDirty(pi - 3, j0 - 9, pi + 3, j0, false);
    await step(0.5);
    g.releaseWater(...at(pi, j0 - 4), 34);
    for (let n = 0; n < 20 && g.pours.length; n++) await step(1);
    // A pour into a nearly full pit trickles on; stop it, so it doesn't hold the intake's cells.
    for (const p of g.pours) g.ports.close(p.port);
    await step(1);
    g.boiler.water = 20;
    g.tool = 'pump'; g.useTool(...at(pi, j0 + 1), false);
    const pump = g.pumps[0];
    // Pipes can't run through the base's cells: up beside it, and over into its port high on its
    // back plate (see PORTS).
    const port = g.linePorts().find((p) => p.owner === 'base' && p.kind === 'pipe'), pj = Math.floor(port.y / __CELL);
    line('pipe', [pi, j0 + 1], [pi, pj]);
    g.tool = 'pipe'; g.useTool(...at(pi, pj), false); g.useTool(port.x, port.y, true); g.toolUp();
    await step(1);
    const unwired = pump.status;
    line('wire', [pi, j0 + 2], [bi, j0 + 2]);
    const w0 = g.boiler.water;
    await step(8);
    const low = { status: pump.status, gained: g.boiler.water - w0, demand: g.boiler.demand, len: pump.intake.len };
    // Up over the roof's height instead: too high for one pump.
    for (const sp of [...g.lines.spans.values()]) if (sp.kind === 'pipe') g.lines.remove(sp.id);
    line('pipe', [pi + 1, j0 + 1], [pi + 1, j0 + 12]); line('pipe', [pi + 1, j0 + 12], [bi, j0 + 12]);
    g.tool = 'pipe'; g.useTool(...at(bi, j0 + 12), false); g.useTool(port.x, port.y, true); g.toolUp();
    await step(1);
    const high = pump.status;
    g.tool = 'pump'; g.useTool(...at(pi + 1, j0 + 9), false);
    line('wire', [pi, j0 + 2], [pi, j0 + 9]);
    const w1 = g.boiler.water;
    await step(6);
    const relayed = { status: pump.status, relay: g.pumps[1]?.status, gained: g.boiler.water - w1 };
    g.tool = 'select'; g.paused = paused;
    return { unwired, low, high, relayed };
  });
  console.log('pumping', JSON.stringify(pumping));
  check(pumping.unwired === 'unpowered' && pumping.low.status === 'pumping' && pumping.low.gained > 4 && pumping.low.demand >= 12,
    `a pump over water, piped and wired to the base, fills the boiler (${JSON.stringify(pumping.low)})`);
  check(pumping.high === 'too high' && pumping.relayed.status === 'pumping' && pumping.relayed.relay === 'relay' && pumping.relayed.gained > 2,
    `a pipe climbing too high for one pump needs a second along it (${pumping.high} → ${JSON.stringify(pumping.relayed)})`);

  // Vehicle programs, on a fresh debug level: a beacon by a wall of copper ore, and a mining loop
  // wired up on the breadboard (drive to the beacon, dig until full, go home, unload, round
  // again) that the vehicle runs by itself. Taking the wheel pauses it; stuck, it halts.
  await page.keyboard.press('Escape');
  await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Load debug level' }).click()]);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await waitSim(() => !!window.__game?.debug && window.__game.time > 1, null, { timeout: 60000 });
  const mine = await sim(() => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL);
    const S = (n) => Math.round((n * 0.25) / __CELL);
    g.paused = true;
    g.koiOffer = null; g.koiTalk = null;
    const a = i0 + S(12), face = i0 + S(26), b = i0 + S(44);
    for (let i = a; i <= b; i++) for (let j = j0 - S(3); j <= j0 + S(9); j++) {
      const k = j * 512 + i, solid = j < j0 || i >= face;
      t.density[k] = solid ? 1 : 0; t.material[k] = solid ? (j < j0 ? 2 : 3) : 0;
    }
    t.markDirty(a - 1, j0 - S(3) - 1, b + 1, j0 + S(9) + 1);
    const before = { beacon: (g.tool = 'beacon', g.useTool((face - S(3) + 0.5) * __CELL, (j0 + 2.5) * __CELL, false), g.beacons.length) };
    g.researchNow('programming');
    const depot = g.depots.find((o) => o.baseId === 'main');
    for (const o of [...g.vehicles]) g.removeVehicle(o);
    g.buildVehicle(undefined, depot.id); g.finishDepotJobs();
    g.driving = null;
    g.useTool((face - S(3) + 0.5) * __CELL, (j0 + 2.5) * __CELL, false);
    g.tool = 'select';
    return { depot: depot.id, lockedOut: before.beacon === 0, beacon: g.beacons[0] && { n: g.beacons[0].n, onFloor: Math.abs(g.beacons[0].y - j0 * __CELL) < 1e-6 } };
  });
  await sim((id) => window.__game.openProgram(id), mine.depot);
  await page.waitForSelector('.board-panel', { timeout: 5000 });
  await sim(() => { window.__game.koiTalk = null; });
  for (const part of ['Drive to', 'Dig ahead', 'Drive to', 'Unload']) await page.locator('.tray .part', { hasText: part }).click();
  // The second Drive to goes home: chips are told apart by their place on the board.
  const chips = page.locator('.board .chip'), chip = (n) => chips.nth(n);
  await chip(2).locator('select').selectOption('home');
  // Wires are dragged from a pin and let go over the chip they lead to.
  const jumper = async (from, pin, to) => {
    const a = await chip(from).locator('.pin', { hasText: pin }).boundingBox(), b = await chip(to).locator('header b').boundingBox();
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 8 });
    await page.mouse.up();
  };
  await jumper(0, 'Arrived', 1);
  await jumper(1, 'Full', 2);
  await jumper(2, 'Arrived', 3);
  await jumper(3, 'Empty', 0);
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'smoke-breadboard.png' });
  await page.locator('.board-panel button.run').click();
  await page.waitForTimeout(200);
  const loop = await sim(async (id) => {
    const g = window.__game, d = g.depots.find((o) => o.id === id), v = g.vehicleOf(d), ore0 = g.resources.ore, track = [];
    const step = (s) => g.advance(s, () => { const o = d.program.chips.find((q) => q.id === v.auto.chip), c = o ? (o.home ? 'home' : o.kind) : null; if (c !== track[track.length - 1]) track.push(c); });
    const wires = d.program.wires.length;
    for (let n = 0; n < 60 && track.filter((c) => c === 'drive').length < 3 && v.auto.running; n++) await step(1);
    const ore = g.resources.ore - ore0;
    // Taking the wheel pauses it; getting out lets it carry on.
    g.driving = v;
    await step(0.7);
    const at = v.body.translation().x, chip0 = v.auto.chip;
    await step(2);
    const paused = { still: Math.abs(v.body.translation().x - at) < 0.3, chip: v.auto.chip === chip0, running: v.auto.running };
    g.resetCursor();
    await step(3);
    const resumed = v.auto.running && Math.abs(v.body.translation().x - at) > 0.3;
    // Held fast on its way to the beacon (restarted from the top): with nothing wired to the Stuck
    // interrupt, it halts.
    g.runProgram(id, false);
    const sp = g.depotSpawn(d, v.design), p0 = v.body.translation();
    for (const b of g.vehicleBodies(v)) { const q = b.translation(); b.setTranslation({ x: q.x + sp.x - p0.x, y: q.y + sp.y - p0.y }, true); b.setLinvel({ x: 0, y: 0 }, true); }
    await step(1);
    g.runProgram(id, true);
    v.body.lockTranslations(true, true);
    await step(7);
    v.body.lockTranslations(false, true);
    return { wires, track: track.join('>'), ore, paused, resumed, halted: v.auto.halted, running: v.auto.running };
  }, mine.depot);
  await sim(() => { window.__game.openProgram(null); window.__game.paused = false; });
  console.log('programs', JSON.stringify({ mine, loop }));
  check(mine.lockedOut && mine.beacon?.n === 1 && mine.beacon.onFloor, 'beacons wait for Circuit programming, then stand on the floor under the click, numbered');
  check(loop.wires === 4 && /drive>dig>home>unload>drive>dig>home>unload>drive/.test(loop.track) && loop.ore > 30,
    `a mining loop wired on the breadboard runs by itself: drive to the beacon, dig until full, drive home, unload, round again (${loop.track}, ${loop.ore.toFixed(0)} ore)`);
  check(loop.paused.still && loop.paused.chip && loop.paused.running && loop.resumed, `taking the wheel pauses a program, and getting out lets it carry on (${JSON.stringify(loop.paused)})`);
  check(!loop.running && /stuck/.test(loop.halted ?? ''), `held fast with nothing wired to the Stuck interrupt, a program halts (${loop.halted})`);
  // Passing: a vehicle running its program meets one the player drives head on. On open floor
  // it pulls over toward the back wall and waits; parked on its depot (a building at its back), it
  // backs off the deck first. Either way it pulls back out once the other is past, and carries on.
  const passing = await sim(async (id) => {
    const g = window.__game, d = g.depots.find((o) => o.id === id), v = g.vehicleOf(d), paused = g.paused;
    g.paused = true;
    const step = (s, f) => g.advance(s, () => { f?.(); });
    const move = (veh, x, y) => { const p0 = veh.body.translation(), dx = x - p0.x, dy = y - p0.y; for (const b of g.vehicleBodies(veh)) { const q = b.translation(); b.setTranslation({ x: q.x + dx, y: q.y + dy }, true); b.setLinvel({ x: 0, y: 0 }, true); } };
    const watch = (out) => { let last = ''; return () => { const ph = v.yielding?.phase ?? 'none'; if (ph !== last) { last = ph; out.phases.push(ph); } out.lane = Math.max(out.lane, v.lane); }; };
    g.runProgram(id, false);
    v.bucket = {};
    // Drive to the beacon, then wait there; the player drives another vehicle at it.
    d.program = { chips: [{ id: 1, kind: 'drive', beacon: g.beacons[0].id, col: 0, row: 0 }, { id: 2, kind: 'wait', secs: 60, col: 1, row: 0 }], wires: [{ from: 1, pin: 'arrived', to: 2 }], start: 1 };
    const sp = g.depotSpawn(d, v.design);
    move(v, sp.x, sp.y);
    const other = g.spawnVehicle({ x: g.beacons[0].x + 0.2, y: g.beacons[0].y + 0.5 }, -1, { ...d.design });
    await step(1);
    g.runProgram(id, true);
    await step(1.5);
    g.driving = other; g.drive = { throttle: -0.8, tilt: 0, drill: false };
    const open = { phases: [], lane: 0 };
    await step(12, watch(open));
    g.drive = { throttle: 0, tilt: 0, drill: false }; g.driving = null;
    await step(6);
    open.after = { lane: v.lane, chip: d.program.chips.find((c) => c.id === v.auto.chip)?.kind };
    // Parked on its depot, waiting, as another comes from the far side.
    g.runProgram(id, false);
    d.program = { chips: [{ id: 1, kind: 'wait', secs: 60, col: 0, row: 0 }], wires: [], start: 1 };
    move(v, sp.x, sp.y);
    g.removeVehicle(other);
    const from = g.spawnVehicle({ x: d.x - 4.2, y: sp.y - 0.2 }, -1, { ...d.design });
    await step(2);
    const parked = !!g.parkedAt(d), x0 = v.body.translation().x;
    g.runProgram(id, true);
    g.driving = from; g.drive = { throttle: 0.8, tilt: 0, drill: false };
    const deck = { phases: [], lane: 0 };
    await step(14, watch(deck));
    deck.backed = v.body.translation().x - x0;
    deck.after = v.lane;
    g.drive = { throttle: 0, tilt: 0, drill: false }; g.driving = null;
    g.removeVehicle(from);
    g.runProgram(id, false);
    g.paused = paused;
    return { open: { ...open, phases: open.phases.join('>') }, deck: { ...deck, phases: deck.phases.join('>'), parked } };
  }, mine.depot);
  console.log('passing', JSON.stringify(passing));
  check(/pull>wait>out>none$/.test(passing.open.phases) && passing.open.lane === 1 && passing.open.after.lane === 0 && passing.open.after.chip === 'wait',
    `a vehicle running a program pulls over toward the back wall for the one the player drives, waits until it's past, pulls back out and carries on (${passing.open.phases})`);
  check(passing.deck.parked && /^none>back>pull>wait>out/.test(passing.deck.phases) && passing.deck.backed > 1.5 && passing.deck.after === 0,
    `parked on its depot, it backs off the deck before pulling over (${passing.deck.phases}, backed ${passing.deck.backed.toFixed(1)})`);
  // Girders and ramps, on a fresh debug level: a shelf with a lower tunnel under it and an upper
  // path on it. A girder crosses a strut and a strut braces through a girder; a ramp hinged at the
  // shelf's edge lowers onto the floor (driven up onto the shelf) or raises out of the way (driven
  // on under it). Parked on its slope, a vehicle holds still. Right-click with a tool in hand puts
  // the tool down but keeps driving; again, it gets out. And K.O.I.'s scans point the way to water.
  await page.keyboard.press('Escape');
  await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Load debug level' }).click()]);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await waitSim(() => !!window.__game?.debug && window.__game.time > 1, null, { timeout: 60000 });
  const shelf = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL);
    const S = (n) => Math.round((n * 0.25) / __CELL), C = __CELL;
    g.paused = true; g.koiOffer = null; g.koiTalk = null;
    // The test cavern is wider than rock can span: no cave-ins here, so rubble doesn't land on
    // the ramp and the floor stays where it was laid out.
    const queue = g.queueCollapses;
    g.queueCollapses = () => {};
    const step = (s, f) => g.advance(s, () => { f?.(); });
    const a = i0 + S(12), ledge = i0 + S(36), b = i0 + S(60), low = S(6), th = S(2), top = S(14);
    // Terrain streams in round the camera: look over the shelf until all of it is loaded, or what's
    // carved into a chunk not yet loaded is lost when its generator fills it in. The game hears
    // where the camera is only from drawn frames, which advance holds back, so tell it directly too.
    window.__view.goto((a + b) / 2 * C, (j0 + top / 2) * C);
    g.view = { ...g.view, x: (a + b) / 2 * C, y: (j0 + top / 2) * C };
    const loaded = () => [a - 1, b + 1].every((i) => [j0 - S(3) - 1, j0 + top + S(3)].every((j) => t.isLoadedCell(i, j)));
    for (let n = 0; n < 50 && !loaded(); n++) await step(0.1);
    const streamed = loaded();
    for (let i = a; i <= b; i++) for (let j = j0 - S(3); j <= j0 + top + S(2); j++) {
      const k = j * 512 + i, rel = j - j0;
      let solid = j < j0 || rel > top;
      if (i >= ledge && rel >= low && rel < low + th) solid = true;
      if (i >= ledge && rel >= low + th + S(6)) solid = true;
      t.density[k] = solid ? 1 : 0; t.material[k] = solid ? 2 : 0;
    }
    t.markDirty(a - 1, j0 - S(3) - 1, b + 1, j0 + top + S(3));
    const clearRubble = () => { for (let i = a; i <= b; i++) for (let j = j0; j <= j0 + top; j++) { const k = j * 512 + i; if (t.material[k] === 6) { t.density[k] = 0; t.material[k] = 0; } } t.markDirty(a, j0, b, j0 + top); };
    await step(0.5);
    for (const id of ['girder1', 'girder2']) g.researchNow(id);
    // A strut in the lower tunnel with a girder along its floor across it; a girder with a strut through it.
    const s1 = ledge + S(14), s2 = ledge + S(20), struts0 = g.struts.length;
    g.placeStrut((s1 + 0.5) * C, (j0 + 2.5) * C);
    const across = g.girderSite((s1 - 3 + 0.5) * C, (j0 + 0.5) * C, (s1 + 3 + 0.5) * C);
    g.placeGirder((s1 - 3 + 0.5) * C, (j0 + 0.5) * C, (s1 + 3 + 0.5) * C);
    g.placeGirder((s2 - 3 + 0.5) * C, (j0 + 0.5) * C, (s2 + 3 + 0.5) * C);
    g.placeStrut((s2 + 0.5) * C, (j0 + 3.5) * C);
    const cross = { streamed, struts: g.struts.length - struts0, girders: g.girders.length, across: across.error ?? null, through: g.struts[g.struts.length - 1]?.j0 === j0,
      holds: g.girders.flatMap((o) => [g.girderHold(o.i0, o.j, -1).kind, g.girderHold(o.i1, o.j, 1).kind]).join() };
    // The ramp, dragged left from the shelf's edge, comes to rest on the floor below.
    const jUp = j0 + low + th;
    g.tool = 'ramp';
    g.useTool((ledge + 0.5) * C, (jUp + 0.5) * C, false); g.useTool((ledge - 26) * C, (jUp + 0.5) * C, true); g.toolUp((ledge - 26) * C);
    g.tool = 'select';
    const ramp = g.ramps[0];
    await step(3);
    const tip = ramp && ramp.hy + Math.sin(ramp.angle) * ramp.len - j0 * C;
    const lowered = ramp && { deg: +(ramp.angle * 180 / Math.PI).toFixed(1), tip: +tip.toFixed(3), anchored: !!ramp.anchor };
    const depot = g.depots.find((o) => o.baseId === 'main');
    for (const o of [...g.vehicles]) g.removeVehicle(o);
    g.buildVehicle(undefined, depot.id); g.finishDepotJobs();
    const v = g.vehicleOf(depot), sp = g.depotSpawn(depot, v.design);
    const move = (x, y, rot = 0) => { const p0 = v.body.translation(), dx = x - p0.x, dy = y - p0.y; for (const bd of g.vehicleBodies(v)) { const q = bd.translation(); bd.setTranslation({ x: q.x + dx, y: q.y + dy }, true); bd.setLinvel({ x: 0, y: 0 }, true); bd.setAngvel(0, true); } v.body.setRotation(rot, true); };
    const drive = async (s) => { g.driving = v; g.drive = { throttle: 1, tilt: 0, drill: false }; await step(s); g.drive = { throttle: 0, tilt: 0, drill: false }; const p = v.body.translation(); return { x: +(p.x - ledge * C).toFixed(2), y: +(p.y - jUp * C).toFixed(2) }; };
    const up = await drive(12);
    move(sp.x, sp.y);
    await step(1);
    // Select-clicking the ramp's deck raises it.
    g.useTool(ramp.hx - 1.5, ramp.hy + Math.tan(ramp.angle) * 1.5, false);
    const raisedFlag = ramp.raised;
    await step(4);
    const raised = +(ramp.angle * 180 / Math.PI).toFixed(1);
    clearRubble();
    await step(0.5);
    const under = await drive(16);
    // It won't come down on a vehicle: refused with one under it, and stopped short by one that
    // drives under it partway down.
    g.driving = null;
    move(ramp.hx - 4.3, j0 * C + 0.35);
    await step(1.5);
    g.toggleRamp(ramp);
    const refused = ramp.raised;
    move(ramp.hx - 7.5, j0 * C + 0.35);
    await step(1.5);
    g.toggleRamp(ramp);
    await step(0.3);
    move(ramp.hx - 4.3, j0 * C + 0.35);
    await step(4);
    const held = { deg: +(ramp.angle * 180 / Math.PI).toFixed(1), blocked: ramp.blocked };
    move(sp.x, sp.y);
    clearRubble();
    await step(4);
    held.after = +(ramp.angle * 180 / Math.PI).toFixed(1);
    held.rest = +(ramp.rest.down * 180 / Math.PI).toFixed(1);
    // Lowered again, and a vehicle left parked on its slope.
    ramp.raised = false;
    clearRubble();
    await step(4);
    g.driving = null;
    move(ramp.hx - 2.6, ramp.hy + Math.tan(ramp.angle) * 2.6 + 0.45, -ramp.angle);
    v.brake = 1; // set down by hand with its brake on, as if it had been parked there
    await step(1.5);
    // Measured along the deck, so the ramp settling again (as the cavern around it caves in) and
    // carrying it along doesn't count.
    const along = () => { const p = v.body.translation(); return (p.x - ramp.hx) * ramp.dir * Math.cos(ramp.angle) + (p.y - ramp.hy) * Math.sin(ramp.angle); };
    const x0 = along();
    await step(5);
    const creep = +(along() - x0).toFixed(3);
    // With a vehicle on it, a click won't raise it.
    g.useTool(ramp.hx - 1.2, ramp.hy + Math.tan(ramp.angle) * 1.2, false);
    await step(1);
    const ridden = { raised: ramp.raised, deg: +(ramp.angle * 180 / Math.PI).toFixed(1), warned: g.log.some((l) => /is on the ramp/.test(l.text)) };
    // A left-click on nothing in particular while driving keeps driving.
    g.driving = v; g.tool = 'select';
    g.useTool(ramp.hx - 9, j0 * C + 2.5, false);
    const clickKeeps = g.driving === v;
    // Right-click while driving.
    g.driving = v; g.tool = 'girder';
    g.resetCursor();
    const rc1 = g.driving === v && g.tool === 'select';
    g.resetCursor();
    const rc2 = g.driving === null;
    // The Find water objective's pointer.
    g.foundWater = false;
    let hintStep = -1;
    for (let n = 0; n < 20 && hintStep < 0; n++) { g.tutorial.step = n; if (g.scanHint) hintStep = n; }
    const hint = g.scanHint && { x: g.scanHint.x, y: g.scanHint.y };
    window.__view.goto(d.x, d.y + 1);
    g.queueCollapses = queue;
    g.paused = false;
    return { cross, lowered, up, raisedFlag, raised, under, refused, held, creep, ridden, clickKeeps, rc1, rc2, hintStep, hint, ledgeX: ledge * C, jUp: jUp * C };
  });
  await page.waitForSelector('.bubble.scan', { timeout: 5000 }).catch(() => null);
  const scanTag = await page.locator('.bubble.scan').innerText().catch(() => '');
  await sim(() => { const g = window.__game; g.tutorial.step = 99; g.foundWater = true; });
  console.log('shelf', JSON.stringify({ shelf, scanTag }));
  check(shelf.cross.streamed && shelf.cross.struts === 2 && shelf.cross.girders === 2 && shelf.cross.across === null && shelf.cross.through && shelf.cross.holds === 'under,under,under,under',
    `girders run in front of struts: one crosses a strut, and a strut braces through another (${JSON.stringify(shelf.cross)})`);
  check(shelf.lowered && shelf.lowered.anchored && shelf.lowered.deg < -10 && Math.abs(shelf.lowered.tip) < 0.06 && shelf.up.x > 1 && shelf.up.y > 0,
    `a ramp hinged at a ledge lowers until it rests on the floor below, and a vehicle drives up it onto the upper path (${JSON.stringify(shelf.lowered)}, ended ${JSON.stringify(shelf.up)})`);
  check(shelf.raisedFlag && shelf.raised > 10 && shelf.under.x > 1 && shelf.under.y < -1,
    `clicked, it raises out of the way, and a vehicle drives on under it along the lower path (${shelf.raised}°, ended ${JSON.stringify(shelf.under)})`);
  check(shelf.refused && shelf.held.blocked && shelf.held.deg > shelf.held.rest + 3 && Math.abs(shelf.held.after - shelf.held.rest) < 0.5,
    `a ramp won't lower onto a vehicle under it, stops short of one that drives under it, and carries on once it's clear (${JSON.stringify(shelf.held)})`);
  check(Math.abs(shelf.creep) < 0.05, `a vehicle parked on a ramp's slope with nobody driving holds still (${shelf.creep} in 5s)`);
  check(!shelf.ridden.raised && Math.abs(shelf.ridden.deg - shelf.held.rest) < 0.5 && shelf.ridden.warned,
    `a ramp with a vehicle on it won't raise when clicked (${JSON.stringify(shelf.ridden)})`);
  check(shelf.clickKeeps && shelf.rc1 && shelf.rc2, 'a left-click on nothing while driving keeps driving; right-click with a tool in hand puts the tool down and keeps driving; again, it gets out');
  check(shelf.hintStep >= 0 && shelf.hint && /Water/.test(scanTag), `during Find water, K.O.I.'s scans point the way to the nearest water from the screen's edge ("${scanTag}")`);
  check(errors.length === 0, `no console errors (${errors.length})`);

  // A girder bridging a pit in the floor, on a fresh debug level: its ends are grouted against the
  // pit's dug (rough) rims, and the grout collides, so a vehicle drives over the joints instead of
  // dropping into the notch between the steel and the rock (about 7cm deep here without it).
  await page.keyboard.press('Escape');
  await Promise.all([page.waitForNavigation(), page.getByRole('button', { name: 'Load debug level' }).click()]);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  await waitSim(() => !!window.__game?.debug && window.__game.time > 1, null, { timeout: 60000 });
  const joint = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, i0 = Math.floor(d.x / __CELL), j0 = Math.round(d.y / __CELL), C = __CELL;
    const S = (n) => Math.round((n * 0.25) / __CELL);
    g.paused = true; g.koiOffer = null; g.koiTalk = null;
    const queue = g.queueCollapses;
    g.queueCollapses = () => {};
    const a = i0 + S(10), b = i0 + S(60), p0 = i0 + S(26), p1 = i0 + S(34);
    for (let i = a; i <= b; i++) for (let j = j0 - S(4); j <= j0 + S(10); j++) {
      const k = j * 512 + i, solid = (j < j0 && !(i >= p0 && i <= p1 && j >= j0 - 3)) || j > j0 + S(8);
      t.density[k] = solid ? 1 : 0; t.material[k] = solid ? 2 : 0;
    }
    for (const i of [p0 - 1, p1 + 1]) t.density[(j0 - 1) * 512 + i] = 0.62;
    t.markDirty(a - 1, j0 - S(4) - 1, b + 1, j0 + S(11));
    await g.advance(0.5);
    g.researchNow('girder1');
    g.placeGirder((p0 + 0.5) * C, (j0 - 0.5) * C, (p1 + 0.5) * C);
    await g.advance(0.6);
    const gd = g.girders[g.girders.length - 1], depot = g.depots.find((o) => o.baseId === 'main');
    for (const o of [...g.vehicles]) g.removeVehicle(o);
    g.buildVehicle(undefined, depot.id); g.finishDepotJobs();
    const v = g.vehicleOf(depot), p = v.body.translation(), dx = (p0 - S(8)) * C - p.x, dy = j0 * C + 0.4 - p.y;
    for (const bd of g.vehicleBodies(v)) { const q = bd.translation(); bd.setTranslation({ x: q.x + dx, y: q.y + dy }, true); bd.setLinvel({ x: 0, y: 0 }, true); bd.setAngvel(0, true); }
    v.body.setRotation(0, true);
    await g.advance(1);
    g.driving = v; g.drive = { throttle: 1, tilt: 0, drill: false };
    // The lowest any wheel's rim gets below the floor over each joint.
    const low = gd.ends.map(() => Infinity);
    await g.advance(10, () => {
      v.wheels.forEach((w, n) => {
        const q = w.translation(), r = v.wheelRs[n];
        gd.ends.forEach((e, m) => { if (Math.abs(q.x - e.ex) < 0.12) low[m] = Math.min(low[m], q.y - r - j0 * C); });
      });
      return v.body.translation().x > (p1 + S(10)) * C;
    });
    g.drive = { throttle: 0, tilt: 0, drill: false }; g.driving = null;
    g.queueCollapses = queue;
    g.paused = false;
    return { holds: gd.ends.map((e) => e.kind).join(), pads: gd.pads.length, low: low.map((l) => +l.toFixed(3)), across: v.body.translation().x > (p1 + S(10)) * C };
  });
  console.log('joint', JSON.stringify(joint));
  check(joint.holds === 'side,side' && joint.pads === 2 && joint.across && joint.low.every((l) => l > -0.03),
    `a vehicle drives over a girder's grouted joints with the rock, not down into them (${JSON.stringify(joint)})`);

  // The vehicle showroom, from the main menu: one of every buildable design, all parked and upright, and a depot.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Load vehicle showroom' }).click();
  await page.waitForURL(/level=vehicles/);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 90000 });
  await page.waitForTimeout(3000);
  const room = await sim(() => {
    const g = window.__game, names = new Set(g.vehicles.map((v) => JSON.stringify(v.design)));
    return { n: g.vehicles.length, depots: g.depots.length, distinct: names.size, upright: g.vehicles.filter((v) => Math.abs(v.body.rotation()) < 0.05).length, buildable: g.vehicles.filter((v) => !v.stats.errors.length).length, unstable: g.unstable.length, collapses: g.pendingCollapses.length };
  });
  const tags = await page.evaluate(() => ({ all: document.querySelectorAll('.bubble.tag').length, bad: document.querySelectorAll('.bubble.tag.bad').length }));
  await page.screenshot({ path: 'smoke-showroom.png' });
  console.log('showroom', JSON.stringify({ room, tags }));
  check(room.n === 82 && room.depots === 1 && room.distinct === 82 && room.upright === 82 && room.buildable === 82 && !room.unstable && !room.collapses && tags.all === 88 && tags.bad === 0,
    `the vehicle showroom parks one of each of the 82 buildable designs, upright, beside a depot, tagged with its build, under a roof that holds (${JSON.stringify({ ...room, tags })})`);
  check(errors.length === 0, `no console errors in the showroom (${errors.length})`);

  // The turn demo, from the main menu: a vehicle for each way of turning round, short and long
  // wheelbase, driving back and forth and turning at each end.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Load turn demo' }).click();
  await page.waitForURL(/level=turns/);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 90000 });
  const turnsSeen = new Map();
  for (let n = 0; n < 40; n++) {
    const now = await sim(() => window.__game.vehicles.map((v) => ({ key: `${v.turnStyle}:${v.design.length}`, facing: v.facing })));
    for (const v of now) { const s = turnsSeen.get(v.key) ?? new Set(); s.add(v.facing); turnsSeen.set(v.key, s); }
    await page.waitForTimeout(400);
  }
  const demo = await sim(() => ({ n: window.__game.vehicles.length, upright: window.__game.vehicles.filter((v) => Math.abs(v.body.rotation()) < 0.05).length }));
  await page.screenshot({ path: 'smoke-turns.png' });
  const turned = [...turnsSeen.values()].filter((s) => s.size === 2).length;
  console.log('turns', JSON.stringify({ demo, turned }));
  check(demo.n === 14 && turnsSeen.size === 14 && turned === 14 && demo.upright === 14,
    `the turn demo drives a vehicle of each of the 7 turn styles on each wheelbase back and forth, and each has turned round (${turned}/14)`);
  check(errors.length === 0, `no console errors in the turn demo (${errors.length})`);
  if (errors.length) console.log(errors.join('\n'));
} finally {
  await browser.close();
  await server?.close();
}
process.exit(failed ? 1 : 0);
