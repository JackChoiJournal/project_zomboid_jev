// The one place that talks to Jev (TypeSafe AI, @typesafe-ai/sdk). Everything else uses the
// JevClient interface, so the unit tests run with a fake client and never call the API.
//
// One systemOne call per decision carries two questions:
//   skill   a Choice: which skill to run next (flee, fight, loot, eat, sneak, sleep);
//   danger  a Noul: is the character in immediate danger. Only logged (for the M4 panel); it
//           does not change the decision.
import { choice, noul, TypeSafeClient } from '@typesafe-ai/sdk';

/**
 * The skills Jev picks from. wait is not one: the bridge writes it only when Jev keeps failing.
 * sneak is the fifth (tsk_45, Jack's choice "A+B" in cnv_146), sleep the sixth (tsk_48, Jack chose A in cnv_155).
 */
export const JEV_SKILLS = ['flee', 'fight', 'loot', 'eat', 'sneak', 'sleep'] as const;
export type JevSkill = (typeof JEV_SKILLS)[number];

export interface JevAnswer {
  choice: JevSkill;
  /** Jev's reported confidence in `choice`. */
  confidence: number;
  probabilities: Record<JevSkill, number>;
  /** Probability that the character is in immediate danger (the Noul question). */
  danger: number;
  model: string;
  inputTokens: number | null;
}

export interface JevClient {
  /** Ask Jev about one state description. Rejects on timeout, abort or any API error. */
  ask(description: string, signal: AbortSignal): Promise<JevAnswer>;
}

export const SKILL_QUESTION =
  'You control a survivor in the zombie game Project Zomboid. Which skill should the survivor run next to stay alive?';

/** What each skill does, as the mod runs it (README section 4). Facts only: when to use which is Jev's call. */
export const SKILL_CRITERIA = {
  flee: 'Run away from the zombies to a free spot 10-15 tiles away; ends when there, when no zombie is within 20 tiles, or after 15 s.',
  fight: 'Attack the nearest zombie with the melee weapon in hand or the best one in the bag, one zombie at a time; ends when no zombie is within 6 tiles, or after 20 s.',
  loot: 'Walk to the nearest unsearched container (within 8 tiles, or up to 40 tiles away when none is nearer, 100 when hungry or thirsty; when hungry or thirsty, fridges and kitchen containers first; a container with zombies near it counts as farther) and take its food and drinks, then melee weapons.',
  eat: 'Eat or drink something from the inventory, whichever of hunger and thirst is higher; with no drink carried, walk to clean water (sink, tap, bath or barrel) within 20 tiles (60 when hungry or thirsty) and drink there.',
  sneak: 'Crouch and walk slowly to the container loot would go to, going round the zombies that have not noticed the survivor; ends next to the container, when a zombie notices the survivor, or when no zombie is within 20 tiles.',
  sleep: 'Walk to the nearest bed or sofa within 20 tiles (the floor when there is none) and sleep there with the game\'s own sleep; ends when rested, or when a zombie comes within 10 tiles or notices the survivor and wakes it.',
} as const satisfies Record<JevSkill, string>;

export const DANGER_QUESTION = 'Is the survivor in immediate danger of being bitten or killed?';

export function isJevSkill(s: string): s is JevSkill {
  return (JEV_SKILLS as readonly string[]).includes(s);
}

/** Check an answer from the API has what the loop relies on; throws with what is wrong. */
export function toJevAnswer(raw: {
  model: string;
  usage?: { input_tokens: number | null } | null;
  answers: {
    skill: { choice: string; confidence: number; probabilities: Record<string, number> };
    danger: { noul: number };
  };
}): JevAnswer {
  const { skill, danger } = raw.answers;
  if (!isJevSkill(skill.choice)) throw new Error(`Jev chose an unknown skill "${skill.choice}"`);
  const probabilities = {} as Record<JevSkill, number>;
  for (const s of JEV_SKILLS) {
    const p = skill.probabilities[s];
    if (typeof p !== 'number' || !Number.isFinite(p)) throw new Error(`Jev gave no probability for ${s}`);
    probabilities[s] = p;
  }
  if (typeof skill.confidence !== 'number' || !Number.isFinite(skill.confidence)) {
    throw new Error('Jev gave no confidence');
  }
  if (typeof danger.noul !== 'number' || !Number.isFinite(danger.noul)) throw new Error('Jev gave no danger value');
  return {
    choice: skill.choice,
    confidence: skill.confidence,
    probabilities,
    danger: danger.noul,
    model: raw.model,
    inputTokens: raw.usage?.input_tokens ?? null,
  };
}

export interface RealJevOptions {
  apiKey: string;
  model: string;
  /** Per attempt; the loop's own 2 s budget (an AbortSignal) caps retries too. */
  timeoutMs: number;
}

export function createJevClient(opts: RealJevOptions): JevClient {
  const client = new TypeSafeClient({
    apiKey: opts.apiKey,
    defaultModel: opts.model,
    timeout: opts.timeoutMs,
    // A retry after a 429/5xx would land past the 2 s budget anyway; the next state asks again.
    retry: { maxRetries: 0 },
    logLevel: 'off',
  });
  const questions = {
    skill: choice(SKILL_QUESTION, SKILL_CRITERIA),
    danger: noul(DANGER_QUESTION),
  };
  return {
    async ask(description, signal) {
      const result = await client.systemOne({ state: description, questions }, { signal, timeout: opts.timeoutMs });
      return toJevAnswer(result);
    },
  };
}
