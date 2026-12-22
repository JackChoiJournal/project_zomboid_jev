// M5 (tsk_39): cooldown for skills that fail at once, asking Jev less while a skill runs (flee
// still at once), and the new lines in the state description. Jev is a fake client.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAction } from '../src/action.js';
import { Autopilot, DEFAULT_SETTINGS, type DecisionRecord } from '../src/autopilot.js';
import { clearChange } from '../src/change.js';
import { decide, unusableSkills } from '../src/decide.js';
import { loadAutopilotConfig } from '../src/config.js';
import { describeContainers, describeNeeds, describeState, describeThreats } from '../src/describe.js';
import { JEV_SKILLS, type JevAnswer, type JevSkill } from '../src/jev.js';
import { StateSchema, type GameState } from '../src/state.js';
import { sampleState } from './fixtures.js';

type Over = {
  player?: Partial<GameState['player']>;
  threats?: GameState['threats'];
  inventory?: Partial<GameState['inventory']>;
  skill?: GameState['skill'];
};

function makeState(seq: number, over: Over = {}): GameState {
  const base = sampleState(seq);
  return StateSchema.parse({
    ...base,
    player: { ...base.player, ...over.player },
    threats: over.threats ?? base.threats,
    inventory: { ...base.inventory, ...over.inventory },
    skill: over.skill ?? base.skill,
  });
}

const run = (name: GameState['skill']['name'], elapsedSec = 2, status: GameState['skill']['status'] = 'running') => ({
  name,
  status,
  elapsedSec,
});
const calm = { countWithin20: 0, nearest: [] };
const zeds = (n: number, dist: number) => ({ countWithin20: n, nearest: [{ dist, dir: 'N' as const }] });

function answer(probs: Partial<Record<JevSkill, number>>, danger = 0.1): JevAnswer {
  const probabilities = Object.fromEntries(JEV_SKILLS.map((s) => [s, probs[s] ?? 0.01])) as Record<JevSkill, number>;
  const choice = JEV_SKILLS.reduce((a, b) => (probabilities[b] > probabilities[a] ? b : a));
  return { choice, confidence: probabilities[choice], probabilities, danger, model: 'jev-test', inputTokens: 100 };
}

describe('clearChange', () => {
  const base = makeState(1, { skill: run('loot'), threats: zeds(2, 8) });

  it('ignores small moves', () => {
    expect(clearChange(base, makeState(2, { skill: run('loot', 3), threats: zeds(3, 7.5) }))).toBeNull();
    expect(clearChange(base, makeState(2, { skill: run('loot', 3), threats: zeds(2, 9), player: { health: 0.8 } }))).toBeNull();
  });

  it('sees what could call for another skill', () => {
    expect(clearChange(base, makeState(2, { skill: run('loot', 3, 'done'), threats: zeds(2, 8) }))).toBe('skill');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: calm }))).toBe('zombie count');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(5, 8) }))).toBe('zombie count');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 5.9) }))).toBe('nearest zombie'); // 6-tile band
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 2.9) }))).toBe('nearest zombie');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 20.5) }))).toBe('nearest zombie');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 8), player: { health: 0.76 } }))).toBe('health');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 8), player: { bitten: true } }))).toBe('wound');
    expect(clearChange(base, makeState(2, { skill: run('loot'), threats: zeds(2, 8), inventory: { weapon: null } }))).toBe('weapon');
  });

  it('sees a zombie coming 2 tiles closer inside one band', () => {
    const far = makeState(1, { skill: run('loot'), threats: zeds(2, 19.5) });
    expect(clearChange(far, makeState(2, { skill: run('loot'), threats: zeds(2, 17.5) }))).toBe('nearest zombie');
  });
});

