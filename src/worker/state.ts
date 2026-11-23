import * as THREE from 'three/webgpu';
import { CELL, Z_ACTORS, Z_LANE } from '../config';
import { TUTORIAL } from '../game/defs';
import { FACE, SIGHT } from '../game/base';
import { bucketTotal, type Depot, type Game } from '../game/Game';
import { inspect, type Inspection } from '../game/inspect';
import { programError } from '../game/program';
import { BOILER, CONDITIONS, RAMP, TECHS, type TechCondition, TURN_STYLES, designParts, researchTime, showroomRows } from '../game/tech';
import { view } from '../render/Scene';
import type { HudState, Ndc } from './protocol';

const v = new THREE.Vector3();
/** Where a world position lands on screen, in normalised device coordinates. */
function ndc(x: number, y: number, z: number): Ndc {
  if (!view.camera) return { nx: 0, ny: 0 };
  v.set(x, y, z).project(view.camera);
  return { nx: v.x, ny: v.y };
}

/** The breadboard's view of the program open on it (Game.programming). */
function programState(game: Game): HudState['program'] {
  const d = game.depots.find((o) => o.id === game.programming);
  if (!d) return null;
  const v = game.vehicleOf(d), fit = v ? { drill: v.design.drill !== 'none', tank: v.design.cargo === 'tank' } : { drill: d.design.drill !== 'none', tank: d.design.cargo === 'tank' };
  return {
    depotId: d.id, program: d.program, fit,
    error: programError(d.program, fit, new Set(game.beacons.map((b) => b.id))),
    vehicle: v ? { name: v.name, running: v.auto.running, chip: v.auto.chip, resume: v.auto.resume, driven: v.auto.driven || game.driving === v && v.auto.running, halted: v.auto.halted } : null,
  };
}

/** The Info tool's card, refreshed ten times a second rather than every frame. */
let inspected: Inspection | null = null, inspectAt = 0;
function inspection(game: Game, now: number) {
  const ray = view.ray;
  if (game.tool !== 'info' || game.paused || !ray || !view.cursor) return (inspected = null);
  if (now < inspectAt) return inspected;
  inspectAt = now + 100;
  inspected = inspect(game, (z) => {
    const t = (z - ray.origin.z) / ray.direction.z;
    return { x: ray.origin.x + ray.direction.x * t, y: ray.origin.y + ray.direction.y * t };
  });
  if (inspected) game.tutorialNote(`saw:${inspected.kind}`);
  return inspected;
}

/**
 * The showroom's tags (level 'vehicles'): over each vehicle its bin, drill, engine and bay; at
 * the left end of each tier, its chassis (see Game's showroom setup). In the
 * turn demo (level 'turns'), each vehicle's way of turning round, and each tier's wheelbase.
 */
function showroomTags(game: Game): HudState['tags'] {
  const g = game.layout.gallery;
  if (!g) return [];
  if (game.level === 'turns') {
    return [
      ...g.floors.map((y, t) => ({ id: `tier${t}`, title: t ? 'Long wheelbase' : 'Short wheelbase', text: '', bad: false, ...ndc(g.wall - 0.4, y + 0.6, Z_LANE) })),
      ...game.vehicles.map((v) => {
        const p = v.body.translation(), s = TURN_STYLES[v.turnStyle];
        return { id: `v${v.id}`, title: s.name, text: `${s.blurb} · ${s.whole ? 'whole vehicle' : 'moves parts'} · ${s.time}s`, bad: false, ...ndc(p.x, p.y + 1.15, Z_LANE) };
      }),
    ];
  }
  if (game.level !== 'vehicles') return [];
  const rows = showroomRows();
  const tiers = g.floors.map((y, t) => ({ id: `tier${t}`, title: rows[t].title, text: '', bad: false, ...ndc(g.wall - 0.4, y + 0.6, Z_LANE) }));
  return [...tiers, ...game.vehicles.map((v) => {
    const p = v.body.translation(), parts = designParts(v.design);
    const text = [parts.cargo.name, parts.drill.name, parts.engine.name, ...(v.design.droneBay ? ['Drone bay'] : [])].join(' · ');
    return { id: `v${v.id}`, title: v.name, text, bad: false, ...ndc(p.x, p.y + 1.05, Z_LANE) };
  })];
}

