// End-to-end smoke test: boots the game in Chromium with WebGPU, fast-forwards the simulation
// through digging and a cave-in, checks GPU-produced state, and saves screenshots.
//
//   npm run smoke:win             (WSL: Windows Chrome on the real GPU, headless)
//   npm run smoke                 (Linux Chromium, headed; under WSL this is SwiftShader)
//   HEADLESS=1 npm run smoke      (for machines where headless WebGPU presentation works)
import { baseUrl, gotoApp, inSim, launchBrowser, newPage, waitForSim } from './browser.mjs';

// With BASE_URL set, the caller (scripts/win.mjs) is already serving the app.
const server = baseUrl ? null : await (await import('vite')).createServer({ server: { port: 5288, strictPort: true }, logLevel: 'error' });
await server?.listen();
const browser = await launchBrowser();
const page = await newPage(browser);
// The game runs in a worker: these run code there (see browser.mjs).
const sim = (fn, arg) => inSim(page, fn, arg);
const waitSim = (fn, arg, opts) => waitForSim(page, fn, arg, opts);
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));

let failed = false;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) failed = true; };
/**
 * Advance the game with fixed 1/30s steps, yielding so readbacks and rendering can happen. The
 * game's own frame loop is paused meanwhile, so exactly `seconds` pass: it runs in its worker
 * alongside these steps, and would otherwise add however much real time they take.
 */
const fastForward = (seconds) => sim(async (s) => {
  const g = window.__game, paused = g.paused;
  g.paused = true;
  try {
    for (let n = 0; n < s * 30; n++) {
      g.update(1 / 30);
      if (n % 10 === 0) await new Promise((r) => setTimeout(r, 30));
    }
  } finally {
    g.paused = paused;
  }
}, seconds);
/** Hold the game's own frame loop paused (or let it go), so input lands between exact steps. */
const hold = (on) => sim((on) => { window.__game.paused = on; }, on);
const shot = async (name) => { await page.waitForTimeout(600); await page.screenshot({ path: `smoke-${name}.png` }); };

