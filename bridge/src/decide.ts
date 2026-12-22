// Whether to act on what Jev chose (plan: "主迴圈" step 4). Pure, so the rule is easy to test.
//   - the current skill is done or failed      -> take Jev's choice;
//   - Jev chose flee                           -> always, at once;
//   - the current skill is still running       -> switch only to a different skill, and only when
//                                                 Jev's confidence is at least the threshold;
//   - the current skill is wait (it never ends by itself, and the mod starts in it) -> treated as
//     idle: take Jev's choice;
//   - Jev chose the skill that just failed at once (eat with nothing edible, fight with no weapon)
//     -> sending it again fails again and the survivor stands still, so take Jev's next most likely
//     skill instead.
import { JEV_SKILLS, type JevSkill } from './jev.js';
import type { GameState } from './state.js';

export type Decision =
  | { act: true; skill: JevSkill; reason: 'idle' | 'flee' | 'switch' | 'failed-at-once' }
  | { act: false; reason: 'same' | 'low-confidence' };

/** A skill that failed within this many seconds failed at once: sending it again would fail the same way. */
export const FAILED_AT_ONCE_SEC = 2;

export function decide(
  current: GameState['skill'],
  chosen: JevSkill,
  confidence: number,
  threshold: number,
  probabilities?: Record<JevSkill, number>,
): Decision {
  if (current.status === 'failed' && current.name === chosen && current.elapsedSec < FAILED_AT_ONCE_SEC && probabilities) {
    const next = JEV_SKILLS.filter((s) => s !== chosen).sort((a, b) => probabilities[b] - probabilities[a])[0];
    if (next) return { act: true, skill: next, reason: 'failed-at-once' };
  }
  if (current.status !== 'running' || current.name === 'wait') return { act: true, skill: chosen, reason: 'idle' };
  if (current.name === chosen) return { act: false, reason: 'same' };
  if (chosen === 'flee') return { act: true, skill: chosen, reason: 'flee' };
  if (confidence >= threshold) return { act: true, skill: chosen, reason: 'switch' };
  return { act: false, reason: 'low-confidence' };
}