describe('unusable skills', () => {
  it('flee and fight need a zombie, loot a container, eat something to eat or drink', () => {
    const s = makeState(1);
    // sleep: zombies within 20 and not tired (tsk_48)
    expect([...unusableSkills(StateSchema.parse({ ...s, threats: { ...s.threats, noticedCount: 0 } }))]).toEqual(['sleep']);
    expect([...unusableSkills(s)]).toEqual(['sneak', 'sleep']); // an older mod without noticedCount cannot sneak
    const empty = makeState(1, { threats: calm, inventory: { food: 0, drinks: 0 } });
    expect([...unusableSkills(StateSchema.parse({ ...empty, world: { ...empty.world, unlootedContainersNearby: 0 } }))].sort()).toEqual(
      ['eat', 'fight', 'flee', 'loot', 'sleep', 'sneak'],
    );
  });

  it('a pick with nothing to work on goes to a usable stand-in, else wait (M5 run: fled from nobody)', () => {
    const probs = { flee: 0.45, fight: 0.05, loot: 0.1, eat: 0.4, sneak: 0, sleep: 0 };
    const a = { choice: 'flee' as const, confidence: 0.45, probabilities: probs };
    const unusable = unusableSkills(makeState(1, { threats: calm }));
    expect(decide({ current: run('wait', 10), answer: a, threshold: 0.6, unusable })).toEqual({ act: true, skill: 'eat', reason: 'unusable' });
    // eat cooling as well: nothing usable is likely enough -> already waiting, nothing sent
    expect(decide({ current: run('wait', 10), answer: a, threshold: 0.6, unusable, cooling: new Set(['eat']) })).toEqual({
      act: false,
      reason: 'unusable',
    });
    // with a zombie near, flee goes as chosen
    expect(decide({ current: run('wait', 10), answer: a, threshold: 0.6, unusable: new Set() })).toEqual({ act: true, skill: 'flee', reason: 'idle' });
  });
});

describe('containers up to 40 tiles off (tsk_43)', () => {
  const at = (n: number, d: number | null) => {
    const s = makeState(1);
    return StateSchema.parse({ ...s, world: { ...s.world, unlootedContainersNearby: n, nearestContainerTiles: d } });
  };

  it('a container 25 tiles off keeps loot usable, and the description says how far', () => {
    expect(unusableSkills(at(2, 25.4)).has('loot')).toBe(false);
    expect(describeContainers(at(2, 25.4))).toBe('No unsearched container within 8 tiles; 2 unsearched containers within 40 tiles, the nearest 25 tiles away.');
    expect(describeContainers(at(3, 2.6))).toBe('3 unsearched containers nearby, the nearest 3 tiles away.');
    expect(describeContainers(at(0, null))).toBe('No unsearched container within 40 tiles.');
    expect(unusableSkills(at(0, null)).has('loot')).toBe(true);
    expect(describeState(at(2, 25.4))).toContain('Outdoors, 21:00, night. No unsearched container within 8 tiles;');
  });
});

describe('hungry or thirsty: the description names the wider search (tsk_44, cnv_154)', () => {
  it('says 100 tiles for containers and 60 for water when state.json says so; 40 and 20 without the fields', () => {
    const s = makeState(1, { player: { hunger: 0.47, thirst: 0.55 }, inventory: { food: 0, drinks: 0 } });
    const wide = StateSchema.parse({
      ...s,
      world: { ...s.world, unlootedContainersNearby: 0, nearestContainerTiles: null, containerSearchTiles: 100, waterSearchTiles: 60 },
    });
    expect(describeContainers(wide)).toBe('No unsearched container within 100 tiles.');
    expect(describeNeeds(wide)).toContain('No clean water (sink, tap, bath or barrel) within 60 tiles.');
    const found = StateSchema.parse({ ...wide, world: { ...wide.world, unlootedContainersNearby: 1, nearestContainerTiles: 90 } });
    expect(describeContainers(found)).toBe('No unsearched container within 8 tiles; 1 unsearched container within 100 tiles, the nearest 90 tiles away.');
    expect(unusableSkills(found).has('loot')).toBe(false);
  });
});

