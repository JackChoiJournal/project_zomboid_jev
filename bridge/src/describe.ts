// What Jev reads: the state turned into a few plain sentences, the way a person would say it
// ("7 zombies within 20 tiles; the nearest 3.2 tiles to the north"), not raw coordinates.
// Kept on its own so M5 can tune the wording without touching the loop.
import type { JevSkill } from './jev.js';
import type { GameState } from './state.js';

/** What the bridge knows that state.json does not (M5). */
export interface DescribeContext {
  /** Skills that failed at once a moment ago and will not be run, with the seconds left. */
  cooling?: ReadonlyMap<JevSkill, number>;
  /** flee commands sent in a row while zombies stayed within 20 tiles. */
  fleesInARow?: number;
}

/** Past this distance the nearest zombie is called far away (M5: Jev fled from one at 19 tiles). */
export const FAR_TILES = 12;
/** From this many flees in a row Jev is told the zombies keep following. */
export const FLEE_STREAK = 3;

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

/** The game's hunger and thirst icons (MoodleStat in the B42 jar): shown above these values. */
export const HUNGER_LEVELS = [
  [0.7, 'starving'],
  [0.45, 'very hungry'],
  [0.25, 'hungry'],
  [0.15, 'peckish'],
] as const;
export const THIRST_LEVELS = [
  [0.84, 'dying of thirst'],
  [0.7, 'parched'],
  [0.25, 'thirsty'],
  [0.12, 'slightly thirsty'],
] as const;
/** The game's tired icons (MoodleStat.TIRED in the B42 jar), tsk_48. */
export const TIRED_LEVELS = [
  [0.9, 'ridiculously tired'],
  [0.8, 'very tired'],
  [0.7, 'tired'],
  [0.6, 'drowsy'],
] as const;
/** From here hunger or thirst is a need (the game's second icon level, "Hungry" / "Thirsty"). */
export const NEED_LEVEL = 0.25;
/** Thirst above this makes clean water worth walking to (the first thirst icon); eat does so. */
export const THIRST_DRINK_MIN = 0.12;

function levelWord(v: number, levels: readonly (readonly [number, string])[], none: string): string {
  for (const [at, word] of levels) if (v > at) return word;
  return none;
}

/** Hunger and thirst as the game shows them, and what the survivor has for them (tsk_44). */
export function describeNeeds(s: GameState): string[] {
  const p = s.player;
  const lines = [
    `Hunger ${pct(p.hunger)} (${levelWord(p.hunger, HUNGER_LEVELS, 'not hungry')}), thirst ${pct(p.thirst)} (${levelWord(p.thirst, THIRST_LEVELS, 'not thirsty')}), tiredness ${pct(p.fatigue)} (${levelWord(p.fatigue, TIRED_LEVELS, 'not tired')}), panic ${pct(p.panic)}.`,
    `Carrying ${plural(s.inventory.food, 'food item')} and ${plural(s.inventory.drinks, 'drink')}.`,
  ];
  const lacks: string[] = [];
  if (p.hunger > NEED_LEVEL && s.inventory.food === 0) lacks.push('hungry and carrying no food');
  if (p.thirst > NEED_LEVEL && s.inventory.drinks === 0) lacks.push('thirsty and carrying no drink');
  if (lacks.length > 0) {
    const text = lacks.join('; ');
    lines.push(`${text[0]!.toUpperCase()}${text.slice(1)}.`);
  }
  if (p.thirst > THIRST_DRINK_MIN && s.inventory.drinks === 0) {
    const w = s.world.waterSourceTiles;
    lines.push(
      w == null
        ? `No clean water (sink, tap, bath or barrel) within ${s.world.waterSearchTiles ?? 20} tiles.`
        : `Clean water (sink, tap, bath or barrel) ${Math.round(w)} ${Math.round(w) === 1 ? 'tile' : 'tiles'} away; eat drinks from it.`,
    );
  }
  return lines;
}

const zombieText = (z: GameState['threats']['nearest'][number]) => `${z.dist.toFixed(1)} tiles ${DIR_WORDS[z.dir] ?? z.dir}`;

/**
 * tsk_45: zombies that noticed the survivor apart from those that have not, e.g.
 * "Zombies: 3 within 20 tiles, none has noticed the survivor. Nearest: 9.0 tiles north, ..." or
 * "Zombies: 3 within 20 tiles. 1 has noticed the survivor and is coming: 4.0 tiles south. 2 have not noticed it: ...".
 */
