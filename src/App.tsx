import { useEffect, useRef, useState } from 'react';
import { Hud } from './ui/Hud';
import { Loading } from './ui/Loading';
import { sim, startSim } from './ui/sim';
import type { LoadStage } from './worker/protocol';

declare global {
  interface Window { __ready?: boolean }
}

/**
 * The page: a canvas the game worker draws on (see ui/sim), the loading screen while it starts,
 * and the HUD once it's running. The game itself never runs on this thread.
 */
export function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [stage, setStage] = useState<LoadStage>('boot');
  const [compiled, setCompiled] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current || !canvas.current) return;
    started.current = true;
    if (!navigator.gpu) { setError('This game needs WebGPU (compute shaders). Try a recent Chrome or Edge.'); return; }
    if (!('transferControlToOffscreen' in canvas.current)) { setError('This game needs OffscreenCanvas. Try a recent Chrome or Edge.'); return; }
    startSim(canvas.current, (s, progress) => {
      setStage(s);
      if (progress !== undefined) setCompiled(progress);
    }, setError);
  }, []);

  // The HUD needs the worker's first state; it comes with the first drawn frame.
  const [hasState, setHasState] = useState(false);
  useEffect(() => {
    if (stage !== 'done' || hasState) return;
    const id = setInterval(() => { if (sim.state) setHasState(true); }, 16);
    return () => clearInterval(id);
  }, [stage, hasState]);
  const loaded = stage === 'done' && hasState;
  // Ready once the HUD is up too (a parent's effects run after its children's), so its key
  // handlers are listening by then.
  useEffect(() => { if (loaded) window.__ready = true; }, [loaded]);

  if (error) return <div className="splash error">{error}</div>;
  return (
    <>
      <canvas ref={canvas} className="view" />
      {loaded && <Hud />}
      <Loading stage={loaded ? 'done' : stage === 'done' ? 'compile' : stage} progress={stage === 'done' ? 1 : compiled} />
    </>
  );
}