describe('hunger, thirst and water (tsk_44)', () => {
  const st = (hunger: number, thirst: number, food: number, drinks: number, water: number | null = null) => {
    const s = makeState(1, { player: { hunger, thirst }, inventory: { food, drinks } });
    return StateSchema.parse({ ...s, world: { ...s.world, waterSourceTiles: water } });
  };

  it('uses the game icon words and says when nothing is carried for the need', () => {
    // Jack's run: hunger 45%, thirst 53%, nothing carried, no water near
    expect(describeNeeds(st(0.45, 0.53, 0, 0))).toEqual([
      'Hunger 45% (hungry), thirst 53% (thirsty), tiredness 40% (not tired), panic 60%.',
      'Carrying 0 food items and 0 drinks.',
      'Hungry and carrying no food; thirsty and carrying no drink.',
      'No clean water (sink, tap, bath or barrel) within 20 tiles.',
    ]);
    expect(describeNeeds(st(0.75, 0.05, 2, 0))).toEqual([
      'Hunger 75% (starving), thirst 5% (not thirsty), tiredness 40% (not tired), panic 60%.',
      'Carrying 2 food items and 0 drinks.',
    ]);
    expect(describeNeeds(st(0.1, 0.3, 0, 0, 5.6))).toEqual([
      'Hunger 10% (not hungry), thirst 30% (thirsty), tiredness 40% (not tired), panic 60%.',
      'Carrying 0 food items and 0 drinks.',
      'Thirsty and carrying no drink.',
      'Clean water (sink, tap, bath or barrel) 6 tiles away; eat drinks from it.',
    ]);
    expect(describeState(st(0.5, 0.3, 0, 1))).toContain('Hunger 50% (very hungry), thirst 30% (thirsty)');
  });

  it('eat is usable with nothing carried when thirsty and clean water is near', () => {
    expect(unusableSkills(st(0.1, 0.3, 0, 0, 6)).has('eat')).toBe(false);
    expect(unusableSkills(st(0.1, 0.3, 0, 0, null)).has('eat')).toBe(true);
    expect(unusableSkills(st(0.5, 0.1, 0, 0, 6)).has('eat')).toBe(true); // water only helps thirst
  });
});

describe('describeState (M5 lines)', () => {
  it('lists the skills cooling down', () => {
    const text = describeState(makeState(1), { cooling: new Map<JevSkill, number>([['eat', 28], ['loot', 4]]) });
    expect(text.split('\n').at(-1)).toBe('Just failed at once, so it will not be run for now: eat (28 s), loot (4 s).');
  });

  it('says the zombies keep following after 3 flees in a row', () => {
    expect(describeState(makeState(1), { fleesInARow: 2 })).not.toMatch(/fled/);
    expect(describeState(makeState(1), { fleesInARow: 4 })).toMatch(/Has fled 4 times in a row and the zombies are still within 20 tiles\./);
    expect(describeState(makeState(1, { threats: calm }), { fleesInARow: 4 })).not.toMatch(/fled/);
  });

  it('calls zombies past 12 tiles far away', () => {
    expect(describeThreats(makeState(1, { threats: zeds(1, 18.9) }))).toMatch(/All of them are far away \(more than 12 tiles\)\.$/);
    expect(describeThreats(makeState(1, { threats: zeds(1, 9) }))).not.toMatch(/far away/);
  });

  it('adds nothing without history', () => {
    expect(describeState(makeState(1))).toBe(describeState(makeState(1), { cooling: new Map(), fleesInARow: 0 }));
  });
});

