// M5: whether a state differs enough from the one Jev last saw to ask again while a skill runs.
// Without this the bridge asked every second and Jev mostly answered "keep going". Anything that
// could call for flee (zombies closing in, health dropping, a bite) counts, so flee stays immediate.
import type { GameState } from './state.js';

/** Distance bands for the nearest zombie: crossing one is a change. */
export const NEAR_BANDS = [3, 6, 10, 20] as const;
/** The nearest zombie coming this many tiles closer is a change even inside one band. */
export const CLOSER_BY = 2;
/** The zombie count moving by this many is a change (0 <-> some always is). */
export const COUNT_STEP = 3;
/** Health falling by this much is a change. */
export const HEALTH_DROP = 0.05;

function band(d: number | undefined): number {
  if (d === undefined) return NEAR_BANDS.length;
  const i = NEAR_BANDS.findIndex((b) => d <= b);
  return i === -1 ? NEAR_BANDS.length : i;
}

/** What changed from `prev` (the state last asked about) to `next`, or null when nothing much did. */
export function clearChange(prev: GameState, next: GameState): string | null {
  if (prev.skill.name !== next.skill.name || prev.skill.status !== next.skill.status) return 'skill';
  const a = prev.threats.countWithin20;
  const b = next.threats.countWithin20;
  if ((a === 0) !== (b === 0) || Math.abs(a - b) >= COUNT_STEP) return 'zombie count';
  // tsk_45: a zombie noticing the survivor (or all losing it) can call for flee or fight at once.
  if (((prev.threats.noticedCount ?? 0) === 0) !== ((next.threats.noticedCount ?? 0) === 0)) return 'noticed';
  const pn = prev.threats.nearest[0]?.dist;
  const nn = next.threats.nearest[0]?.dist;
  if (band(pn) !== band(nn)) return 'nearest zombie';
  if (pn !== undefined && nn !== undefined && pn - nn >= CLOSER_BY) return 'nearest zombie';
  if (prev.player.health - next.player.health >= HEALTH_DROP) return 'health';
  if ((!prev.player.bitten && next.player.bitten) || (!prev.player.injured && next.player.injured)) return 'wound';
  if ((prev.inventory.weapon ?? null) !== (next.inventory.weapon ?? null)) return 'weapon';
  // tsk_46: while exploring, a container or water coming into range is what it walks for.
  if ((prev.world.unlootedContainersNearby === 0) !== (next.world.unlootedContainersNearby === 0)) return 'containers';
  if ((prev.world.waterSourceTiles == null) !== (next.world.waterSourceTiles == null)) return 'water';
  return null;
}
