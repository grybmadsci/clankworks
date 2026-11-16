// Synthesized scrapbot chirps. The AudioContext is created lazily on the first user gesture.
let ctx: AudioContext | null = null;

/** The sounds the game can play, by name, for sending them from the worker to the page. */
export type Sound = 'chirp' | 'rumble' | 'creak' | 'alarm';
/**
 * Where sounds go instead of playing here. The game runs in a worker, which has no AudioContext,
 * so it hands each sound to the page (see playSound) to play.
 */
let remote: ((sound: Sound, args: number[]) => void) | null = null;
export function setSoundRemote(send: typeof remote) { remote = send; }

let master: GainNode | null = null;
let volume = 0.8;

/** Everything plays through one master gain, set from the settings (0..1). */
export function setVolume(v: number) {
  volume = Math.min(1, Math.max(0, v));
  if (master) master.gain.value = volume;
}

function out() {
  return master!;
}

export function unlockAudio() {
  if (!ctx) {
    ctx = new AudioContext();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') void ctx.resume();
}

/** A short warbling robot chirp; `mood` shifts pitch (positive = cheerful, negative = panic). */
export function chirp(mood = 0, notes = 3) {
  if (remote) return remote('chirp', [mood, notes]);
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const gain = ctx.createGain();
  gain.gain.value = 0.0001;
  gain.connect(out());
  const osc = ctx.createOscillator();
  osc.type = mood < 0 ? 'sawtooth' : 'square';
  osc.connect(gain);
  const base = 520 + mood * 160 + Math.random() * 120;
  for (let n = 0; n < notes; n++) {
    const t = now + n * 0.07;
    osc.frequency.setValueAtTime(base * (1 + (Math.random() - 0.3) * 0.6), t);
    osc.frequency.exponentialRampToValueAtTime(base * (mood < 0 ? 0.6 : 1.5), t + 0.06);
  }
  gain.gain.exponentialRampToValueAtTime(0.05, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + notes * 0.07 + 0.05);
  osc.start(now);
  osc.stop(now + notes * 0.07 + 0.1);
}

/** Low thump for cave-ins and the drill. */
export function rumble(strength = 1) {
  if (remote) return remote('rumble', [strength]);
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(70, now);
  osc.frequency.exponentialRampToValueAtTime(28, now + 0.6);
  gain.gain.setValueAtTime(Math.min(0.25, 0.08 * strength), now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.8);
  osc.connect(gain).connect(out());
  osc.start(now);
  osc.stop(now + 0.85);
}

/** Groaning rock: a detuned low sawtooth bending downward, for cracking ceilings. */
export function creak(strength = 1) {
  if (remote) return remote('creak', [strength]);
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const len = 0.35 + Math.random() * 0.4;
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  osc.type = 'sawtooth';
  const f = 90 + Math.random() * 70;
  osc.frequency.setValueAtTime(f, now);
  osc.frequency.linearRampToValueAtTime(f * (0.7 + Math.random() * 0.2), now + len);
  filter.type = 'bandpass';
  filter.frequency.value = 380;
  filter.Q.value = 3;
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(Math.min(0.12, 0.04 * strength), now + 0.05);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + len);
  osc.connect(filter).connect(gain).connect(out());
  osc.start(now);
  osc.stop(now + len + 0.05);
}

/** Two-tone klaxon for a new cave-in warning. */
export function alarm() {
  if (remote) return remote('alarm', []);
  if (!ctx || ctx.state !== 'running') return;
  const now = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  for (let n = 0; n < 4; n++) osc.frequency.setValueAtTime(n % 2 ? 520 : 690, now + n * 0.18);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.05, now + 0.02);
  gain.gain.setValueAtTime(0.05, now + 0.68);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.75);
  osc.connect(gain).connect(out());
  osc.start(now);
  osc.stop(now + 0.8);
}

/** Play a sound the worker sent over (see setSoundRemote). */
export function playSound(sound: Sound, args: number[]) {
  ({ chirp, rumble, creak, alarm } as Record<Sound, (...a: number[]) => void>)[sound](...args);
}
