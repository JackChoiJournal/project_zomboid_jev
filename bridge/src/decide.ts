// Whether to act on what Jev chose (plan: "主迴圈" step 4). Pure, so the rule is easy to test.
//   - Jev chose a skill that is cooling down (it failed at once a moment ago: eat when too full,
//     loot with no container, fight with no weapon) -> sending it again fails again, so take Jev's
//     most likely skill that is not cooling and has at least minFallbackProbability; if there is
//     none, the target is wait (M5: this ends the eat <-> loot back-and-forth);
//   - the current skill is done or failed      -> take the target;
//   - the current skill is wait (it never ends by itself, and the mod starts in it) -> treated as
//     idle: take the target;
//   - the target is flee                       -> always, at once;
//   - the current skill is still running       -> switch only to a different skill, and only when
//                                                 Jev's confidence in it is at least the threshold;
//                                                 a running skill is never stopped for wait.
import type { Skill } from './action.js';
import { JEV_SKILLS, type JevAnswer, type JevSkill } from './jev.js';
import type { GameState } from './state.js';

export type Decision =
  | { act: true; skill: Skill; reason: 'idle' | 'flee' | 'switch' | 'cooldown' }
  | { act: false; reason: 'same' | 'low-confidence' | 'cooldown' };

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

export function decide({ current, answer, threshold, cooling = new Set(), minFallbackProbability = 0.2 }: DecideInput): Decision {
  let target: Skill = answer.choice;
  let confidence = answer.confidence;
  const stoodIn = cooling.has(answer.choice);
  if (stoodIn) {
    const alt = fallbackSkill(answer.probabilities, cooling, minFallbackProbability);
    target = alt ?? 'wait';
    confidence = alt ? answer.probabilities[alt] : 0;
  }

  const idle = current.status !== 'running' || current.name === 'wait';
  if (current.status === 'running' && current.name === target) return { act: false, reason: stoodIn ? 'cooldown' : 'same' };
  if (idle) return { act: true, skill: target, reason: stoodIn ? 'cooldown' : 'idle' };
  if (target === 'wait') return { act: false, reason: 'cooldown' };
  if (target === 'flee') return { act: true, skill: 'flee', reason: 'flee' };
  if (confidence >= threshold) return { act: true, skill: target, reason: stoodIn ? 'cooldown' : 'switch' };
  return { act: false, reason: 'low-confidence' };
}
