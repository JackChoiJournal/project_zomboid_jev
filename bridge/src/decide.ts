// Whether to act on what Jev chose (plan: "主迴圈" step 4). Pure, so the rule is easy to test.
//   - Jev chose a skill that is cooling down (it failed at once a moment ago: eat when too full,
//     loot with no container, fight with no weapon) -> sending it again fails again, so take Jev's
//     most likely skill that is not cooling and has at least minFallbackProbability; if there is
//     none, the target is wait (M5: this ends the eat <-> loot back-and-forth);
//   - Jev chose a skill that has nothing to work on (flee or fight with no zombie within 20 tiles,
//     loot with no unsearched container, eat with nothing to eat or drink) -> the same stand-in
//     rule. M5's first real run fled from nobody once eat was cooling;
//   - the target is wait, and canExplore (no zombie within 20 and nothing usable: canExplore in
//     explore.ts) -> the target is explore instead (tsk_46): walk on rather than stand;
//   - the current skill is done or failed      -> take the target;
//   - the current skill is wait or explore (wait never ends by itself, the mod starts in it, and
//     explore is only the stand-in for it) -> treated as idle: take the target;
//   - the target is flee                       -> always, at once;
//   - the current skill is sneak and a zombie has noticed the survivor (tsk_45) -> treated as idle,
//     so flee or fight takes over at once (the mod also ends sneak when it is noticed);
//   - the current skill is a running sleep (tsk_48) -> only flee or fight take over, at once (a zombie
//     came near); nothing else wakes the survivor: it sleeps until rested or woken;
//   - the current skill is still running       -> switch only to a different skill, and only when
//                                                 Jev's confidence in it is at least the threshold;
//                                                 a running skill is never stopped for wait.
import { THIRST_DRINK_MIN } from './describe.js';
import type { Skill } from './action.js';
import { JEV_SKILLS, type JevAnswer, type JevSkill } from './jev.js';
import type { GameState } from './state.js';

export type Decision =
  | { act: true; skill: Skill; reason: 'idle' | 'flee' | 'switch' | 'cooldown' | 'unusable' | 'explore' | 'wake' }
  | { act: false; reason: 'same' | 'low-confidence' | 'cooldown' | 'unusable' | 'asleep' };

/** A skill that failed within this many seconds failed at once: sending it again would fail the same way. */
export const FAILED_AT_ONCE_SEC = 2;

export interface DecideInput {
  current: GameState['skill'];
  answer: Pick<JevAnswer, 'choice' | 'confidence' | 'probabilities'>;
  /** Least confidence to switch away from a running skill. */
  threshold: number;
  /** Skills that failed at once recently and must not be sent now. */
  cooling?: ReadonlySet<JevSkill>;
  /** Least probability for a stand-in when Jev's choice is cooling; below it the target is wait. */
  minFallbackProbability?: number;
  /** Skills with nothing to work on now (unusableSkills); treated like cooling ones. */
  unusable?: ReadonlySet<JevSkill>;
  /** tsk_46: send explore where the target would be wait (canExplore in explore.ts). */
  canExplore?: boolean;
  /** tsk_45: a zombie has noticed the survivor (threats.noticedCount > 0). */
  noticed?: boolean;
}

/** tsk_45: with no zombie noticing the survivor, flee is unusable unless one is this near (UNNOTICED_SAFE_TILES). */
export const UNNOTICED_SAFE_TILES = 5;
/**
 * tsk_48: sleep is usable from this tiredness (the game's "Tired" icon, the second of MoodleStat.TIRED:
 * 0.6 drowsy, 0.7 tired, 0.8 very tired, 0.9 ridiculously tired), and only with no zombie within 20 tiles.
 */
export const SLEEP_FATIGUE_MIN = 0.7;

/** Zombies within 20 tiles that noticed the survivor; null when the mod does not say (older mods). */
export function noticedCount(s: GameState): number | null {
  return s.threats.noticedCount ?? null;
}

/**
 * Skills that have nothing to work on in this state: sending them would end or fail at once.
 * tsk_45: with zombies near that have not noticed the survivor, none closer than unnoticedSafeTiles,
 * flee is unusable too (Jack, cnv_132 msg_18: it fled from zombies that had not seen it); sneak needs a
 * zombie near, none noticing, and a container to go to.
 */
export function unusableSkills(
  s: GameState,
  unnoticedSafeTiles = UNNOTICED_SAFE_TILES,
  sleepFatigueMin = SLEEP_FATIGUE_MIN,
): Set<JevSkill> {
  const out = new Set<JevSkill>();
  const noticed = noticedCount(s);
  const nearest = s.threats.nearest[0]?.dist;
  if (s.threats.countWithin20 === 0) {
    out.add('flee');
    out.add('fight');
  } else if (noticed === 0 && nearest !== undefined && nearest > unnoticedSafeTiles) {
    out.add('flee');
  }
  // an older mod (no noticedCount) has no sneak either
  if (noticed === null || s.threats.countWithin20 === 0 || noticed > 0 || s.world.unlootedContainersNearby === 0) {
    out.add('sneak');
  }
  if (s.world.unlootedContainersNearby === 0) out.add('loot');
  if (s.player.fatigue < sleepFatigueMin || s.threats.countWithin20 > 0) out.add('sleep');
  // tsk_44: with nothing carried, eat still drinks from clean water near by when thirsty.
  const water = s.world.waterSourceTiles != null && s.player.thirst > THIRST_DRINK_MIN;
  if (s.inventory.food + s.inventory.drinks === 0 && !water) out.add('eat');
  return out;
}

/** Jev's most likely skill that is not cooling and is at least minProbability, or null. */
export function fallbackSkill(
  probabilities: Record<JevSkill, number>,
  cooling: ReadonlySet<JevSkill>,
  minProbability: number,
): JevSkill | null {
  const ok = JEV_SKILLS.filter((s) => !cooling.has(s) && probabilities[s] >= minProbability);
  return ok.sort((a, b) => probabilities[b] - probabilities[a])[0] ?? null;
}

export function decide({
  current,
  answer,
  threshold,
  cooling = new Set(),
  minFallbackProbability = 0.2,
  unusable = new Set(),
  canExplore = false,
  noticed = false,
}: DecideInput): Decision {
  let target: Skill = answer.choice;
  let confidence = answer.confidence;
  const why = cooling.has(answer.choice) ? 'cooldown' : unusable.has(answer.choice) ? 'unusable' : null;
  if (why) {
    const blocked = new Set([...cooling, ...unusable]);
    const alt = fallbackSkill(answer.probabilities, blocked, minFallbackProbability);
    target = alt ?? 'wait';
    confidence = alt ? answer.probabilities[alt] : 0;
  }

  const explore = target === 'wait' && canExplore;
  if (explore) target = 'explore';

  const idle =
    current.status !== 'running' ||
    current.name === 'wait' ||
    current.name === 'explore' ||
    (current.name === 'sneak' && noticed);
  if (current.status === 'running' && current.name === target) return { act: false, reason: why ?? 'same' };
  if (current.status === 'running' && current.name === 'sleep') {
    if (target === 'flee' || target === 'fight') return { act: true, skill: target, reason: 'wake' };
    return { act: false, reason: 'asleep' };
  }
  if (idle) return { act: true, skill: target, reason: explore ? 'explore' : (why ?? 'idle') };
  if (target === 'wait' || target === 'explore') return { act: false, reason: why ?? 'same' };
  if (target === 'flee') return { act: true, skill: 'flee', reason: 'flee' };
  if (confidence >= threshold) return { act: true, skill: target, reason: why ?? 'switch' };
  return { act: false, reason: 'low-confidence' };
}