describe('Autopilot (M5)', () => {
  let dir: string;
  let actionFile: string;
  let logFile: string;
  let clock: number;
  let next: JevAnswer;
  let calls: number;
  let descriptions: string[];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-m5-'));
    actionFile = path.join(dir, 'JevPlays', 'action.txt');
    logFile = path.join(dir, 'logs', 'decisions.jsonl');
    clock = 1_800_000_000_000;
    calls = 0;
    descriptions = [];
    next = answer({ loot: 0.9 });
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function started(settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
    const ap = new Autopilot({
      client: {
        async ask(description) {
          calls += 1;
          descriptions.push(description);
          return next;
        },
      },
      actionFile,
      logFile,
      settings: { ...DEFAULT_SETTINGS, ...settings },
      now: () => clock,
      print: () => {},
    });
    expect(await ap.onState(makeState(1))).toBe('first-state');
    clock += 1000;
    return ap;
  }

  async function sent(): Promise<string | null> {
    try {
      const r = parseAction(await readFile(actionFile, 'utf8'), null);
      return r.kind === 'ok' ? r.command.skill : null;
    } catch {
      return null;
    }
  }

  async function last(): Promise<DecisionRecord> {
    const lines = (await readFile(logFile, 'utf8')).trim().split('\n');
    return JSON.parse(lines.at(-1)!) as DecisionRecord;
  }

  it('ends the eat <-> loot back-and-forth: cooling skills are not sent, and wait is when nothing likely is left', async () => {
    const ap = await started();
    next = answer({ eat: 0.94, loot: 0.04 });

    // eat failed at once: eat cools; loot at .04 is too unlikely to stand in -> wait
    expect(await ap.onState(makeState(2, { threats: calm, skill: run('eat', 0, 'failed') }))).toBe('asked');
    expect(await sent()).toBe('wait');
    expect((await last()).decision).toEqual({ act: true, skill: 'wait', reason: 'cooldown' });
    expect(descriptions.at(-1)).toMatch(/Just failed at once, so it will not be run for now: eat \(30 s\)\./);

    // waiting, Jev still says eat: nothing is sent, and it is asked only every waitReaskMs
    clock += 3000;
    expect(await ap.onState(makeState(3, { threats: calm, skill: run('wait', 0) }))).toBe('steady');
    clock += 8000;
    expect(await ap.onState(makeState(4, { threats: calm, skill: run('wait', 11) }))).toBe('asked');
    expect((await last()).decision).toEqual({ act: false, reason: 'cooldown' });

    // after the cooldown eat may be tried again
    clock += 20_000;
    expect(await ap.onState(makeState(5, { threats: calm, skill: run('wait', 31) }))).toBe('asked');
    expect(await sent()).toBe('eat');
    expect(ap.cooling().size).toBe(0);
  });

  it('a skill that failed after running a while does not cool', async () => {
    const ap = await started();
    next = answer({ loot: 0.8 });
    await ap.onState(makeState(2, { threats: calm, skill: run('loot', 9, 'failed') }));
    expect(ap.cooling().size).toBe(0);
    expect(await sent()).toBe('loot');
  });

  it('while a skill runs and nothing changes, asks once per reaskMs instead of every state', async () => {
    const ap = await started();
    next = answer({ loot: 0.9 });
    expect(await ap.onState(makeState(2, { threats: calm, skill: run('wait', 30) }))).toBe('asked'); // writes loot
    const results: string[] = [];
    for (let i = 0; i < 10; i++) {
      clock += 1000;
      results.push(await ap.onState(makeState(3 + i, { threats: calm, skill: run('loot', i) })));
    }
    // 10 states in 10 s: asked at 5 s and 10 s only (it was 10 asks before M5)
    expect(results.filter((r) => r === 'asked')).toHaveLength(2);
    expect(results.filter((r) => r === 'steady')).toHaveLength(8);
    expect(calls).toBe(3);
  });

  it('flee is still immediate: a zombie coming within 3 tiles is asked about on the next state and flee is sent', async () => {
    const ap = await started();
    next = answer({ loot: 0.9 });
    await ap.onState(makeState(2, { threats: zeds(1, 15), skill: run('wait', 30) })); // writes loot
    clock += 1000;
    expect(await ap.onState(makeState(3, { threats: zeds(1, 15), skill: run('loot', 0) }))).toBe('steady');

    next = answer({ flee: 0.35, fight: 0.3, loot: 0.3 });
    clock += 600; // just past the 500 ms rate limit, far inside reaskMs
    expect(await ap.onState(makeState(4, { threats: zeds(3, 2.5), skill: run('loot', 1) }))).toBe('asked');
    expect(await sent()).toBe('flee');
    expect((await last()).decision).toEqual({ act: true, skill: 'flee', reason: 'flee' });
  });

  it('counts flees in a row while zombies stay near, and tells Jev', async () => {
    const ap = await started();
    next = answer({ flee: 0.7 });
    for (let i = 0; i < 4; i++) {
      clock += 6000;
      await ap.onState(makeState(2 + i, { threats: zeds(4, 4), skill: run('flee', 5, 'done') }));
    }
    expect(descriptions.at(-1)).toMatch(/Has fled 3 times in a row/);
    clock += 6000;
    await ap.onState(makeState(10, { threats: calm, skill: run('flee', 5, 'done') }));
    expect(descriptions.at(-1)).not.toMatch(/fled/);
  });
});

describe('loadAutopilotConfig (M5 settings)', () => {
  it('has the M5 defaults and takes overrides', () => {
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k' }, '/b').settings).toMatchObject({
      cooldownMs: 30000,
      minFallbackProbability: 0.2,
      reaskMs: 5000,
      waitReaskMs: 10000,
    });
    const s = loadAutopilotConfig(
      { TYPESAFE_API_KEY: 'k', SKILL_COOLDOWN_SEC: '10', FALLBACK_MIN_PROBABILITY: '0.3', REASK_SEC: '3', WAIT_REASK_SEC: '20' },
      '/b',
    ).settings;
    expect(s).toMatchObject({ cooldownMs: 10000, minFallbackProbability: 0.3, reaskMs: 3000, waitReaskMs: 20000 });
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', REASK_SEC: '0.1' }, '/b')).toThrow(/REASK_SEC/);
  });
});