/** The design panel's view of a depot: what it has out, whether that's parked there to refit, and its job. */
function designerState(game: Game, depot: Depot): NonNullable<HudState['designer']> {
  const out = game.vehicleOf(depot), parked = game.parkedAt(depot);
  return {
    depotId: depot.id, design: { ...depot.design }, out: out?.name ?? null, nextName: game.nextVehicleName,
    refit: parked ? { name: parked.name, design: { ...parked.design }, unloading: bucketTotal(parked) > 0.01 || parked.water > 0.01 } : null,
    job: depot.job && { kind: depot.job.kind, name: depot.job.name ?? game.nextVehicleName, progress: depot.job.progress },
    recoverable: !!out && !parked && !depot.job && !game.recovery,
  };
}

/** Everything the HUD shows, as plain data for the page (see HudState). */
export function hudState(game: Game, now: number): HudState {
  const step = TUTORIAL[game.tutorial.step];
  const d = game.driving, bay = d && d.design.droneBay ? game.bayDrone(d) : null;
  const designing = game.depots.find((p) => p.id === game.designing);
  const drag = game.tool === 'girder' || game.tool === 'ramp' ? game.girderDrag : null;
  const girder = drag && game.tool === 'girder' ? game.girderSite(drag.x0, drag.y0, drag.x1) : null;
  const ramp = drag && game.tool === 'ramp' ? game.rampSite(drag.x0, drag.y0, drag.x1) : null;
  const deg = (a: number) => Math.round(Math.abs(a) * 180 / Math.PI);
  return {
    time: game.time,
    resources: { ...game.resources },
    drones: { alive: game.bots.filter((b) => !b.dead).length, capacity: game.droneCapacity },
    platesMade: game.platesMade,
    quota: game.quota,
    hitboxes: game.showHitboxes,
    directDeposit: game.directDeposit,
    fillBoiler: game.fillBoiler,
    boiler: { water: game.boiler.water, capacity: BOILER.capacity, litres: BOILER.litres, demand: game.boiler.demand, output: game.boiler.output, maxOutput: BOILER.maxOutput, ratio: game.boiler.ratio, inflow: game.boilerInflow },
    intro: { phase: game.intro.phase, offset: game.intro.offset },
    tool: game.tool,
    overlay: game.overlay,
    materialMask: game.materialMask,
    paused: game.paused,
    alerts: { ...game.alerts },
    log: game.log.slice(-8).map((l) => ({ id: l.id, kind: l.kind, text: l.text })),
    collapses: game.pendingCollapses.map((p) => ({ id: p.id, x: p.x, y: p.y, left: Math.max(0, p.due - game.time), ...ndc(p.x, p.y, 0) })),
    driving: d && {
      id: d.id, name: d.name, depotId: d.depotId, bucket: { ...d.bucket }, load: bucketTotal(d), cap: game.bucketCap(d), pickup: d.pickup,
      pickupDrones: game.bots.filter((b) => !b.dead && b.pickup === d.id).length, drill: game.drive.drill,
      bay: d.design.droneBay ? { drone: bay?.name ?? null, aboard: bay?.state === 'docked' } : null,
      winch: { state: d.winch.anchor ? 'hooked' : d.winch.aim ? 'aim' : 'off', len: d.winch.len, anchor: d.winch.anchor?.kind ?? null },
      auto: d.auto.running, hasDrill: d.design.drill !== 'none', canTip: d.design.cargo !== 'tank' && game.researched.has('tipper'),
      tank: d.design.cargo === 'tank' ? {
        water: d.water, cap: d.stats.tank, litres: BOILER.litres,
        hose: d.hose.down ? (d.hose.port && d.hose.port.rate !== 0 ? 'down' : 'lowering') : d.hose.len > 0.02 ? 'reeling' : 'up',
      } : null,
    },
    bucketSize: game.bucketSize,
    designer: designing ? designerState(game, designing) : null,
    strutConfirm: game.strutConfirm && ndc(game.strutConfirm.x, game.strutConfirm.y, 0),
    tutorial: {
      step: game.tutorial.step, checked: [...game.tutorial.checked], doneAt: game.tutorial.doneAt,
      progress: step ? step.items.map((item) => item.progress?.(game) ?? null) : [],
    },
    researched: [...game.researched],
    conditions: (Object.keys(CONDITIONS) as TechCondition[]).filter((c) => game.techCondition(c)),
    researching: game.researching && { ...game.researching, time: researchTime(TECHS.find((t) => t.id === game.researching!.id)!) },
    strutCost: game.strutCost,
    girderMax: game.girderMax,
    girder: girder ? { length: (girder.i1 - girder.i0 + 1) * CELL, cost: girder.cost, error: girder.error }
      : ramp && {
        length: ramp.len, cost: ramp.cost, error: ramp.error, title: 'ramp',
        note: `Lowers ${ramp.rest.down < 0 ? `${deg(ramp.rest.down)}° down` : 'flat'}, raises ${deg(ramp.rest.up)}° up`
          + (Math.max(-ramp.rest.down, ramp.rest.up) > RAMP.steep + 0.01 ? ` · steeper than ${deg(RAMP.steep)}°: a loaded vehicle may not climb it` : ''),
      },
    inspect: inspection(game, now),
    line: game.serviceDrag && {
      kind: game.serviceDrag.kind, length: game.serviceDrag.length, cost: game.serviceDrag.cost,
      // Only once it's been dragged out: a press alone has nothing to say yet.
      error: game.serviceDrag.length >= CELL ? game.serviceDrag.error ?? undefined : undefined,
      to: game.serviceDrag.b.port?.owner ?? game.serviceDrag.a.port?.owner,
    },
    beacons: game.beacons.map((b) => ({ id: b.id, n: b.n, ...ndc(b.x, b.y + 0.7, -0.95) })),
    program: programState(game),
    boilerAlarm: (() => {
      const alarm = game.boilerAlarm, d = game.layout.depot;
      return alarm && { alarm, percent: (game.boiler.water / BOILER.capacity) * 100, ...ndc(d.x + SIGHT.x, d.y + SIGHT.y + SIGHT.h / 2 + SIGHT.f, Z_ACTORS) };
    })(),
    scanHint: (() => { const w = game.scanHint; return w && { ...w, ...ndc(w.x, w.y, 0) }; })(),
    bubbles: game.bubbles.map((b) => ({ id: b.id, text: b.text, ttl: b.ttl, ...ndc(b.x, b.y + 0.45, Z_ACTORS) })),
    wings: { furnace: game.smelters.length > 0, depot: game.depots.some((p) => p.wing) },
    voice: game.voice && game.intro.phase === 'done' ? {
      id: game.voice.id, text: game.voice.text, mood: game.voice.mood,
      shown: Math.ceil(game.voice.text.length * Math.min(1, (game.time - game.voice.at) / (game.voice.talkUntil - game.voice.at))),
      ...ndc(game.layout.depot.x + FACE.x, game.layout.depot.y + FACE.top, Z_ACTORS),
    } : null,
    koi: game.intro.phase === 'done' ? {
      x: game.layout.depot.x + FACE.x, y: game.layout.depot.y + FACE.top,
      talk: game.koiTalk && { text: game.koiTalk.lines[game.koiTalk.n].text, n: game.koiTalk.n, of: game.koiTalk.lines.length },
      offer: game.koiOffer && { id: game.koiOffer.id, text: game.koiOffer.text },
      ...ndc(game.layout.depot.x + FACE.x, game.layout.depot.y + FACE.top, Z_ACTORS),
    } : null,
    tags: showroomTags(game),
    struts: game.alerts.strut ? game.struts.filter((s) => s.broken || s.atRisk)
      .map((s) => ({ id: s.id, broken: s.broken, ...ndc((s.i + 0.5) * CELL, ((s.j0 + s.j1 + 1) / 2) * CELL, 0) })) : [],
    unstable: game.alerts.structural ? game.unstable.map((u) => ({ key: u.key, ratio: u.ratio, ...ndc(u.x, u.y, 0) })) : [],
  };
}
