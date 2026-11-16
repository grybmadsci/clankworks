/**
 * The page's URL query (?level=, ?quality=, ?no=). The simulation and renderer run in a worker,
 * whose own `location` is the worker script's, so the page sends its query over (see setParams).
 */
let search = typeof document === 'undefined' ? '' : location.search;
let parsed: URLSearchParams | null = null;

export function setParams(s: string) { search = s; parsed = null; }
export function param(name: string) { return (parsed ??= new URLSearchParams(search)).get(name); }
