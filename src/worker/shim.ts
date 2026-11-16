// In development, @vitejs/plugin-react's Fast Refresh runtime (imported by every .tsx module)
// writes to `window` as it loads, which a worker doesn't have: give it the worker's own scope.
// Production builds carry no refresh code, so they get no alias.
if (import.meta.env.DEV) (globalThis as { window?: unknown }).window ??= globalThis;
