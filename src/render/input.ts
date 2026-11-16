import type { InputMsg } from '../worker/protocol';

/**
 * Pointer and keyboard input, forwarded by the page: the renderer runs in a worker, which gets no
 * DOM events. `size` is the canvas's size in CSS px, which pointer positions are relative to.
 */
export const input = { size: { width: 1, height: 1 } };
const listeners = new Set<(e: InputMsg) => void>();

export function onInput(fn: (e: InputMsg) => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function emitInput(e: InputMsg) { for (const fn of listeners) fn(e); }
