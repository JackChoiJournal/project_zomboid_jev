// Whether to act on what Jev chose (plan: "主迴圈" step 4). Pure, so the rule is easy to test.
//   - the current skill is done or failed      -> take Jev's choice;
//   - Jev chose flee                           -> always, at once;
//   - the current skill is still running       -> switch only to a different skill, and only when
//                                                 Jev's confidence is at least the threshold;
//   - the current skill is wait (it never ends by itself, and the mod starts in it) -> treated as
//     idle: take Jev's choice.
import type { JevSkill } from './jev.js';
import type { GameState } from './state.js';

export type Decision =
  | { act: true; skill: JevSkill; reason: 'idle' | 'flee' | 'switch' }
  | { act: false; reason: 'same' | 'low-confidence' };

export function decide(
  current: GameState['skill'],
  chosen: JevSkill,
  confidence: number,
  threshold: number,
): Decision {
  if (current.status !== 'running' || current.name === 'wait') return { act: true, skill: chosen, reason: 'idle' };
  if (current.name === chosen) return { act: false, reason: 'same' };
  if (chosen === 'flee') return { act: true, skill: chosen, reason: 'flee' };
  if (confidence >= threshold) return { act: true, skill: chosen, reason: 'switch' };
  return { act: false, reason: 'low-confidence' };
}
