import { useEffect, useRef, useState } from 'react';

/** Where loading has got to: building the world, starting the GPU, compiling every model's shaders. */
export type LoadStage = 'boot' | 'gpu' | 'compile' | 'done';

/** Where each stage starts on the gauge; compiling reports its own progress across its span. */
const START: Record<LoadStage, number> = { boot: 0, gpu: 0.15, compile: 0.3, done: 1 };
const LINES: Record<LoadStage, string[]> = {
  boot: ['Surveying the strata…', 'Seeding ore veins…', 'Flooding the aquifers…', 'Hiding Carl…'],
  gpu: ['Lighting the quantum boiler…', 'Bleeding the steam lines…'],
  compile: ['Riveting the smelter…', 'Winding the drones…', 'Greasing the tricone…', 'Calibrating the nixie tubes…', 'Polishing the brass…', 'Bribing the foreman…'],
  done: ['Pressure nominal. Shift starting.'],
};

/** A cog's outline as an SVG path: `teeth` teeth round radius r (tips at r + depth). */
function cog(teeth: number, r: number, depth: number) {
  const pts: string[] = [];
  for (let k = 0; k < teeth; k++) {
    const a = (k / teeth) * Math.PI * 2, w = Math.PI / teeth;
    for (const [da, rr] of [[-w * 0.5, r], [-w * 0.3, r + depth], [w * 0.3, r + depth], [w * 0.5, r]] as const) {
      pts.push(`${(Math.cos(a + da) * rr).toFixed(2)} ${(Math.sin(a + da) * rr).toFixed(2)}`);
    }
  }
  return `M${pts.join(' L')} Z`;
}

function Cog({ teeth, r, depth, hub, className }: { teeth: number; r: number; depth: number; hub: number; className: string }) {
  const s = r + depth;
  return (
    <div className={`loading-cog ${className}`}>
      <svg viewBox={`${-s} ${-s} ${s * 2} ${s * 2}`} aria-hidden="true">
        <path className="cog" d={cog(teeth, r, depth)} />
        <circle className="hub" r={hub} />
      </svg>
    </div>
  );
}

/**
 * The loading screen, in the game's electro-steampunk dress: a riveted iron plate with the brass
 * nameplate, a pressure gauge whose needle climbs as loading goes on, a pair of turning cogs and a
 * glass tube filling with glowing copper. `progress` (0-1) is how far through its stage it is,
 * where a stage can tell. Fades out once the stage is 'done'.
 *
 * Building shaders ties up the main thread for up to half a second at a time, so everything that
 * moves continuously (the cogs, the needle's quiver, the tube's shimmer) is a CSS transform
 * animation on its own element, which the browser's compositor keeps running regardless.
 */
export function Loading({ stage, progress: within = 0 }: { stage: LoadStage; progress?: number }) {
  const [shown, setShown] = useState(0);
  const [line, setLine] = useState(0);
  const [gone, setGone] = useState(false);
  const target = useRef(0);
  const next = stage === 'boot' ? 'gpu' : stage === 'gpu' ? 'compile' : 'done';
  // Within a stage: its own progress if it reports any, else a slow creep most of the way on.
  target.current = stage === 'done' ? 1 : START[stage] + (START[next] - START[stage]) * (stage === 'compile' ? within * 0.95 : 0.8);
  useEffect(() => {
    const id = setInterval(() => setShown((p) => (target.current >= 1 ? 1 : p + (target.current - p) * 0.15)), 50);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    setLine(0);
    const id = setInterval(() => setLine((n) => n + 1), 1400);
    return () => clearInterval(id);
  }, [stage]);
  useEffect(() => {
    if (stage !== 'done') return;
    const id = setTimeout(() => setGone(true), 700);
    return () => clearTimeout(id);
  }, [stage]);
  if (gone) return null;
  const lines = LINES[stage];
  return (
    <div className={`loading${stage === 'done' ? ' out' : ''}`} role="progressbar" aria-valuenow={Math.round(shown * 100)} aria-label="Loading">
      <div className="loading-plate">
        {[0, 1, 2, 3].map((n) => <i key={n} className={`rivet r${n}`} />)}
        <div className="loading-name">CLANKWORKS<span>Rustbucket Logistics</span></div>
        <div className="loading-works">
          <div className="loading-cogs">
            <Cog className="big" teeth={14} r={30} depth={7} hub={8} />
            <Cog className="small" teeth={9} r={18} depth={6} hub={5} />
          </div>
          <div className="loading-gauge">
            <svg viewBox="-60 -60 120 120" aria-hidden="true">
              <circle className="bezel" r="56" />
              <circle className="face" r="48" />
              <path className="redline" d={arc(40, 72, 120)} />
              {Array.from({ length: 25 }, (_, k) => {
                const a = (-120 + k * 10 - 90) * (Math.PI / 180), long = k % 4 === 0;
                return <line key={k} className="tick" x1={Math.cos(a) * (long ? 34 : 38)} y1={Math.sin(a) * (long ? 34 : 38)} x2={Math.cos(a) * 43} y2={Math.sin(a) * 43} />;
              })}
              <text className="psi" y="22">PSI</text>
            </svg>
            <div className="needle" style={{ transform: `rotate(${-120 + shown * 240}deg)` }}><i /></div>
            <b className="cap" />
          </div>
        </div>
        <div className="loading-tube"><div style={{ transform: `scaleX(${shown})` }} /><i /></div>
        <div className="loading-line">{lines[line % lines.length]}</div>
      </div>
    </div>
  );
}

/** An SVG arc on radius r between two gauge angles (degrees, 0 at the top, clockwise). */
function arc(r: number, from: number, to: number) {
  const p = (d: number) => { const a = (d - 90) * (Math.PI / 180); return `${(Math.cos(a) * r).toFixed(2)} ${(Math.sin(a) * r).toFixed(2)}`; };
  return `M${p(from)} A${r} ${r} 0 0 1 ${p(to)}`;
}
