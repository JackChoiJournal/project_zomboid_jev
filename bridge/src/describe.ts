// What Jev reads: the state turned into a few plain sentences, the way a person would say it
// ("7 zombies within 20 tiles; the nearest 3.2 tiles to the north"), not raw coordinates.
// Kept on its own so M5 can tune the wording without touching the loop.
import type { GameState } from './state.js';

const DIR_WORDS: Record<string, string> = {
  N: 'north',
  NE: 'north-east',
  E: 'east',
  SE: 'south-east',
  S: 'south',
  SW: 'south-west',
  W: 'west',
  NW: 'north-west',
};

const pct = (v: number) => `${Math.round(v * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A 0-1 need as a word, so Jev does not have to guess what 0.35 hunger means. */
function level(v: number): string {
  if (v >= 0.75) return 'very high';
  if (v >= 0.5) return 'high';
  if (v >= 0.25) return 'some';
  return 'low';
}

export function describeThreats(s: GameState): string {
  const n = s.threats.countWithin20;
  if (n === 0) return 'Zombies: none within 20 tiles.';
  const near = s.threats.nearest
    .map((z) => `${z.dist.toFixed(1)} tiles ${DIR_WORDS[z.dir] ?? z.dir}`)
    .join(', ');
  const within3 = s.threats.nearest.filter((z) => z.dist <= 3).length;
  const close = within3 > 0 ? ` ${plural(within3, 'zombie')} within 3 tiles.` : '';
  return `Zombies: ${plural(n, 'zombie')} within 20 tiles. Nearest: ${near || 'unknown'}.${close}`;
}

export function describeWeapon(s: GameState): string {
  const inv = s.inventory;
  const spare = inv.meleeWeapons ?? 0;
  const spareText = spare > 0 ? ` ${plural(spare, 'other melee weapon')} in the bag.` : '';
  if (!inv.weapon) {
    return spare > 0
      ? `Weapon: nothing in hand; ${plural(spare, 'melee weapon')} in the bag (fight equips the best one).`
      : 'Weapon: none in hand and no melee weapon in the bag (fight can only stomp zombies on the ground).';
  }
  const cond = inv.weaponCondition != null ? `, condition ${pct(inv.weaponCondition)}` : '';
  const worn = inv.weaponCondition != null && inv.weaponCondition < 0.25 ? ' (almost broken)' : '';
  return `Weapon: ${inv.weapon} in hand${cond}${worn}.${spareText}`;
}

/** Several short lines describing the state, for Jev's `state`. */
export function describeState(s: GameState): string {
  const p = s.player;
  const wounds = [p.injured ? 'injured' : 'not injured', p.bitten ? 'BITTEN' : 'not bitten'].join(', ');
  const skill =
    s.skill.status === 'running'
      ? `Current skill: ${s.skill.name}, running for ${Math.round(s.skill.elapsedSec)} s.`
      : `Current skill: ${s.skill.name}, ${s.skill.status} after ${Math.round(s.skill.elapsedSec)} s.`;
  return [
    `Health: ${pct(p.health)} (${wounds}).`,
    describeThreats(s),
    describeWeapon(s),
    `Hunger ${level(p.hunger)} (${pct(p.hunger)}), thirst ${level(p.thirst)} (${pct(p.thirst)}), tiredness ${pct(p.fatigue)}, panic ${pct(p.panic)}.`,
    `Carrying ${plural(s.inventory.food, 'food item')} and ${plural(s.inventory.drinks, 'drink')}.`,
    `${p.indoors ? 'Indoors' : 'Outdoors'}, ${String(s.world.hour).padStart(2, '0')}:00${s.world.isNight ? ', night' : ''}. ${plural(s.world.unlootedContainersNearby, 'unsearched container')} nearby.`,
    skill,
  ].join('\n');
}

/** The numbers decisions.jsonl keeps next to the text, so the log can be filtered without parsing it. */
export function stateSummary(s: GameState) {
  return {
    seq: s.seq,
    health: s.player.health,
    bitten: s.player.bitten,
    hunger: s.player.hunger,
    thirst: s.player.thirst,
    zombies: s.threats.countWithin20,
    nearest: s.threats.nearest[0]?.dist ?? null,
    weapon: s.inventory.weapon ?? null,
    weaponCondition: s.inventory.weaponCondition ?? null,
    meleeWeapons: s.inventory.meleeWeapons ?? 0,
    food: s.inventory.food,
    drinks: s.inventory.drinks,
    containers: s.world.unlootedContainersNearby,
    skill: `${s.skill.name}/${s.skill.status}`,
  };
}
