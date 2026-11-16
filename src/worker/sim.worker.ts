// The game worker's entry (see run.tsx). A plain .ts module, so nothing is injected ahead of the
// shim, which has to run before any .tsx module loads.
import './shim';
import './run';
