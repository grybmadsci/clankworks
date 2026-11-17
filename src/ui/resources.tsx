// The stockpiled resources as the HUD shows them (names, icons, colours) and their cost chips,
// shared by the HUD's panels.
import type { Resource } from '../config';
import type { Cost } from '../game/tech';
import type { HudState } from '../worker/protocol';
import { Icon } from './icons';

/** Every stockpiled resource, in top-bar order: name, short label, icon and colour. */
export const RESOURCES = [
  { key: 'ore', name: 'Copper ore', short: 'Cu ore', icon: 'ore', color: '#e08a4f' },
  { key: 'ironOre', name: 'Iron ore', short: 'Fe ore', icon: 'ore', color: '#c4584a' },
  { key: 'tiOre', name: 'Titanium ore', short: 'Ti ore', icon: 'ore', color: '#9fb4d8' },
  { key: 'plates', name: 'Copper plates', short: 'Plates', icon: 'plates', color: '#f0b84a' },
  { key: 'ironBars', name: 'Iron bars', short: 'Fe bars', icon: 'bar', color: '#c9ced6' },
  { key: 'tiBars', name: 'Titanium bars', short: 'Ti bars', icon: 'bar', color: '#a9e1ff' },
  { key: 'scrap', name: 'Scrap', short: 'Scrap', icon: 'nut', color: '#a9b2bc' },
] as const;
/** Colour, icon and name for each resource key (and the drone count). */
export const RESOURCE_COLOR: Record<string, string> = { ...Object.fromEntries(RESOURCES.map((r) => [r.key, r.color])), drone: '#7fd8ff' };
export const RESOURCE_NAME: Record<string, string> = Object.fromEntries(RESOURCES.map((r) => [r.key, r.name]));
/** Icon for each resource key. */
export const RESOURCE_ICON: Record<string, string> = { ...Object.fromEntries(RESOURCES.map((r) => [r.key, r.icon])), drone: 'drone' };

/** Whether the stockpiles cover a cost. */
export const affords = (s: HudState, cost: Cost) => Object.entries(cost).every(([k, v]) => s.resources[k as Resource] >= (v ?? 0));

/** Cost chips (icon + amount), red when the stockpile is short. */
export function Chips({ game, cost }: { game: HudState; cost: Cost }) {
  return (
    <>
      {Object.entries(cost).map(([res, n]) => {
        const short = game.resources[res as Resource] < (n ?? 0);
        return (
          <b key={res} className={short ? 'short' : ''} style={{ color: short ? undefined : RESOURCE_COLOR[res] }} title={RESOURCE_NAME[res]}>
            <Icon name={RESOURCE_ICON[res]} size={14} />{n}
          </b>
        );
      })}
    </>
  );
}