try {
  await gotoApp(page, baseUrl ?? 'http://localhost:5288/');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 60000 });
  // World units per cell (see MODEL_SCALE in config.ts), for the checks run here as well as in the sim.
  globalThis.__CELL = await sim(() => __CELL);
  // Opening: the base drills down from the surface and deploys. Watch it land, then carry on.
  const intro = await sim(async () => {
    const g = window.__game, d = g.layout.depot;
    const start = g.intro.offset;
    const shaftCell = () => g.terrain.density[Math.floor((d.y + start / 2) / __CELL) * 512 + Math.floor(d.x / __CELL)];
    const before = shaftCell();
    for (let n = 0; n < 30 * 24 && g.intro.phase !== 'done'; n++) { g.update(1 / 30); if (n % 10 === 0) await new Promise((r) => setTimeout(r, 20)); }
    return { start, before, after: shaftCell(), phase: g.intro.phase };
  });
  console.log('intro', JSON.stringify(intro));
  check(intro.start > 25 && intro.before > 0.5 && intro.after < 0.5 && intro.phase === 'done',
    `base drilled ${intro.start.toFixed(0)}m down its own shaft and deployed`);
  // The HUD hears the intro is over with the next frame the worker draws: wait for the toolbar.
  await page.waitForFunction(() => document.querySelectorAll('.layers button').length > 0, null, { timeout: 5000 }).catch(() => {});
  const groups = await page.evaluate(() => ({
    toolbar: [...document.querySelectorAll('.tool-group h4')].map((h) => h.firstChild.textContent),
    layers: [...document.querySelectorAll('.layers button')].map((b) => b.textContent),
    stacked: (() => { const b = [...document.querySelectorAll('.layers button')].map((e) => e.getBoundingClientRect()); return b.every((r, n) => n === 0 || r.top > b[n - 1].top); })(),
  }));
  check(groups.toolbar.join(',') === 'Orders,Buildings' && groups.layers.length === 5 && groups.stacked,
    `toolbar split into ${groups.toolbar.join(' / ')}, with ${groups.layers.length} layers stacked in their own panel`);
  console.log('quality:', await sim(() => (window.__quality.low ? 'low' : 'high')));
  console.log('adapter:', await page.evaluate(async () => {
    const a = await navigator.gpu.requestAdapter();
    return `${a.info.vendor} ${a.info.architecture}${a.info.isFallbackAdapter ? ' (fallback)' : ''}`;
  }));
  await fastForward(4);
  await shot('1-start');

  const gpu = await sim(async () => {
    const g = window.__game;
    await g.gpu.readback();
    const f = g.gpu.fluidSnapshot, f0 = g.fluidInit, t = g.gpu.tempSnapshot, t0 = g.tempInit;
    let changed = 0, nan = 0, maxRockT = 0;
    for (let k = 0; k < t.length; k++) {
      if (Math.abs(f[k * 4 + 2] - f0[k * 4 + 2]) > 1e-3 || Math.abs(t[k] - t0[k]) > 1e-2) changed++;
      if (!Number.isFinite(t[k]) || !Number.isFinite(f[k * 4]) || !Number.isFinite(f[k * 4 + 2])) nan++;
      if (g.terrain.density[k] > 0.5) maxRockT = Math.max(maxRockT, t[k]);
    }
    const args = new Uint32Array(await g.gpu.renderer.getArrayBufferAsync(g.gpu.meshDrawArgs));
    let meshVerts = 0, slots = 0;
    for (let s = 0; s < args.length; s += 4) if (args[s]) { meshVerts += args[s]; slots++; }
    return { changed, nan, maxRockT, meshVerts, slots };
  });
  console.log('gpu', JSON.stringify(gpu));
  check(gpu.changed > 1000, `GPU fluid/thermal kernels evolved the state (${gpu.changed} cells changed)`);
  check(gpu.nan === 0, 'no NaNs in GPU fluid/thermal state');
  // Magma lies deep in the big world: stream a chamber in and let it heat the rock around it.
  const magma = await sim(async () => {
    const g = window.__game;
    const e = g.layout.pockets.find((m) => m.fluid === 1);
    window.__view.goto(e.x * __CELL, e.y * __CELL);
    for (let n = 0; n < 150; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    await g.gpu.readback();
    const t = g.gpu.tempSnapshot, ci = Math.floor(e.x), cj = Math.floor(e.y);
    let maxRockT = 0;
    for (let j = cj - 40; j <= cj + 40; j++) for (let i = ci - 60; i <= ci + 60; i++) {
      const k = j * 512 + i;
      if (g.terrain.isLoadedCell(i, j) && g.terrain.density[k] > 0.5 && g.terrain.material[k] !== 5) maxRockT = Math.max(maxRockT, t[k]);
    }
    window.__view.goto(g.layout.depot.x, g.layout.depot.y + 1);
    for (let n = 0; n < 30; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    return maxRockT;
  });
  check(magma > 200, `magma conducts heat into surrounding rock (max rock ${magma.toFixed(0)}°C)`);
  // Fluid ports: drain the start aquifer through a sink, then pour some back through a source. The
  // GPU counts what each moved, which should match the change in the pocket's water.
  const ports = await sim(async () => {
    const g = window.__game, p = g.layout.pockets.find((m) => m.fluid === 0);
    window.__view.goto(p.x * __CELL, p.y * __CELL);
    const step = async (n) => { for (let k = 0; k < n; k++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); } };
    const fresh = async () => {
      const c = g.gpu.readbackCount;
      while (g.gpu.readbackCount === c) { await g.gpu.readback(); await new Promise((r) => setTimeout(r, 10)); }
      g.ports.update();
    };
    const water = () => {
      const f = g.gpu.fluidSnapshot;
      let s = 0;
      for (let j = p.y - 20; j <= p.y + 20; j++) for (let i = p.x - 25; i <= p.x + 25; i++) s += f[(j * 512 + i) * 4];
      return s;
    };
    await step(20); await fresh();
    const w0 = water();
    const port = g.ports.open(0);
    const at = [(p.x + 0.5) * __CELL, (p.y + 0.5) * __CELL];
    g.ports.setDisc(port, at[0], at[1], 4 * __CELL, -3);
    await step(60);
    g.ports.set(port, port.cells, 0);
    await step(5); await fresh();
    const w1 = water(), taken = port.taken;
    g.ports.setDisc(port, at[0], at[1], 2 * __CELL, 1);
    await step(30);
    g.ports.close(port);
    await step(5); await fresh();
    const w2 = water(), given = port.given;
    window.__view.goto(g.layout.depot.x, g.layout.depot.y + 1);
    await step(10);
    return { w0, w1, w2, taken, given };
  });
  console.log('ports', JSON.stringify(ports));
  check(ports.taken > 5 && Math.abs(ports.w0 - ports.w1 - ports.taken) < 0.02 * ports.taken + 0.2,
    `a fluid sink drains water and is credited with what it took (${ports.taken.toFixed(2)} taken, pocket fell ${(ports.w0 - ports.w1).toFixed(2)})`);
  check(ports.given > 1 && Math.abs(ports.w2 - ports.w1 - ports.given) < 0.02 * ports.given + 0.2,
    `a fluid source adds water and is credited with what it gave (${ports.given.toFixed(2)} given, pocket rose ${(ports.w2 - ports.w1).toFixed(2)})`);
  check(gpu.meshVerts > 50000 && gpu.slots > 10, `GPU mesher built ${gpu.meshVerts} terrain vertices across ${gpu.slots} chunk slots`);

  const startup = {
    ...await sim(() => ({
      warnings: window.__game.log.filter((l) => /structural warning|cave-in/i.test(l.text)).length,
      // The first water lies out of the base's sight: none of it explored at the start.
      waterSeen: (() => { const g = window.__game, f = g.gpu.fluidSnapshot, m = g.terrain.digMark; let n = 0; for (let k = 0; k < m.length; k++) if ((m[k] & (1 << 2)) && f[k * 4] > 0.5) n++; return n; })(),
      foundWater: window.__game.foundWater,
      gooRes: 'goo' in window.__game.resources,
    })),
    ...await page.evaluate(() => ({ gooHud: /goo/i.test(document.querySelector('.topbar').textContent), terrarium: /terrarium/i.test(document.body.textContent) })),
  };
  startup.goo = startup.gooRes || startup.gooHud;
  check(startup.warnings === 0, `the starting caves raise no structural warnings (${startup.warnings})`);
  check(startup.waterSeen === 0 && !startup.foundWater, `the first water lies out of sight of the start (${startup.waterSeen} water cells explored)`);
  check(!startup.goo && !startup.terrarium, 'no goo and no terrarium in the game or HUD');
  const docked = await sim(() => window.__game.bots.map((b) => b.state));
  check(docked.length === 1 && docked[0] === 'docked', `the shift starts with one drone, docked at the base (${docked.join(',')})`);

  // Tutorial: a checklist per step that ticks itself as you do things, then moves on. Do each
  // step for real (pan, zoom, hover, hotkeys, clicks) and watch it advance.
  const tut = async () => ({
    step: await sim(() => window.__game.tutorial.step),
    ...await page.evaluate(() => ({
    title: document.querySelector('.tutorial h4')?.textContent ?? '',
    items: document.querySelectorAll('.checklist li').length,
    ticked: document.querySelectorAll('.checklist li.done').length,
    pointers: Math.min(document.querySelectorAll('.tut-focus').length, document.querySelectorAll('.tut-lines line').length),
    })),
  });
  // A world position's place on the page: projected by the camera (in the worker), then mapped
  // onto the canvas.
  const toScreen = async (x, y, z) => {
    const n = await sim(([x, y, z]) => {
      const cam = window.__view.camera, e = cam.projectionMatrix.clone().multiply(cam.matrixWorldInverse).elements;
      const w = e[3] * x + e[7] * y + e[11] * z + e[15];
      return { nx: (e[0] * x + e[4] * y + e[8] * z + e[12]) / w, ny: (e[1] * x + e[5] * y + e[9] * z + e[13]) / w };
    }, [x, y, z]);
    return page.evaluate(({ nx, ny }) => {
      const r = document.querySelector('canvas').getBoundingClientRect();
      return { x: r.left + (nx * 0.5 + 0.5) * r.width, y: r.top + (-ny * 0.5 + 0.5) * r.height };
    }, n);
  };
  const tutorialLog = [];
  // Do the step's actions, check its items all ticked, then wait for it to move on by itself.
  // (The HUD redraws a few times a second, so give it a moment before reading it.)
  const doStep = async (act) => {
    await page.waitForTimeout(350);
    const before = await tut();
    await act();
    // Wait for the ticks to show; if the step already moved on, count what the game ticked.
    await page.waitForFunction((n) => document.querySelectorAll('.checklist li.done').length >= n, before.items, { timeout: 2000 }).catch(() => {});
    const shown = await tut();
    const ticked = shown.step === before.step ? shown.ticked : before.items;
    await waitSim((s) => window.__game.tutorial.step > s, before.step, { timeout: 8000 }).catch(() => {});
    const after = await tut();
    tutorialLog.push({ title: before.title, items: before.items, ticked, pointers: before.pointers, advanced: after.step === before.step + 1 });
  };
  const d0 = await sim(() => window.__game.layout.depot);
  await page.mouse.move(640, 420);
  await doStep(async () => {
    await page.keyboard.down('d'); await page.waitForTimeout(500); await page.keyboard.up('d');
    for (let n = 0; n < 3; n++) { await page.mouse.wheel(0, -300); await page.waitForTimeout(60); }
  });
  await sim((d) => window.__view.goto(d.x, d.y + 1), d0);
  await page.waitForTimeout(400);
  await doStep(async () => { await page.hover('.topbar .quota'); await page.waitForTimeout(300); });
  await doStep(async () => {
    for (const k of ['1', '3']) { await page.keyboard.press(k); await page.waitForTimeout(150); }
    await page.mouse.click(640, 420, { button: 'right' });
    await page.waitForTimeout(150);
  });
  await doStep(async () => {
    await page.getByRole('button', { name: 'Material' }).click();
    await page.waitForTimeout(200);
    await page.getByRole('button', { name: 'Granite' }).click();
    await page.getByRole('button', { name: 'Granite' }).click();
    await page.getByRole('button', { name: 'Normal' }).click();
  });
  // Objectives: no pointer lines and no way to skip.
  await page.waitForTimeout(400);
  const objectiveUi = await page.evaluate(() => ({
    title: document.querySelector('.tutorial h3')?.textContent,
    skips: [...document.querySelectorAll('.tutorial button')].filter((b) => /skip/i.test(b.textContent)).length,
    lines: document.querySelectorAll('.tut-lines line').length,
  }));
  check(/Objective 1/.test(objectiveUi.title) && objectiveUi.skips === 0 && objectiveUi.lines === 0, `objectives can't be skipped and draw no pointer lines (${objectiveUi.title})`);
  await sim((d) => window.__view.goto(d.x, d.y + 1), d0);
  await doStep(() => sim(() => {
    const g = window.__game, t = g.terrain, d = g.layout.depot;
    // Order a dig on the nearest copper ore in range, and pretend the drone has brought ore home.
    for (let r = 4; r < 44; r++) for (let j = Math.floor(d.y / __CELL) - r; j <= Math.floor(d.y / __CELL) + r; j++) for (const i of [Math.floor(d.x / __CELL) - r, Math.floor(d.x / __CELL) + r]) {
      const k = j * 512 + i;
      if (t.material[k] === 3 && t.density[k] > 0.5 && g.inDigRange((i + 0.5) * __CELL, (j + 0.5) * __CELL)) {
        g.designate((i + 0.5) * __CELL, (j + 0.5) * __CELL, 0.2, true);
        window.__copperOrder = { x: (i + 0.5) * __CELL, y: (j + 0.5) * __CELL };
        r = 99; break;
      }
    }
    g.oreDelivered = 5;
  }));
  // Withdraw that order again so it doesn't skew the mining checks below.
  await sim(() => { const o = window.__copperOrder; if (o) window.__game.designate(o.x, o.y, 0.3, false); });
  await doStep(() => sim(() => {
    const g = window.__game, d = g.layout.depot;
    g.resources.scrap += 8;
    g.deployFurnace();
    g.platesMade = 3;
  }));
  await doStep(async () => {
    await sim(() => { const g = window.__game; g.resources.plates = 4; g.resources.scrap = Math.max(6, g.resources.scrap); });
    await page.waitForTimeout(300);
    await page.keyboard.press('7');
  });
  await page.waitForTimeout(400);
  // After the depot, the water arc's objectives follow; this run skips them (the debug-level
  // checks cover hauling and pumping water).
  const waterArc = await page.evaluate(() => document.querySelector('.tutorial h4')?.textContent ?? '');
  await sim(() => window.__game.skipTutorial());
  await page.waitForTimeout(400);
  const tutorial = { steps: tutorialLog, waterArc, done: !(await page.evaluate(() => !!document.querySelector('.tutorial'))), depot: await sim(() => window.__game.depots.filter((p) => p.wing).length) };
  console.log('tutorial', JSON.stringify(tutorial));
  check(tutorial.steps.length === 7 && tutorial.steps.every((s) => s.items > 0 && s.ticked === s.items && s.advanced),
    `tutorial checklists tick as each action is done and move on by themselves (${tutorial.steps.map((s) => `${s.ticked}/${s.items}`).join(' ')})`);
  check(tutorial.steps.slice(1, 4).every((s) => s.pointers > 0), 'tutorial steps about the HUD highlight it and draw a line to it');
  check(tutorial.waterArc === 'Find water' && tutorial.done && tutorial.depot === 1, `after deploying the vehicle depot, the tutorial moves on to finding water (${tutorial.waterArc})`);
  // The base's upgrades unfold from its sides (once each), and drones route around them (or past
  // them when they must).
  const build = await sim(() => {
    const g = window.__game, d = g.layout.depot, t = g.terrain;
    const s = g.smelters[0], dep = g.depots.find((p) => p.wing);
    const log = g.log.length;
    g.resources.scrap += 20; g.resources.plates += 10;
    g.deployFurnace(); g.deployDepot();
    const again = g.smelters.length === 1 && g.depots.filter((p) => p.wing).length === 1 && g.log.slice(log).every((l) => /already out/.test(l.text));
    const wings = { furnace: +(s.x - d.x).toFixed(2), depot: +(dep.x - d.x).toFixed(2), ramps: !!dep.sides[0] && !!dep.sides[1], again, pads: g.padsAt(g.bases[0]) };
    const occupiedAlong = (path) => (path ?? []).filter((p) => g.buildingAt(p.x, p.y)).length;
    // From the floor left of the furnace (at the cavern's end) to over the stockpile racks right of
    // it: over the furnace.
    const around = g.route(s.x - 0.7, s.y + 0.3, s.x + 0.9, s.y + 1.3, 0.3);
    // Wall the smelter in with "building" cells up to the ceiling: now there is no way around.
    const saved = [];
    for (let j = Math.floor(s.y / __CELL); j < Math.floor(s.y / __CELL) + 14; j++) for (let i = Math.floor((s.x - 0.45) / __CELL); i <= Math.floor((s.x + 0.45) / __CELL); i++) { saved.push([j * 512 + i, t.occupied[j * 512 + i]]); t.occupied[j * 512 + i] = 1; }
    const past = g.route(s.x - 0.7, s.y + 0.3, s.x + 0.9, s.y + 1.3, 0.3);
    for (const [k2, v] of saved) t.occupied[k2] = v;
    return { wings, around: around ? { len: around.length, through: occupiedAlong(around) } : null, past: past ? { len: past.length, through: occupiedAlong(past) } : null };
  });
  console.log('buildings', JSON.stringify(build));
  check(build.wings.furnace < -1.5 && build.wings.depot > 1.5 && build.wings.ramps && build.wings.again && build.wings.pads === 1,
    `the furnace unfolds left of the base and the depot right (ramped at both ends, the left ramp in front of the base), once each; the base has one pad (${JSON.stringify(build.wings)})`);
  check(build.around && build.around.through === 0 && build.past && build.past.through > 0, 'drones route around buildings, and straight past them when there is no way around');

  // The base's own depot unfolded for the tutorial; the vehicle tests below build theirs in a
  // prepared room, one per base, so take it down again.
  await sim(() => {
    const g = window.__game, dep = g.depots.find((p) => p.wing);
    for (const c of dep.colliders) g.physics.removeCollider(c, true);
    g.depots = g.depots.filter((p) => p !== dep);
    g.entityVersion++;
  });

  // Dig orders outside the drones' range are refused.
  const range = await sim(() => {
    const g = window.__game;
    const c = g.digCenter;
    const count = () => g.terrain.digMark.reduce((n, v) => n + (v & 1), 0);
    const n0 = count();
    g.designate(c.x + g.digRadius + 2, c.y - 2, 0.7, true);
    return { added: count() - n0, warned: /out of drone range/i.test(g.log.at(-1).text) };
  });
  check(range.added === 0 && range.warned, 'dig orders beyond the range ring are refused');

  // Designate a strip of rock beside the base and let the drones work. Density is summed over
  // the strip's surroundings only: elsewhere, chunks streaming out turn into solid placeholders.
  await sim(() => {
    window.stripDensity = (g) => {
      const d = g.layout.depot;
      let s = 0;
      for (let y = d.y - 0.4; y < d.y + 1.8; y += __CELL) for (let x = d.x + 4.2; x < d.x + 8.6; x += __CELL) s += g.terrain.density[Math.floor(y / __CELL) * 512 + Math.floor(x / __CELL)];
      return s;
    };
  });
  const before = await sim(() => {
    const g = window.__game;
    const d = g.layout.depot;
    for (let x = 0; x < 2.4; x += 0.3) g.designate(d.x + 5.2 + x, d.y + 0.6, 0.7, true);
    // Snapshot the rock around the strip that is NOT ordered dug: lasers must leave it alone.
    const t = g.terrain;
    window.__untouched = [];
    for (let y = d.y - 0.6; y < d.y + 2.0; y += __CELL) for (let x = d.x + 4.0; x < d.x + 8.8; x += __CELL) {
      const k = Math.floor(y / __CELL) * 512 + Math.floor(x / __CELL);
      if (t.density[k] > 0.5 && !(t.digMark[k] & 1)) window.__untouched.push([k, t.density[k]]);
    }
    return { density: stripDensity(g), resources: { ...g.resources } };
  });
  // An order sealed inside solid rock is flagged unreachable; the strip beside the base is not.
  await sim(() => {
    const g = window.__game, d = g.layout.depot;
    for (let f = 0; f <= 1; f += 0.1) g.designate(d.x - 6.5 + f * 1.5, d.y - 5 - f, 0.7, true);
  });
  await fastForward(4);
  const marks = () => sim(() => {
    const g = window.__game, d = g.layout.depot, m = g.terrain.digMark;
    const out = { strip: 0, stripReach: 0, sealed: 0, sealedReach: 0 };
    for (let k = 0; k < m.length; k++) {
      if (!(m[k] & 1)) continue;
      const x = (k % 512 + 0.5) * __CELL, key = x > d.x ? 'strip' : 'sealed';
      out[key]++;
      if (m[k] & 2) out[key + 'Reach']++;
    }
    return out;
  });
  const m0 = await marks();
  check(m0.strip > 0 && m0.stripReach === m0.strip && m0.sealed > 0 && m0.sealedReach === 0,
    `dig orders flagged reachable vs unreachable (${m0.stripReach}/${m0.strip} reachable beside the base, ${m0.sealedReach}/${m0.sealed} sealed in rock)`);
  const launched = await sim(() => window.__game.bots.filter((b) => b.state !== 'docked').length);
  check(launched > 0, `drones launched from the base for the dig orders (${launched} airborne)`);
  // Batteries: a drone running low abandons its job, flies home, and recharges on its pad.
  const battery = await sim(async () => {
    const g = window.__game;
    const b = g.bots.find((o) => o.state !== 'docked');
    if (!b) return null;
    b.battery = 24.9;
    for (let n = 0; n < 15; n++) g.update(1 / 30);
    const heading = b.state;
    for (let n = 0; n < 30 * 20 && b.state !== 'docked'; n++) { g.update(1 / 30); if (n % 10 === 0) await new Promise((r) => setTimeout(r, 20)); }
    const landed = b.battery;
    for (let n = 0; n < 30 * 2; n++) g.update(1 / 30);
    return { heading, docked: b.state, landed, charged: b.battery, log: g.log.some((l) => /low on battery/.test(l.text)) };
  });
  console.log('battery', JSON.stringify(battery));
  check(battery && battery.heading === 'toDepot' && battery.docked === 'docked' && battery.charged > battery.landed + 20 && battery.log,
    `a low-battery drone flies home and recharges (${battery?.landed.toFixed(0)}% → ${battery?.charged.toFixed(0)}%)`);
  // The base keeps one drone, so give it as long as it needs (up to 150s).
  let m1 = await marks(), dug = 0;
  for (; m1.stripReach > 0 && dug < 150; dug += 10) {
    await fastForward(10); m1 = await marks();
  }
  check(m1.stripReach === 0, `drones finished every reachable dig order (${m1.stripReach} left, ${dug}s)`);
  const after = await sim(() => {
    const g = window.__game;
    return {
      density: stripDensity(g),
      resources: g.resources,
      cargo: g.bots.reduce((s, b) => s + Object.values(b.cargo).reduce((a, n) => a + n, 0), 0),
      states: g.bots.map((b) => b.state),
    };
  });
  console.log('after dig', JSON.stringify(after));
  check(after.density < before.density - 15, `bots excavated terrain (Δdensity ${(before.density - after.density).toFixed(1)})`);
  const eroded = await sim(() => window.__untouched.filter(([k, d0]) => { const d = window.__game.terrain.density[k]; return d > 0.01 && d < d0 - 1e-4; }).length);
  check(eroded === 0, `mining lasers only cut rock that is ordered dug (${eroded} unordered cells nicked)`);
  check(after.cargo + after.resources.ore + after.resources.scrap > before.resources.ore + before.resources.scrap, 'mining yielded cargo or resources');
  await shot('2-digging');

  // Hollow out the rock under a slab to provoke a cave-in and falling rigidbodies: build a block
  // of soft dirt beside the base and cut two holes side by side, leaving an over-long ceiling.
  await sim(() => {
    const g = window.__game, d = g.layout.depot, t = g.terrain, x = d.x + 9.5, y = d.y - 4;
    const ci = Math.floor(x / __CELL), cj = Math.floor(y / __CELL);
    for (let j = cj - 8; j <= cj + 12; j++) for (let i = ci - 14; i <= ci + 14; i++) { t.density[j * 512 + i] = 1; t.material[j * 512 + i] = 1; }
    t.markDirty(ci - 15, cj - 9, ci + 15, cj + 13, false);
    t.carve(x - 1, y, 1.4, 3);
    t.carve(x + 1, y, 1.4, 3);
  });
  await fastForward(3.5);
  const warning = await sim(() => {
    const g = window.__game;
    return {
      pending: g.pendingCollapses.length,
      cracking: g.terrain.digMark.filter((v) => v >> 8).length,
      debris: g.debris.length,
      log: g.log.slice(-10).map((l) => l.text),
    };
  });
  console.log('after undermining', JSON.stringify(warning));
  check(warning.pending > 0 && warning.cracking > 0 && warning.log.some((l) => /cave-in warning/i.test(l)),
    `undermined rock cracks with a warning (${warning.cracking} cells)`);
  // The HUD re-renders a few times a second; give the banner a moment to appear.
  await page.waitForFunction(() => document.querySelectorAll('.alerts button').length > 0, null, { timeout: 2000 }).catch(() => {});
  const alerts = await page.evaluate(() => ({ banner: document.querySelectorAll('.alerts button').length, tags: document.querySelectorAll('.bubble.collapse').length }));
  check(alerts.banner > 0 && alerts.tags > 0, `cave-in warnings shown as an alert banner and countdown tags (${alerts.banner} / ${alerts.tags})`);
  await shot('3-cracking');
  await fastForward(16);
  const cave = await sim(() => {
    const g = window.__game;
    return { debris: g.debris.length, log: g.log.slice(-10).map((l) => l.text) };
  });
  check(cave.debris > 0 || cave.log.some((l) => /came loose/i.test(l)), 'unbraced rock collapsed when the warning ran out');
  await shot('3-cavein');
  // Settled rubble re-triggers structural checks, so collapses can chain; they must converge.
  let remaining = -1;
  for (let n = 0; n < 45 && remaining !== 0; n++) {
    await fastForward(2);
    remaining = await sim(() => window.__game.debris.length + window.__game.pendingCollapses.length);
  }
  check(remaining === 0, `collapse chain converged and rubble merged back into terrain (${remaining} bodies/warnings left)`);

  // A strut placed during the warning saves the ceiling. Hollow out a room in soft rock whose
  // roof spans too far, then brace the middle as soon as it starts cracking.
  const braced = await sim(async () => {
    const g = window.__game, d = g.layout.depot;
    // In terrain metres (T world units each: see MODEL_SCALE in config.ts), as the rock's spans are.
    const T = __CELL / 0.25, cx = d.x + 4.5 * T, cy = d.y - 2.2 * T, t = g.terrain;
    // Soft dirt all round it, whatever the world put there.
    const ci = Math.floor(cx / __CELL), cj = Math.floor(cy / __CELL);
    for (let j = cj - 3; j <= cj + 7; j++) for (let i = ci - 12; i <= ci + 12; i++) { const k = j * 512 + i; t.density[k] = 1; t.material[k] = 1; }
    t.markDirty(ci - 13, cj - 4, ci + 13, cj + 8);
    for (let x = -1.6; x <= 1.6; x += 0.2) for (let y = 0; y <= 0.8; y += 0.2) g.terrain.carve(cx + x * T, cy + y * T, 0.3 * T, 4);
    for (let n = 0; n < 30 && !g.pendingCollapses.length; n++) g.update(1 / 30);
    const warned = g.pendingCollapses.length;
    g.resources.scrap += 2;
    g.placeStrut(cx, cy + 0.3 * T);
    for (let n = 0; n < 30 * 8; n++) { g.update(1 / 30); if (n % 10 === 0) await new Promise((r) => setTimeout(r, 30)); }
    return { warned, pending: g.pendingCollapses.length, debris: g.debris.length, log: g.log.slice(-12).map((l) => l.text) };
  });
  console.log('braced', JSON.stringify(braced));
  check(braced.warned > 0 && braced.pending === 0 && braced.debris === 0 && braced.log.some((l) => /cracking has stopped/i.test(l)),
    'a strut placed during the warning stopped the cave-in');

  // A ceiling just under its safe span gets an early structural warning. Build a dirt block below
  // the base, clear of the cavern's struts, and hollow out a room just narrower than dirt's span under it.
  const strain = await sim(async () => {
    const g = window.__game, d = g.layout.depot, t = g.terrain, W = 128 * 4;
    const T = __CELL / 0.25, S = (n) => Math.round(n / T);
    const ci = Math.floor((d.x + 5.5 * T) / __CELL), cj = Math.floor((d.y - 3 * T) / __CELL);
    for (let j = cj - 2; j <= cj + 5; j++) for (let i = ci - S(8); i <= ci + S(8); i++) {
      const open = j >= cj && j <= cj + 1 && i >= ci - S(4) && i <= ci + S(3);
      t.density[j * W + i] = open ? 0 : 1;
      t.material[j * W + i] = open ? 0 : 1;
    }
    t.markDirty(ci - S(8) - 1, cj - 3, ci + S(8) + 1, cj + 6);
    for (let n = 0; n < 60; n++) { g.update(1 / 30); if (n % 10 === 0) await new Promise((r) => setTimeout(r, 30)); }
    const stress = (t.digMark[(cj + 2) * W + ci] >> 3) & 31;
    return { unstable: g.unstable.map((u) => Math.round(u.ratio * 100)), stress, pending: g.pendingCollapses.length, warned: g.log.some((l) => /structural warning/i.test(l.text)) };
  });
  console.log('strain', JSON.stringify(strain));
  check(strain.warned && strain.unstable.length > 0 && strain.stress >= 24 && strain.pending === 0,
    `near-collapse ceiling flagged before it fails (stress ${strain.stress}/31, ${strain.unstable.join(',')}%)`);
  await sim(() => { window.__game.overlay = 3; });
  await shot('3b-integrity');
  await sim(() => { window.__game.overlay = 0; });

  // Fog of war: the base is explored, deep rock is not.
  const fog = await sim(() => {
    const g = window.__game, d = g.layout.depot, m = g.terrain.digMark, W = 512;
    const at = (x, y) => m[Math.floor(y / __CELL) * W + Math.floor(x / __CELL)] & 4;
    return { base: !!at(d.x, d.y + 0.5), deep: !!at(d.x, d.y - 30) };
  });
  check(fog.base && !fog.deep, 'fog of war: the base is explored and deep rock is not');

  // Chunk streaming: carve a hole far from the base, fly away so its chunk is saved and unloaded,
  // then come back and check the hole is still there.
  const away = await sim(async () => {
    const g = window.__game, d = g.layout.depot;
    const x = d.x - 40, y = d.y - 60;
    window.__view.goto(x, y);
    for (let n = 0; n < 60; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    const id = Math.floor(y / (32 * __CELL)) * 16 + Math.floor(x / (32 * __CELL));
    const loadedFar = g.chunks.isLoaded(id);
    g.terrain.carve(x, y, 0.8, 3);
    const sum = () => { let s = 0; const i0 = (id % 16) * 32, j0 = Math.floor(id / 16) * 32; for (let j = j0; j < j0 + 32; j++) for (let i = i0; i < i0 + 32; i++) s += g.terrain.density[j * 512 + i]; return s; };
    const carved = sum();
    window.__view.goto(d.x, d.y + 1);
    for (let n = 0; n < 150; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    const unloaded = !g.chunks.isLoaded(id), placeholder = sum();
    window.__view.goto(x, y);
    for (let n = 0; n < 60; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    const restored = sum();
    window.__view.goto(d.x, d.y + 1);
    for (let n = 0; n < 20; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    return { loadedFar, carved, unloaded, placeholder, restored, resident: g.chunks.resident.size };
  });
  console.log('streaming', JSON.stringify(away));
  check(away.loadedFar && away.unloaded && away.placeholder === 1024 && Math.abs(away.restored - away.carved) < 1e-3 && away.carved < 1020,
    `far chunk streamed in, saved on unload and restored with the player's changes (${away.resident} resident)`);

  // Struts follow the rock: build a dirt chamber 2m tall with a strut in it, then dig under it.
  // In steps: the game's side runs in its worker (sharing state through window.__t there), and the
  // confirmation question is checked and answered on the page.
  const telescope = await sim(async () => {
    const g = window.__game, d = g.layout.depot, t = g.terrain, W = 512;
    const run = async (s) => { for (let n = 0; n < s * 30; n++) { g.update(1 / 30); if (n % 10 === 0) await new Promise((r) => setTimeout(r, 20)); } };
    const ci = Math.floor((d.x + 6) / __CELL), cj = Math.floor((d.y + 2) / __CELL);
    const set = (i, j, open) => { t.density[j * W + i] = open ? 0 : 1; t.material[j * W + i] = open ? 0 : 1; t.digMark[j * W + i] &= 4; };
    for (let j = cj - 30; j <= cj + 12; j++) for (let i = ci - 6; i <= ci + 6; i++) set(i, j, j >= cj && j < cj + 8 && Math.abs(i - ci) <= 4);
    t.markDirty(ci - 7, cj - 31, ci + 7, cj + 13, false);
    g.resources.scrap += 2;
    const n0 = g.struts.length;
    g.placeStrut((ci + 0.5) * __CELL, (cj + 3) * __CELL);
    const s = g.struts[n0];
    const placed = s ? s.j1 - s.j0 + 1 : 0;
    // Dig 1m out from under the bottom plate: the strut stretches down to the new floor.
    for (let j = cj - 4; j < cj; j++) for (let i = ci - 1; i <= ci + 1; i++) set(i, j, true);
    t.markDirty(ci - 2, cj - 5, ci + 2, cj);
    await run(0.5);
    const stretched = s.j1 - s.j0 + 1, brokenAfterStretch = s.broken;
    // Order a dig another 2m down: that would take it past 4m, so it warns and asks first.
    const order = () => { for (let y = (cj - 5) * __CELL; y > (cj - 12) * __CELL; y -= 0.2) g.designate((ci + 0.5) * __CELL, y, 0.3, true); };
    // (The log keeps the last 40 entries, so compare entry ids rather than its length.)
    const lastId = g.log.at(-1)?.id ?? 0;
    g.tool = 'dig';
    order();
    const warned = g.log.some((l) => l.id > lastId && /undermine a strut/i.test(l.text));
    const atRisk = s.atRisk;
    window.__t = { ci, cj, s, set, run, order };
    return { placed, stretched, brokenAfterStretch, warned, atRisk };
  });
  await page.waitForTimeout(350);
  telescope.asked = await page.evaluate(() => !!document.querySelector('.confirm'));
  // The question sits by the held dig orders, not at a fixed spot on screen.
  const held = await sim(() => { const c = window.__game.strutConfirm; window.__view.goto(c.x, c.y + 1); return { x: c.x, y: c.y }; });
  await page.waitForTimeout(400);
  const heldAt = await toScreen(held.x, held.y, 0);
  telescope.anchored = await page.evaluate(({ x, y }) => {
    const box = document.querySelector('.confirm')?.getBoundingClientRect();
    return !!box && x >= box.left - 20 && x <= box.right + 20 && Math.min(Math.abs(y - box.top), Math.abs(y - box.bottom)) < 60;
  }, heldAt);
  telescope.held = await sim(() => {
    const g = window.__game, d = g.layout.depot, { ci, cj } = window.__t;
    window.__view.goto(d.x, d.y + 1);
    return !g.exposedTargets({ x: (ci + 0.5) * __CELL, y: (cj - 5) * __CELL }, g.bots[0]).some((k) => Math.abs((k % 512) - ci) <= 6);
  });
  // Cancel: the orders around the strut go and it is safe again.
  await page.evaluate(() => document.querySelector('.confirm button:last-child').click());
  await page.waitForTimeout(100);
  Object.assign(telescope, await sim(async () => {
    const g = window.__game, t = g.terrain, W = 512, { ci, cj, s, set, run, order } = window.__t;
    const marksLeft = (() => { let n = 0; for (let j = cj - 12; j < cj; j++) n += t.digMark[j * W + ci] & 1; return n; })();
    const safe = !s.atRisk && !g.strutConfirm;
    // Order it again and dig anyway.
    order();
    g.resolveStrutConfirm(true);
    // Dig it for real: the strut gives up and stops supporting anything.
    for (let j = cj - 12; j < cj - 4; j++) for (let i = ci - 1; i <= ci + 1; i++) set(i, j, true);
    t.markDirty(ci - 2, cj - 13, ci + 2, cj - 4);
    await run(0.5);
    return { marksLeft, safe, broken: s.broken, bitsCleared: t.strut[(cj + 2) * W + ci] === 0 };
  }));
  await page.waitForTimeout(300);
  telescope.tag = await page.evaluate(() => !!document.querySelector('.bubble.strut.broken'));
  await sim(() => { const { ci, cj } = window.__t; window.__game.designate((ci + 0.5) * __CELL, (cj - 8) * __CELL, 3, false); delete window.__t; });
  console.log('telescope', JSON.stringify(telescope));
  check(telescope.placed === 8 && telescope.stretched === 12 && !telescope.brokenAfterStretch, `a strut stretches when the floor under it is dug out (${telescope.placed} → ${telescope.stretched} cells)`);
  check(telescope.warned && telescope.atRisk && telescope.asked && telescope.held, 'a dig order that would undermine a strut is held and asks for confirmation');
  check(telescope.anchored, 'the confirmation is pinned beside the dig orders in question');
  check(telescope.marksLeft === 0 && telescope.safe, 'cancelling from the confirmation clears the digs around the strut');
  check(telescope.broken && telescope.bitsCleared && telescope.tag, 'a strut dug out past its limit stops supporting and is flagged');

  // The Scrap tool takes a strut down for 1 scrap back.
  const scrapped = await sim(() => {
    const g = window.__game, s = g.struts.find((o) => !o.broken);
    const n = g.struts.length, scrap = g.resources.scrap;
    g.tool = 'scrap';
    g.useTool((s.i + 0.5) * __CELL, (s.j0 + s.j1 + 1) * __CELL / 2, false);
    g.tool = 'dig';
    return { removed: n - g.struts.length, refund: g.resources.scrap - scrap, bits: g.terrain.strut[((s.j0 + s.j1) >> 1) * 512 + s.i] };
  });
  check(scrapped.removed === 1 && scrapped.refund === 1 && scrapped.bits === 0, 'Scrap tool removes a strut and refunds 1 scrap');

  // Struts are limited in height: the shaft above the base is far too tall to brace.
  const tall = await sim(() => {
    const g = window.__game, d = g.layout.depot;
    const before = g.struts.length;
    g.resources.scrap += 2;
    const site = g.strutSite(d.x, d.y + 6);
    g.placeStrut(d.x, d.y + 6);
    return { error: site.error ?? '', span: (site.j1 - site.j0 + 1) * __CELL, placed: g.struts.length - before };
  });
  check(/too tall/i.test(tall.error) && tall.placed === 0, `struts refuse gaps over their height limit (${tall.span}m gap: "${tall.error}")`);

  // Plain cursor: the default tool, and hovering things describes them.
  const project = toScreen;
  const hover = async (x, y, z) => {
    const p = await project(x, y, z);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(400);
    return page.evaluate(() => { const el = document.querySelector('.inspector'); return el.style.display === 'block' ? el.textContent : ''; });
  };
  await sim(() => { window.__game.tool = 'select'; });
  const base = await sim(() => window.__game.layout.depot);
  // The default cursor is plain: hovering shows nothing. The Info tool (I) describes things.
  const plain = await hover(base.x, base.y + 0.45, -0.775);
  await page.keyboard.press('i');
  const tool0 = await sim(() => window.__game.tool);
  const hoverBase = await hover(base.x, base.y + 0.45, -0.775);
  // Just under the floor, clear of the toolbar along the bottom of the screen.
  const hoverRock = await hover(base.x, base.y - 0.7, 0);
  const icons = await page.evaluate(() => [...document.querySelectorAll('.tools button, .layers > button')].every((b) => b.querySelector('svg')));
  console.log('hover', JSON.stringify({ tool0, hoverBase, hoverRock }));
  check(plain === '' && tool0 === 'info' && /Base/.test(hoverBase) && /drones docked/.test(hoverBase) && /dig|Cannot be dug/i.test(hoverRock), 'the plain cursor is plain; the Info tool describes what it hovers (the base, the rock)');
  check(icons, 'every tool and layer button has an icon');

  // Smelters craft in batches: ore in, plate out; the Info card shows a progress ring and recipe.
  const craft = await sim(async () => {
    const g = window.__game, s = g.smelters[0];
    // Start from an idle smelter: one partway through a batch would finish it first.
    s.crafting = false; s.smeltTimer = 0;
    g.resources.ore += 2;
    const plates0 = g.platesMade;
    for (let n = 0; n < 30; n++) g.update(1 / 30);
    const mid = { crafting: s.crafting, f: s.smeltTimer / 2.5 };
    for (let n = 0; n < 60; n++) g.update(1 / 30);
    return { mid, made: g.platesMade - plates0, x: s.x, y: s.y };
  });
  const smelterCard = await sim(async ({ x, y }) => {
    window.__game.resources.ore += 1;
    for (let n = 0; n < 20; n++) window.__game.update(1 / 30);
    window.__view.goto(x, y + 0.5);
    return null;
  }, craft);
  await page.waitForTimeout(400);
  const card2 = await hover(craft.x - 0.1, craft.y + 0.4, -1.25 * 0.45);
  const cardHtml = await page.evaluate(() => document.querySelector('.inspector').innerHTML);
  check(craft.mid.crafting && craft.mid.f > 0.2 && craft.made >= 1, `smelter takes ore and makes plates in batches (${craft.made} made)`);
  check(/Furnace/.test(card2) && /class="ring"/.test(cardHtml) && /class="recipe"/.test(cardHtml) && /\/min/.test(card2),
    'the smelter Info card shows job progress and its recipe');
  await sim(() => { const d = window.__game.layout.depot; window.__view.goto(d.x, d.y + 1); });
  await sim(() => { window.__game.tool = 'dig'; });
  await hover(base.x + 3.5, base.y + 1.2, 0);
  await shot('8-dig-cursor');

  // Level digs down to the lowest open cell in the brush where it was first clicked, and no lower,
  // however far the drag then wanders.
  const level = await sim(() => {
    const g = window.__game, d = g.layout.depot, t = g.terrain;
    const marks = () => new Set([...g.marked]);
    // A two-cell bump on the cavern floor: Level clicked on it takes it down to the floor beside it.
    const x = d.x + 3.5, bi = Math.floor(x / __CELL), bump = [];
    let fj = Math.round(d.y / __CELL) - 4;
    while (!t.isOpen(bi, fj) || !t.isOpen(bi - 1, fj)) fj++;
    const floorRow = g.levelRow(x, fj * __CELL + 0.3), y = fj * __CELL + 0.3;
    for (let i = bi - 1; i <= bi; i++) for (let j = fj; j < fj + 2; j++) { if (t.stamp(i, j, 1)) bump.push(j * 512 + i); }
    t.markDirty(bi - 1, fj, bi, fj + 1);
    const before = marks();
    const row = g.levelRow(x, y);
    g.tool = 'level';
    g.useTool(x, y, false); g.useTool(x + 0.3, y - 0.5, true);
    const locked = g.levelLock;
    g.toolUp(x + 0.3);
    const added = [...marks()].filter((k) => !before.has(k));
    for (const k of added) g.designate(((k % 512) + 0.5) * __CELL, (Math.floor(k / 512) + 0.5) * __CELL, 0.1, false);
    g.tool = 'select';
    t.clearCells(bump);
    return { bump: bump.length, row, floorRow, locked, lockAfter: g.levelLock, added: added.length, below: added.filter((k) => Math.floor(k / 512) < row).length, open: t.isOpen(Math.floor(x / __CELL), row) };
  });
  check(level.row === level.floorRow && level.locked === level.row && level.lockAfter === null && level.added >= level.bump && level.bump > 0 && level.below === 0,
    `Level digs no lower than the lowest ground in its brush (row ${level.row}, floor ${level.floorRow}; ${level.below} of ${level.added} orders below it)`);

  // Resource icons in the top bar, and cost cards on priced buttons.
  const resIcons = await page.evaluate(() => document.querySelectorAll('.topbar .res svg').length);
  await page.getByRole('button', { name: /Drone/ }).hover();
  await page.waitForTimeout(250);
  const card = await page.evaluate(() => { const c = document.querySelector('.cost-card'); return c ? { bar: c.querySelector('.cost-bar').textContent, icons: c.querySelectorAll('.cost-bar svg').length } : null; });
  await page.mouse.move(640, 300);
  check(resIcons === 8 && card && /3/.test(card.bar) && card.icons === 1, `resources have icons, and building cards lead with their cost (${card?.bar})`);

  // Right-click drops back to the plain cursor; Esc opens the main menu from any tool and pauses;
  // Settings can switch alerts off.
  await page.keyboard.press('1');
  await page.mouse.click(640, 300, { button: 'right' });
  const rightClick = await sim(() => window.__game.tool);
  await page.keyboard.press('3');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const t0 = await sim(() => window.__game.time);
  await page.waitForTimeout(500);
  const paused = { menu: await page.evaluate(() => !!document.querySelector('.modal.menu')), frozen: await sim((t0) => window.__game.time === t0 && window.__game.paused, t0) };
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByLabel(/Invalid actions and hints/).uncheck();
  await page.waitForTimeout(100);
  const silenced = await sim(() => {
    const g = window.__game, last = g.log.at(-1)?.id;
    g.placeStrut(0.5, 0.5);
    return { hints: g.alerts.hints, logged: g.log.at(-1)?.id !== last };
  });
  silenced.saved = await page.evaluate(() => JSON.parse(localStorage.getItem('clankworks-settings')).alerts.hints);
  await page.getByLabel(/Invalid actions and hints/).check();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const resumed = { menu: await page.evaluate(() => !!document.querySelector('.modal')), paused: await sim(() => window.__game.paused) };
  check(rightClick === 'select', `right-click returns to the plain cursor (${rightClick})`);
  check(paused.menu && paused.frozen, 'Esc opens the main menu from a building tool and pauses the game');
  check(silenced.hints === false && !silenced.logged && silenced.saved === false && !resumed.menu && !resumed.paused, 'Settings switch an alert category off (and Esc backs out of the dialogs)');

  // The main boiler: it boils its water off making power, research takes time, and dry, the base
  // runs on the core's trickle, so research (and every other powered machine) slows.
  const power = await sim(async () => {
    const g = window.__game, b = g.boiler, paused = g.paused;
    g.paused = true;
    const step = (s) => { for (let n = 0; n < s * 30; n++) g.update(1 / 30); };
    g.fillBoilerWith(1e3);
    const full = b.water;
    g.resources.plates += 6;
    const started = g.research('bellows'), second = g.research('girder1');
    step(5);
    const used = full - b.water, demand = b.demand, ratioFull = b.ratio, p1 = g.researching.progress;
    b.water = 0;
    step(5);
    const p2 = g.researching.progress - p1, ratioDry = b.ratio, outputDry = b.output;
    const warned = g.log.some((l) => /run dry/.test(l.text));
    g.fillBoilerWith(1e3);
    step(30);
    g.paused = paused;
    return { started, second, used, demand, ratioFull, p1, p2, ratioDry, outputDry, warned, done: g.researched.has('bellows') && !g.researching };
  });
  console.log('power', JSON.stringify(power));
  check(power.used > 0 && power.demand >= 12 && power.ratioFull === 1, `the boiler boils its water off making power (${power.demand.toFixed(0)} kW asked, ${(power.used * 125).toFixed(0)} L used in 5s)`);
  check(power.started && !power.second && Math.abs(power.p1 - 5 / 30) < 0.02 && power.done, `research takes time, one project at a time (${(power.p1 * 100).toFixed(0)}% after 5s of 30)`);
  check(power.ratioDry < 1 && power.outputDry <= 5.01 && power.p2 < power.p1 * 0.7 && power.warned,
    `dry, the boiler gives only the core's trickle and research slows (${(power.ratioDry * 100).toFixed(0)}% power, ${(power.p2 * 100).toFixed(1)}% research in 5s)`);

  // Expansion: ores by distance, research, smelting every ore, and outposts.
  const expand = await sim(async () => {
    const g = window.__game, d = g.layout.depot, t = g.terrain;
    const far = (m) => g.layout.deposits.filter((p) => p.mat === m).map((p) => Math.hypot(p.x - d.x, p.y - d.y));
    const iron = far(8), ti = far(9);
    // Research: faster lasers; titanium can't be cut until Arc lasers.
    const boost0 = g.laserBoost;
    g.resources.plates += 8; g.researchNow('laser1');
    const boost1 = g.laserBoost, cut1 = g.canCutTitanium;
    // Arc lasers is in the second ring, sealed until the water tank (its gate) is researched.
    g.resources.ironBars += 6;
    const sealed = !g.researchNow('laser2');
    g.resources.plates += 4; g.researchNow('tank'); g.researchNow('laser2');
    const cut2 = g.canCutTitanium;
    // Smelting: the free smelter picks whichever ore is most plentiful, so clear out the copper
    // the drones have been bringing in, and any batch it's partway through.
    g.resources.ore = 0; g.resources.tiOre = 0;
    for (const sm of g.smelters) { sm.crafting = false; sm.smeltTimer = 0; }
    g.resources.ironOre += 3;
    const bars0 = g.resources.ironBars;
    for (let n = 0; n < 30 * 6; n++) g.update(1 / 30);
    const bars = g.resources.ironBars - bars0;
    // Outposts: too close to the base, then on a prepared flat site 22m out.
    g.resources.plates += 10; g.resources.ironBars += 8;
    const near = g.outpostSite(d.x + 1.5, d.y + 1.5).error ?? 'ok';
    const ox = d.x + 22, oy = d.y;
    window.__view.goto(ox, oy + 1);
    for (let n = 0; n < 40; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    const ci = Math.floor(ox / __CELL), cj = Math.floor(oy / __CELL);
    for (let j = cj - 3; j <= cj + 10; j++) for (let i = ci - 8; i <= ci + 8; i++) { const k = j * 512 + i; const open = j >= cj && j < cj + 8; t.density[k] = open ? 0 : 1; t.material[k] = open ? 0 : 2; }
    t.markDirty(ci - 9, cj - 4, ci + 9, cj + 11, false);
    const cap0 = g.droneCapacity;
    const site = g.outpostSite(ox, oy + 0.5).error ?? 'ok';
    // Outposts need the Field outposts gate, which waits for a steady water supply.
    const locked = g.waterSupplied;
    g.placeOutpost(ox, oy + 0.5);
    const lockedBases = g.bases.length;
    g.resources.plates += 6; g.resources.ironBars += 4;
    const early = g.researchNow('outposts');
    g.waterPumped = 4;
    const gated = g.researchNow('outposts');
    g.placeOutpost(ox, oy + 0.5);
    const out = { locked, lockedBases, early, gated, sealed, bases: g.bases.length, cap: g.droneCapacity - cap0, range: g.inDigRange(ox + 6, oy), rangeBefore: Math.hypot(6 + 22, 0) };
    window.__view.goto(d.x, d.y + 1);
    for (let n = 0; n < 20; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    return { iron: [Math.min(...iron), iron.length], ti: [Math.min(...ti), ti.length], boost0, boost1, cut1, cut2, bars, near, site, ...out };
  });
  console.log('expansion', JSON.stringify(expand));
  check(expand.iron[0] <= 11 && expand.ti[0] >= 28 && expand.ti[1] >= 5, `higher-tier ore lies further out (nearest iron ${expand.iron[0].toFixed(0)}m, nearest titanium ${expand.ti[0].toFixed(0)}m)`);
  check(expand.boost0 === 1 && expand.boost1 === 1.5 && !expand.cut1 && expand.cut2, 'research upgrades the lasers, and Arc lasers unlock titanium');
  check(expand.bars >= 1, `the smelter turns iron ore into iron bars (${expand.bars} made)`);
  check(expand.sealed, 'the second ring of research is sealed until its gate, the water tank, is researched');
  check(!expand.locked && expand.lockedBases === 1 && !expand.early && expand.gated, 'outposts need Field outposts, which waits until the boiler has a steady water supply');
  check(/too close/i.test(expand.near) && expand.site === 'ok' && expand.bases === 2 && expand.cap === 2 && expand.range,
    'outposts are refused near a base, and add pads and dig range where there is room');

  // Girders, a vehicle depot and its vehicle, in a prepared room under the base: a floor with a
  // pit (bridged by a girder) and a copper face at the far end.
  const room = await sim(async () => {
    const g = window.__game, d = g.layout.depot, t = g.terrain;
    const ox = d.x + 4, oy = d.y - 4;
    window.__view.goto(ox, oy + 1);
    for (let n = 0; n < 30; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    const ci = Math.floor(ox / __CELL), cj = Math.floor(oy / __CELL), c = (i) => (i + 0.5) * __CELL;
    // Cell counts sized to the vehicle and depot (see MODEL_SCALE in config.ts).
    const S = (n) => Math.round((n * 0.25) / __CELL);
    for (let j = cj - S(4); j <= cj + S(10); j++) for (let i = ci - S(14); i <= ci + S(34); i++) {
      const k = j * 512 + i;
      const open = (j >= cj && j < cj + S(8) && i >= ci - S(12) && i <= ci + S(12)) || (j >= cj - S(3) && j < cj && i >= ci + S(-6) && i <= ci + S(-3));
      const copper = j >= cj && j < cj + S(5) && i >= ci + S(8) && i <= ci + S(12);
      t.density[k] = open && !copper ? 0 : 1; t.material[k] = copper ? 3 : open ? 0 : 2;
      t.strut[k] = 0; t.occupied[k] = 0;
    }
    // Earlier tests' struts may stand here; the room replaces them.
    g.struts = g.struts.filter((s) => s.i < ci - S(14) || s.i > ci + S(34) || s.j1 < cj - S(4) || s.j0 > cj + S(10));
    // A pocket out of every base's range, to try a depot in.
    const pj = cj - 40;
    for (let j = pj - 1; j <= pj + 6; j++) for (let i = ci - 5; i <= ci + 5; i++) { const k = j * 512 + i, open = j >= pj && j < pj + 6 && Math.abs(i - ci) < 5; t.density[k] = open ? 0 : 1; t.material[k] = open ? 0 : 2; }
    t.markDirty(ci - S(14) - 1, pj - 2, ci + S(34) + 1, cj + S(10) + 1, false);
    g.reveal(ox, oy + 1, 6);
    g.update(1 / 30);
    g.entityVersion++;
    g.resources.plates += 30; g.resources.scrap += 10;
    const pitOpen = !!g.route(c(ci), c(cj + 2), c(ci + S(-4)), c(cj - S(3) + 0.5), 0.3);
    const air = g.girderSite(c(ci), c(cj + 4), c(ci + 3)).error ?? 'ok';
    const long = g.girderSite(c(ci - S(12)), c(cj + 4), c(ci + S(12)));
    const plates0 = g.resources.plates;
    g.placeGirder(c(ci + S(-6)), c(cj - 1), c(ci + 2));
    const gd = g.girders.at(-1);
    const girder = { span: [gd.i0 - ci, gd.i1 - ci, gd.j - cj], paid: plates0 - g.resources.plates, floor: t.isFloor(ci + S(-6) + 1, cj - 1), pitShut: !g.route(c(ci), c(cj + 2), c(ci + S(-4)), c(cj - S(3) + 0.5), 0.3), pit: [S(-6), S(-3)] };
    g.resources.plates += 8; g.researchNow('girder1');
    const noRange = g.depotSite(c(ci), c(pj + 1)).error ?? 'ok';
    g.placeDepot(c(ci + S(-6)), c(cj + 1));
    const second = g.depotSite(c(ci + S(4)), c(cj + 1)).error ?? 'ok';
    g.buildVehicle(); g.buildVehicle(); g.finishDepotJobs();
    for (let n = 0; n < 30; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 15)); }
    const v = g.vehicles[0];
    return { ci, cj, pitOpen, air, longLen: (long.i1 - long.i0 + 1) * 0.25, girder, max: g.girderMax, noRange, second, depots: g.depots.length, vehicles: g.vehicles.length, driving: g.driving === v, y0: v.body.translation().y, floor: cj * __CELL };
  });
  console.log('room', JSON.stringify(room));
  check(/each end/i.test(room.air) && room.longLen === 4 && room.girder.span.join() === `${room.girder.pit.join()},-1` && room.girder.paid === 1 && room.girder.floor,
    `girders need both ends held, stop at 4m and at rock (dragged ${room.longLen}m), cost a plate a metre and make a floor`);
  check(room.pitOpen && room.girder.pitShut, 'drones can\'t fly through a girder');
  check(room.max === 6, 'research lengthens girders');
  check(/dig range/.test(room.noRange) && /already has/.test(room.second) && room.depots === 1, 'one vehicle depot per base, within its dig range');
  check(room.vehicles === 1 && room.driving && Math.abs(room.y0 - room.floor - 0.41) < 0.08, `the depot builds one vehicle at a time, which sits on its raised floor (${(room.y0 - room.floor).toFixed(2)}m up) and is driven`);
  // Paused around the key presses too, so the vehicle drives for exactly `seconds`.
  const drive = async (keys, seconds) => {
    await hold(true);
    for (const k of keys) await page.keyboard.down(k);
    await fastForward(seconds);
    for (const k of keys) await page.keyboard.up(k);
    await hold(false);
  };
  const vstate = () => sim(() => { const g = window.__game, v = g.vehicles[0], p = v.body.translation(); return { x: p.x, y: p.y, a: v.body.rotation(), bucket: { ...v.bucket }, ore: g.resources.ore }; });
  // Off the depot's ramp, over the girder and up to the copper face (pressed against a face for long,
  // the wheels start to climb it).
  await drive(['d'], 1.8);
  const across = await vstate();
  // Aiming up cuts a ramp even at a crawl: tap forward with the drill running and the vehicle
  // climbs. Then level the drill again.
  await drive(['w'], 1.2);
  const aim = await sim(() => window.__game.vehicles[0].drillAngle);
  const face = await vstate();
  // Space toggles the drill: it keeps running after the key comes up.
  await page.keyboard.press(' ');
  const drillOn = await sim(() => window.__game.drive.drill);
  for (let n = 0; n < 16; n++) { await drive(['d'], 0.25); await fastForward(0.35); }
  const ramp = await vstate();
  await shot('9-ramp');
  // Keep going up it: the slope holds at the aim rather than steepening. The drill cuts at so many
  // cells a second, so it crawls up at that pace; the models are bigger than the cells (see
  // MODEL_SCALE in config.ts), so give it that much longer to climb as far against them.
  await drive(['d'], 3 * (0.25 / __CELL));
  const climbed = await vstate();
  console.log('ramp', JSON.stringify({ aim, face, ramp, climbed }));
  check(drillOn, 'Space switches the drill on and it stays on');
  check(Math.abs(aim - 0.45) < 0.01, `the drill aims at most ${aim.toFixed(2)} rad up`);
  check(ramp.y - face.y > 0.05 && ramp.x > face.x && ramp.a > 0.3 && ramp.a < 0.6, `aimed up, creeping forward cuts a ramp it starts up (tilted ${ramp.a.toFixed(2)})`);
  check(climbed.y - face.y > 0.3 && climbed.a > 0.3 && climbed.a < 0.6, `driving on, it climbs the ramp at a steady slope (${(climbed.y - face.y).toFixed(2)}m up, tilted ${climbed.a.toFixed(2)})`);
  await drive(['s'], 0.375);
  // Drilling level off the top of the ramp: sample the tilt throughout, so a vehicle still easing
  // off the slope isn't mistaken for one rearing over.
  await page.keyboard.down('d');
  let maxTilt = 0;
  for (let n = 0; n < 15; n++) { await fastForward(0.2); maxTilt = Math.max(maxTilt, Math.abs((await vstate()).a)); }
  await page.keyboard.up('d');
  const drilled = await vstate();
  await shot('8-vehicle');
  // A full bucket switches the drill off; so does Space.
  const fullOff = await sim(() => !window.__game.vehicles[0].fullWarned || !window.__game.drive.drill);
  if (await sim(() => window.__game.drive.drill)) await page.keyboard.press(' ');
  await drive(['a'], 4);
  await fastForward(4);
  const home = await vstate();
  console.log('drive', JSON.stringify({ across, drilled, home }));
  check(across.x > (room.ci + room.girder.pit[1] + 1) * __CELL + 0.4 && Math.abs(across.y - room.floor - 0.26) < 0.1, 'the vehicle drives across the girder over the pit');
  check((drilled.bucket[3] ?? 0) > 2 && maxTilt < 0.7, `the drill cuts copper into the bucket (${(drilled.bucket[3] ?? 0).toFixed(1)} cells) without the vehicle rearing over (tilted at most ${maxTilt.toFixed(2)})`);
  await page.keyboard.press(' ');
  const toggled = await sim(() => window.__game.drive.drill);
  await page.keyboard.press(' ');
  check(fullOff && toggled && await sim(() => !window.__game.drive.drill), 'Space switches the drill off again, as does a full bucket');
  check(Object.keys(home.bucket).length === 0 && home.ore - drilled.ore > 2, `parking at the depot empties the bucket into the stockpile (+${(home.ore - drilled.ore).toFixed(1)} ore)`);
  const pickup = await sim(async () => {
    const g = window.__game, t = g.terrain, d = g.layout.depot, v = g.vehicles[0];
    const ci = Math.floor((d.x + 4) / __CELL), cj = Math.floor((d.y - 4) / __CELL);
    // A shaft up from the room until it opens into the base cavern, wide enough that the base's
    // one drone doesn't get wedged in it.
    const S = (n) => Math.round((n * 0.25) / __CELL), di0 = -S(2.5), di1 = S(5) + di0 - 1;
    // Cut all the way up to the cavern's floor, through whatever earlier tests left on the way.
    const top = Math.floor(d.y / __CELL);
    let j = cj + S(8);
    for (; j < top; j++) for (let i = ci + di0; i <= ci + di1; i++) { const k = j * 512 + i; t.density[k] = 0; t.material[k] = 0; t.strut[k] = 0; }
    t.markDirty(ci + di0 - 1, cj + S(8) - 1, ci + di1 + 1, j + 1);
    for (let n = 0; n < 10; n++) g.update(1 / 30);
    return { shaft: [cj + S(8), j], shaftX: (ci + 0.5) * __CELL, depotRow: Math.floor(d.y / __CELL), pathTop: !!g.route(d.x, d.y + 1.5, (ci + 0.5) * __CELL, (j + 1) * __CELL, 0.3) };
  });
  // Away from the depot (or parking there would unload it), with the bucket under the shaft:
  // driven there rather than for a set time.
  await hold(true);
  await page.keyboard.down('d');
  for (let n = 0; n < 50 && await sim((x) => { const g = window.__game; return g.bucketPos(g.vehicles[0]).x < x || g.vehicles[0].turn; }, pickup.shaftX - 0.05); n++) await fastForward(0.1);
  await page.keyboard.up('d');
  await hold(false);
  await fastForward(1);
  const delivered0 = await sim(() => { const g = window.__game; g.vehicles[0].bucket = { 3: 10, 1: 6 }; return g.oreDelivered; });
  await page.keyboard.press('p');
  const asked = await sim(() => window.__game.vehicles[0].pickup);
  let fetched = null;
  for (let n = 0; n < 15 && !fetched; n++) {
    await fastForward(2);
    fetched = await sim(() => { const g = window.__game, v = g.vehicles[0]; return v.pickup || Object.keys(v.bucket).length ? null : { ore: g.resources.ore, busy: g.bots.filter((b) => b.state === 'toDepot' || b.state === 'loading').length }; });
  }
  await fastForward(6);
  const delivered = (await sim(() => window.__game.oreDelivered)) - delivered0;
  const bots = await sim(() => { const g = window.__game, v = g.vehicles[0], q = g.bucketPos(v); return { v: [v.body.translation().x, v.body.translation().y], bucket: v.bucket, bots: g.bots.filter((b) => !b.dead).map((b) => [b.state, b.pickup, +b.body.translation().x.toFixed(1), +b.body.translation().y.toFixed(1)]), route: !!g.route(g.layout.depot.x, g.layout.depot.y + 1.5, q.x, q.y, 0.45) }; });
  console.log('pickup', JSON.stringify({ ...pickup, asked, fetched, delivered, ...bots }));
  check(asked && fetched && delivered > 8, `P calls drones to empty the bucket and carry it home (${delivered.toFixed(1)} ore delivered)`);
  const wrecked = await sim(async () => {
    const g = window.__game, v = g.vehicles[0], t = g.terrain;
    const solid = () => { let n = 0; for (let k = 0; k < t.density.length; k++) if (t.density[k] > 0.5) n++; return n; };
    v.bucket = { 1: 5 };
    const s0 = solid();
    g.dumpBucket();
    const locked = Object.keys(v.bucket).length > 0;
    g.researched.add('tipper');
    g.dumpBucket();
    const dumped = { locked, empty: Object.keys(v.bucket).length === 0, cells: solid() - s0 };
    v.bucket = { 1: 4, 3: 3 };
    const p = v.body.translation(), plates = g.resources.plates, s1 = solid();
    g.tool = 'scrap'; g.scrapAt(p.x, p.y);
    const scrapped = { refund: g.resources.plates - plates, vehicles: g.vehicles.length, driving: g.driving, spilled: solid() - s1 };
    const gd = g.girders.at(-1), pl = g.resources.plates;
    g.scrapAt((gd.i0 + 0.5) * __CELL, (gd.j + 0.5) * __CELL);
    const girderBack = { left: g.girders.length, refund: g.resources.plates - pl };
    g.tool = 'select';
    window.__view.goto(g.layout.depot.x, g.layout.depot.y + 1);
    for (let n = 0; n < 20; n++) { g.update(1 / 30); await new Promise((r) => setTimeout(r, 20)); }
    return { dumped, scrapped, girderBack };
  });
  console.log('scrap', JSON.stringify(wrecked));
  check(wrecked.dumped.locked && wrecked.dumped.empty && wrecked.dumped.cells === 5, 'the bin only tips out on the spot (E) once the Tipping bin is researched');
  check(wrecked.scrapped.refund === 8 && wrecked.scrapped.vehicles === 0 && wrecked.scrapped.driving === null && wrecked.scrapped.spilled === 7,
    'scrapping a vehicle refunds its full cost and spills its bucket');
  check(wrecked.girderBack.left === 0 && wrecked.girderBack.refund === 0, 'girders can be scrapped (half of a 1-plate girder rounds to nothing)');

  // Real input path: toolbar button, canvas click, and hotkeys.
  const ui = await sim(() => {
    const g = window.__game;
    g.resources.scrap += 10; g.resources.plates += 3;
    g.tool = 'dig';
    const d = g.layout.depot;
    // In front of the stockpile racks: the tests never dig there.
    return { at: { x: d.x - 2.0, y: d.y + 1.2 }, struts: g.struts.length, bots: g.bots.length };
  });
  Object.assign(ui, await toScreen(ui.at.x, ui.at.y, 0));
  await page.getByRole('button', { name: /Strut/ }).click();
  await page.mouse.click(ui.x, ui.y);
  await page.keyboard.press('b');
  await page.waitForTimeout(300);
  const uiAfter = await sim(() => ({ struts: window.__game.struts.length, bots: window.__game.bots.length, tool: window.__game.tool }));
  check(uiAfter.tool === 'strut' && uiAfter.struts === ui.struts + 1, `toolbar + canvas click placed a strut (${ui.struts} → ${uiAfter.struts})`);
  check(uiAfter.bots === ui.bots + 1, 'B hotkey built a new drone');
  await fastForward(1);
  await shot('4-ui');

  await sim(() => { window.__game.overlay = 1; });
  await shot('5-heat');
  await sim(() => { window.__game.overlay = 2; });
  await shot('6-oxygen');
  // Material layer with a clickable key: hiding a material clears its bit.
  await sim(() => { window.__game.overlay = 4; });
  await page.waitForTimeout(400);
  const key = await page.evaluate(() => [...document.querySelectorAll('.legend button')].map((b) => b.textContent));
  await page.getByRole('button', { name: 'Granite' }).click();
  const mask = await sim(() => window.__game.materialMask);
  check(key.length === 9 && ((mask >> 2) & 1) === 0 && ((mask >> 1) & 1) === 1, `material layer key lists ${key.length} materials and toggles them (mask ${mask.toString(2)})`);
  await shot('7-materials');
  await page.getByRole('button', { name: 'Granite' }).click();
  await sim(() => { window.__game.overlay = 0; });
} catch (e) {
  check(false, `exception: ${e.message}`);
}

const serious = errors.filter((e) => !/Failed to load resource/.test(e));
check(serious.length === 0, `no console errors (${serious.length})`);
for (const e of [...new Set(serious)].slice(0, 10)) console.log('  ' + e.slice(0, 400));
await browser.close();
await server?.close();
process.exit(failed ? 1 : 0);
