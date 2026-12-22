// tsk_48 (Jack chose A in cnv_155): sleep as Jev's sixth skill. Usable when tired with no zombie within
// 20 tiles; while asleep only flee or fight take over; the description names the game's tired icon.
import { describe, expect, it } from 'vitest';
import { loadAutopilotConfig } from '../src/config.js';
import { decide, SLEEP_FATIGUE_MIN, unusableSkills } from '../src/decide.js';
import { describeNeeds, TIRED_LEVELS } from '../src/describe.js';
import { canExplore } from '../src/explore.js';
import { JEV_SKILLS, SKILL_CRITERIA, type JevAnswer, type JevSkill } from '../src/jev.js';
import { StateSchema, type GameState } from '../src/state.js';
import { sampleState } from './fixtures.js';

type Over = { fatigue?: number; zeds?: number[]; containers?: number; skill?: GameState['skill']; food?: number };

function makeState(over: Over = {}): GameState {
  const base = sampleState(1);
  const zeds = over.zeds ?? [];
  return StateSchema.parse({
    ...base,
    player: { ...base.player, fatigue: over.fatigue ?? 0.2, thirst: 0.05 },
    threats: { countWithin20: zeds.length, noticedCount: 0, nearest: zeds.map((dist) => ({ dist, dir: 'N', noticed: false })) },
    inventory: { ...base.inventory, food: over.food ?? 2, drinks: over.food ?? 2 },
    world: { ...base.world, unlootedContainersNearby: over.containers ?? 4 },
    skill: over.skill ?? { name: 'wait', status: 'running', elapsedSec: 30 },
  });
}

function answer(probs: Partial<Record<JevSkill, number>>): JevAnswer {
  const probabilities = Object.fromEntries(JEV_SKILLS.map((s) => [s, probs[s] ?? 0.01])) as Record<JevSkill, number>;
  const choice = JEV_SKILLS.reduce((a, b) => (probabilities[b] > probabilities[a] ? b : a));
  return { choice, confidence: probabilities[choice], probabilities, danger: 0.1, model: 'jev-test', inputTokens: 100 };
}

const sleeping: GameState['skill'] = { name: 'sleep', status: 'running', elapsedSec: 40 };

describe('sleep usable or not (tsk_48)', () => {
  it('tired (the Tired icon, 0.7) with no zombie within 20: sleep is usable', () => {
    expect(SLEEP_FATIGUE_MIN).toBe(0.7);
    expect(unusableSkills(makeState({ fatigue: 0.75 })).has('sleep')).toBe(false);
    expect(unusableSkills(makeState({ fatigue: 0.99 })).has('sleep')).toBe(false);
  });

  it('not tired enough, or a zombie within 20 tiles: sleep is unusable', () => {
    expect(unusableSkills(makeState({ fatigue: 0.65 })).has('sleep')).toBe(true);
    expect(unusableSkills(makeState({ fatigue: 0.95, zeds: [18] })).has('sleep')).toBe(true);
    expect(unusableSkills(makeState({ fatigue: 0.65 }), 5, 0.6).has('sleep')).toBe(false); // SLEEP_FATIGUE_MIN 0.6
  });

  it('Jev picks sleep when not tired: a usable stand-in goes instead', () => {
    const s = makeState({ fatigue: 0.3 });
    const d = decide({ current: s.skill, answer: answer({ sleep: 0.5, loot: 0.3 }), threshold: 0.6, unusable: unusableSkills(s) });
    expect(d).toEqual({ act: true, skill: 'loot', reason: 'unusable' });
  });

  it('tired with nothing else to do: sleep is sent, not explore', () => {
    const s = makeState({ fatigue: 0.9, containers: 0, food: 0 });
    const unusable = unusableSkills(s);
    expect([...unusable].sort()).toEqual(['eat', 'fight', 'flee', 'loot', 'sneak']);
    expect(canExplore(s, unusable)).toBe(false);
    const d = decide({ current: s.skill, answer: answer({ sleep: 0.6 }), threshold: 0.6, unusable, canExplore: canExplore(s, unusable) });
    expect(d).toEqual({ act: true, skill: 'sleep', reason: 'idle' });
    // not tired: sleep is blocked too, so explore goes on as before
    const awake = makeState({ fatigue: 0.4, containers: 0, food: 0 });
    expect(canExplore(awake, unusableSkills(awake))).toBe(true);
  });
});

describe('while asleep (tsk_48)', () => {
  it('a zombie coming: flee or fight wake the survivor at once, under the switch confidence too', () => {
    const s = makeState({ fatigue: 0.8, zeds: [4], skill: sleeping }); // within 5: flee is usable
    const u = unusableSkills(s);
    expect(decide({ current: sleeping, answer: answer({ flee: 0.4, fight: 0.3 }), threshold: 0.6, unusable: u })).toEqual({
      act: true,
      skill: 'flee',
      reason: 'wake',
    });
    expect(decide({ current: sleeping, answer: answer({ fight: 0.45, flee: 0.3 }), threshold: 0.6, unusable: u })).toEqual({
      act: true,
      skill: 'fight',
      reason: 'wake',
    });
  });

  it('nothing else wakes it: loot or eat, even very sure, wait until it is rested', () => {
    const s = makeState({ fatigue: 0.5, skill: sleeping });
    const u = unusableSkills(s);
    expect(decide({ current: sleeping, answer: answer({ loot: 0.9 }), threshold: 0.6, unusable: u })).toEqual({ act: false, reason: 'asleep' });
    expect(decide({ current: sleeping, answer: answer({ eat: 0.8 }), threshold: 0.6, unusable: u })).toEqual({ act: false, reason: 'asleep' });
    expect(decide({ current: sleeping, answer: answer({ sleep: 0.7 }), threshold: 0.6, unusable: u })).toEqual({ act: false, reason: 'asleep' });
  });

  it('once sleep is done (rested or woken), the next pick goes', () => {
    const done: GameState['skill'] = { name: 'sleep', status: 'done', elapsedSec: 90 };
    expect(decide({ current: done, answer: answer({ loot: 0.5 }), threshold: 0.6 })).toEqual({ act: true, skill: 'loot', reason: 'idle' });
  });
});

describe('tiredness in the description (tsk_48)', () => {
  it('uses the game tired icon words', () => {
    expect(TIRED_LEVELS.map(([at]) => at)).toEqual([0.9, 0.8, 0.7, 0.6]);
    const line = (fatigue: number) => describeNeeds(makeState({ fatigue }))[0];
    expect(line(0.4)).toContain('tiredness 40% (not tired)');
    expect(line(0.65)).toContain('tiredness 65% (drowsy)');
    expect(line(0.75)).toContain('tiredness 75% (tired)');
    expect(line(0.85)).toContain('tiredness 85% (very tired)');
    expect(line(0.99)).toContain('tiredness 99% (ridiculously tired)');
  });

  it('Jev is told what sleep does', () => {
    expect(SKILL_CRITERIA.sleep).toMatch(/bed or sofa/);
    expect(SKILL_CRITERIA.sleep).toMatch(/wakes it/);
  });
});

describe('loadAutopilotConfig (tsk_48 setting)', () => {
  it('SLEEP_FATIGUE_MIN defaults to 0.7 and can be set', () => {
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k' }, '/b').settings.sleepFatigueMin).toBe(0.7);
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', SLEEP_FATIGUE_MIN: '0.8' }, '/b').settings.sleepFatigueMin).toBe(0.8);
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', SLEEP_FATIGUE_MIN: '2' }, '/b')).toThrow(/SLEEP_FATIGUE_MIN/);
  });
});