function describeNoticed(s: GameState, noticed: number): string {
  const n = s.threats.countWithin20;
  const seen = s.threats.nearest.filter((z) => z.noticed === true);
  const unseen = s.threats.nearest.filter((z) => z.noticed !== true);
  const within3 = s.threats.nearest.filter((z) => z.dist <= 3).length;
  const close = within3 > 0 ? ` ${plural(within3, 'zombie')} within 3 tiles.` : '';
  if (noticed === 0) {
    const first = unseen[0]?.dist;
    const far = first !== undefined && first > FAR_TILES ? ` All of them are far away (more than ${FAR_TILES} tiles).` : '';
    return `Zombies: ${plural(n, 'zombie')} within 20 tiles, none has noticed the survivor. Nearest: ${unseen.map(zombieText).join(', ') || 'unknown'}.${close}${far}`;
  }
  const coming = `${noticed} ${noticed === 1 ? 'has' : 'have'} noticed the survivor and ${noticed === 1 ? 'is' : 'are'} coming${seen.length ? `: ${seen.map(zombieText).join(', ')}` : ''}.`;
  const rest = n - noticed;
  const others = rest > 0 ? ` ${rest} ${rest === 1 ? 'has' : 'have'} not noticed it${unseen.length ? `: ${unseen.map(zombieText).join(', ')}` : ''}.` : '';
  return `Zombies: ${plural(n, 'zombie')} within 20 tiles. ${coming}${others}${close}`;
}

export function describeThreats(s: GameState): string {
  const n = s.threats.countWithin20;
  if (n === 0) return 'Zombies: none within 20 tiles.';
  if (s.threats.noticedCount != null) return describeNoticed(s, s.threats.noticedCount);
  const near = s.threats.nearest
    .map((z) => `${z.dist.toFixed(1)} tiles ${DIR_WORDS[z.dir] ?? z.dir}`)
    .join(', ');
  const within3 = s.threats.nearest.filter((z) => z.dist <= 3).length;
  const close = within3 > 0 ? ` ${plural(within3, 'zombie')} within 3 tiles.` : '';
  const first = s.threats.nearest[0]?.dist;
  const far = first !== undefined && first > FAR_TILES ? ` All of them are far away (more than ${FAR_TILES} tiles).` : '';
  return `Zombies: ${plural(n, 'zombie')} within 20 tiles. Nearest: ${near || 'unknown'}.${close}${far}`;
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

/** The lines only the bridge knows (M5), or none. */
export function describeHistory(s: GameState, ctx: DescribeContext = {}): string[] {
  const lines: string[] = [];
  if (ctx.cooling && ctx.cooling.size > 0) {
    const list = [...ctx.cooling].map(([skill, sec]) => `${skill} (${sec} s)`).join(', ');
    lines.push(`Just failed at once, so it will not be run for now: ${list}.`);
  }
  const flees = ctx.fleesInARow ?? 0;
  if (flees >= FLEE_STREAK && s.threats.countWithin20 > 0) {
    lines.push(`Has fled ${flees} times in a row and the zombies are still within 20 tiles.`);
  }
  return lines;
}

/** Several short lines describing the state, for Jev's `state`. */
export function describeState(s: GameState, ctx: DescribeContext = {}): string {
  const p = s.player;
  const wounds = [p.injured ? 'injured' : 'not injured', p.bitten ? 'BITTEN' : 'not bitten'].join(', ');
  // tsk_46: explore is not one of Jev's choices, so it is said in words.
  const name = s.skill.name === 'explore' ? 'exploring (walking one way to find something)' : s.skill.name;
  const skill =
    s.skill.status === 'running'
      ? `Current skill: ${name}, running for ${Math.round(s.skill.elapsedSec)} s.`
      : `Current skill: ${name}, ${s.skill.status} after ${Math.round(s.skill.elapsedSec)} s.`;
  return [
    `Health: ${pct(p.health)} (${wounds}).`,
    describeThreats(s),
    describeWeapon(s),
    ...describeNeeds(s),
    `${p.indoors ? 'Indoors' : 'Outdoors'}, ${String(s.world.hour).padStart(2, '0')}:00${s.world.isNight ? ', night' : ''}. ${describeContainers(s)}`,
    skill,
    ...describeHistory(s, ctx),
  ].join('\n');
}

/** Where loot could go: within 8 tiles, or when none is, within 40 (tsk_43; 100 when hungry or thirsty, tsk_44). */
export function describeContainers(s: GameState): string {
  const n = s.world.unlootedContainersNearby;
  const d = s.world.nearestContainerTiles;
  const far = s.world.containerSearchTiles ?? 40;
  if (d == null) return n === 0 ? `No unsearched container within ${far} tiles.` : `${plural(n, 'unsearched container')} nearby.`;
  const tiles = `${Math.round(d)} ${Math.round(d) === 1 ? 'tile' : 'tiles'}`;
  if (d > 8) return `No unsearched container within 8 tiles; ${plural(n, 'unsearched container')} within ${far} tiles, the nearest ${tiles} away.`;
  return `${plural(n, 'unsearched container')} nearby, the nearest ${tiles} away.`;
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
    noticed: s.threats.noticedCount ?? null,
    nearest: s.threats.nearest[0]?.dist ?? null,
    weapon: s.inventory.weapon ?? null,
    weaponCondition: s.inventory.weaponCondition ?? null,
    meleeWeapons: s.inventory.meleeWeapons ?? 0,
    food: s.inventory.food,
    drinks: s.inventory.drinks,
    containers: s.world.unlootedContainersNearby,
    nearestContainer: s.world.nearestContainerTiles ?? null,
    water: s.world.waterSourceTiles ?? null,
    skill: `${s.skill.name}/${s.skill.status}`,
  };
}
