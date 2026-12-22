// tsk_45 (Jack's "A+B" in cnv_146): zombies that noticed the survivor apart from those that have not;
// flee unusable when none noticed and none is close; sneak as Jev's fifth skill. Jev is a fake client.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseAction } from '../src/action.js';
import { Autopilot, DEFAULT_SETTINGS, type DecisionRecord } from '../src/autopilot.js';
import { clearChange } from '../src/change.js';
import { loadAutopilotConfig } from '../src/config.js';
import { decide, unusableSkills } from '../src/decide.js';
import { describeThreats } from '../src/describe.js';
import { canExplore } from '../src/explore.js';
import { JEV_SKILLS, SKILL_CRITERIA, type JevAnswer, type JevSkill } from '../src/jev.js';
import { StateSchema, type GameState } from '../src/state.js';
import { sampleState } from './fixtures.js';

type Z = { dist: number; dir?: GameState['threats']['nearest'][number]['dir']; noticed?: boolean };
type Over = {
  zeds?: Z[];
  containers?: number;
  skill?: GameState['skill'];
  inventory?: Partial<GameState['inventory']>;
};

/** Zombies as given (noticedCount from their flags), 4 containers near by default. */
function makeState(seq: number, over: Over = {}): GameState {
  const base = sampleState(seq);
  const zeds = over.zeds ?? [];
  return StateSchema.parse({
    ...base,
    threats: {
      countWithin20: zeds.length,
      noticedCount: zeds.filter((z) => z.noticed).length,
      nearest: zeds.map((z) => ({ dist: z.dist, dir: z.dir ?? 'N', noticed: z.noticed ?? false })),
    },
    inventory: { ...base.inventory, ...over.inventory },
    world: { ...base.world, unlootedContainersNearby: over.containers ?? 4 },
    skill: over.skill ?? { name: 'wait', status: 'running', elapsedSec: 30 },
  });
}

const run = (name: GameState['skill']['name'], elapsedSec = 2, status: GameState['skill']['status'] = 'running') => ({
  name,
  status,
  elapsedSec,
});

function answer(probs: Partial<Record<JevSkill, number>>): JevAnswer {
  const probabilities = Object.fromEntries(JEV_SKILLS.map((s) => [s, probs[s] ?? 0.01])) as Record<JevSkill, number>;
  const choice = JEV_SKILLS.reduce((a, b) => (probabilities[b] > probabilities[a] ? b : a));
  return { choice, confidence: probabilities[choice], probabilities, danger: 0.1, model: 'jev-test', inputTokens: 100 };
}

describe('describing zombies that noticed the survivor (tsk_45)', () => {
  it('says when none has noticed', () => {
    const s = makeState(1, { zeds: [{ dist: 9, dir: 'N' }, { dist: 11, dir: 'E' }, { dist: 14, dir: 'S' }] });
    expect(describeThreats(s)).toBe(
      'Zombies: 3 zombies within 20 tiles, none has noticed the survivor. Nearest: 9.0 tiles north, 11.0 tiles east, 14.0 tiles south.',
    );
  });

  it('says which ones are coming and which have not noticed', () => {
    const s = makeState(1, { zeds: [{ dist: 4, dir: 'S', noticed: true }, { dist: 9, dir: 'N' }] });
    expect(describeThreats(s)).toBe(
      'Zombies: 2 zombies within 20 tiles. 1 has noticed the survivor and is coming: 4.0 tiles south. 1 has not noticed it: 9.0 tiles north.',
    );
    const all = makeState(1, { zeds: [{ dist: 2.5, noticed: true }, { dist: 3.5, noticed: true }] });
    expect(describeThreats(all)).toBe(
      'Zombies: 2 zombies within 20 tiles. 2 have noticed the survivor and are coming: 2.5 tiles north, 3.5 tiles north. 1 zombie within 3 tiles.',
    );
  });

  it('an older mod without the field keeps the old sentence', () => {
    const s = StateSchema.parse(sampleState(1));
    expect(describeThreats(s)).toMatch(/^Zombies: \d+ zombies? within 20 tiles\. Nearest:/);
  });
});

describe('flee and sneak usable or not (tsk_45)', () => {
  it('no zombie noticed and none within 5 tiles: flee is unusable, sneak is usable', () => {
    const u = unusableSkills(makeState(1, { zeds: [{ dist: 9 }, { dist: 12 }] }));
    expect(u.has('flee')).toBe(true);
    expect(u.has('sneak')).toBe(false);
    expect(u.has('fight')).toBe(false);
  });

  it('an unnoticed zombie very close, or one that noticed: flee is usable', () => {
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 4.5 }] })).has('flee')).toBe(false);
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 15, noticed: true }] })).has('flee')).toBe(false);
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 9 }] }), 10).has('flee')).toBe(false); // UNNOTICED_SAFE_TILES 10
  });

  it('sneak needs a zombie near, none noticing, and a container', () => {
    expect(unusableSkills(makeState(1)).has('sneak')).toBe(true);
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 9, noticed: true }] })).has('sneak')).toBe(true);
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 9 }], containers: 0 })).has('sneak')).toBe(true);
    expect(unusableSkills(makeState(1, { zeds: [{ dist: 9 }] })).has('sneak')).toBe(false);
  });

  it('Jev picks flee from unnoticed zombies: loot or sneak stands in', () => {
    const s = makeState(1, { zeds: [{ dist: 9 }] });
    const a = answer({ flee: 0.5, loot: 0.3, sneak: 0.15, sleep: 0 });
    expect(decide({ current: run('wait', 30), answer: a, threshold: 0.6, unusable: unusableSkills(s) })).toEqual({
      act: true,
      skill: 'loot',
      reason: 'unusable',
    });
  });

  it('Jack cnv_132 msg_29: one unnoticed zombie at the 20-tile edge no longer makes loot and flee take turns', () => {
    // on d974826 (no noticed flags): loot walked toward a zombie at 17-20 tiles, Jev picked flee, flee ended
    // after 1 s once it was past 20 tiles, loot started again: about every 8 s. With the flags, loot goes on.
    const s = makeState(1, { zeds: [{ dist: 17.3, dir: 'NW' }], skill: run('loot', 3) });
    const a = answer({ flee: 0.4, loot: 0.35, eat: 0.1, sneak: 0.1, sleep: 0 });
    expect(decide({ current: s.skill, answer: a, threshold: 0.6, unusable: unusableSkills(s) })).toEqual({
      act: false,
      reason: 'unusable',
    });
    // the same state from the older mod still flees, as before
    const old = StateSchema.parse({ ...s, threats: { countWithin20: 1, nearest: [{ dist: 17.3, dir: 'NW' }] } });
    expect(unusableSkills(old).has('flee')).toBe(false);
    expect(unusableSkills(old).has('sneak')).toBe(true);
  });

  it('a zombie coming: flee at once, also over a running sneak', () => {
    const s = makeState(1, { zeds: [{ dist: 6, noticed: true }], skill: run('sneak', 4) });
    const a = answer({ flee: 0.4, fight: 0.35, sneak: 0.2, sleep: 0 });
    // noticed while sneaking counts as idle, so the reason is idle; without that rule it is flee
    expect(decide({ current: s.skill, answer: a, threshold: 0.6, unusable: unusableSkills(s), noticed: true })).toEqual({
      act: true,
      skill: 'flee',
      reason: 'idle',
    });
    expect(decide({ current: s.skill, answer: a, threshold: 0.6, unusable: unusableSkills(s) })).toEqual({
      act: true,
      skill: 'flee',
      reason: 'flee',
    });
  });

  it('noticed while sneaking: fight takes over too, even under the switch confidence', () => {
    const s = makeState(1, { zeds: [{ dist: 3, noticed: true }], skill: run('sneak', 4) });
    const a = answer({ fight: 0.45, flee: 0.3 });
    expect(decide({ current: s.skill, answer: a, threshold: 0.6, unusable: unusableSkills(s), noticed: true })).toEqual({
      act: true,
      skill: 'fight',
      reason: 'idle',
    });
    // not noticed: a running sneak is only left for a confident switch
    expect(decide({ current: s.skill, answer: a, threshold: 0.6, unusable: new Set() })).toEqual({
      act: false,
      reason: 'low-confidence',
    });
  });

  it('a zombie noticing the survivor is a clear change', () => {
    const prev = makeState(1, { zeds: [{ dist: 9 }], skill: run('sneak', 3) });
    expect(clearChange(prev, makeState(2, { zeds: [{ dist: 9 }], skill: run('sneak', 4) }))).toBeNull();
    expect(clearChange(prev, makeState(2, { zeds: [{ dist: 9, noticed: true }], skill: run('sneak', 4) }))).toBe('noticed');
  });

  it('explore goes on past unnoticed zombies that are not close, not past one coming', () => {
    const far = makeState(1, { zeds: [{ dist: 12 }], containers: 0, inventory: { food: 0, drinks: 0 } });
    expect(canExplore(far, unusableSkills(far))).toBe(true);
    const coming = makeState(1, { zeds: [{ dist: 12, noticed: true }], containers: 0, inventory: { food: 0, drinks: 0 } });
    expect(canExplore(coming, new Set([...unusableSkills(coming), 'fight', 'flee']))).toBe(false);
  });

  it('Jev is told what sneak does', () => {
    expect(SKILL_CRITERIA.sneak).toMatch(/Crouch/);
    expect(JEV_SKILLS).toContain('sneak');
  });
});

describe('Autopilot with unnoticed zombies (tsk_45)', () => {
  let dir: string;
  let actionFile: string;
  let logFile: string;
  let clock: number;
  let next: JevAnswer;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-sneak-'));
    actionFile = path.join(dir, 'JevPlays', 'action.txt');
    logFile = path.join(dir, 'logs', 'decisions.jsonl');
    clock = 1_800_000_000_000;
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function started() {
    const ap = new Autopilot({
      client: { ask: async () => next },
      actionFile,
      logFile,
      settings: DEFAULT_SETTINGS,
      now: () => clock,
      print: () => {},
    });
    next = answer({ loot: 0.6 });
    expect(await ap.onState(makeState(1))).toBe('first-state');
    clock += 1000;
    return ap;
  }
  const sent = async () => {
    const r = parseAction(await readFile(actionFile, 'utf8'), null);
    return r.kind === 'ok' ? r.command.skill : null;
  };
  const last = async () => JSON.parse((await readFile(logFile, 'utf8')).trim().split('\n').at(-1)!) as DecisionRecord;

  it('does not flee from zombies that have not noticed; sneaks; flees once one notices', async () => {
    const ap = await started();
    next = answer({ flee: 0.45, sneak: 0.4, loot: 0.1 });
    await ap.onState(makeState(2, { zeds: [{ dist: 9 }, { dist: 13 }] }));
    expect(await sent()).toBe('sneak');
    expect((await last()).decision).toEqual({ act: true, skill: 'sneak', reason: 'unusable' });
    expect((await last()).state.noticed).toBe(0);

    clock += 1000;
    expect(await ap.onState(makeState(3, { zeds: [{ dist: 9 }, { dist: 13 }], skill: run('sneak', 1) }))).toBe('steady');

    next = answer({ flee: 0.4, fight: 0.3, sneak: 0.2, sleep: 0 });
    clock += 600;
    expect(await ap.onState(makeState(4, { zeds: [{ dist: 8, noticed: true }, { dist: 13 }], skill: run('sneak', 2) }))).toBe('asked');
    expect(await sent()).toBe('flee');
  });
});

describe('loadAutopilotConfig (tsk_45 setting)', () => {
  it('UNNOTICED_SAFE_TILES defaults to 5 and can be set', () => {
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k' }, '/b').settings.unnoticedSafeTiles).toBe(5);
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', UNNOTICED_SAFE_TILES: '8' }, '/b').settings.unnoticedSafeTiles).toBe(8);
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', UNNOTICED_SAFE_TILES: '-1' }, '/b')).toThrow(/UNNOTICED_SAFE_TILES/);
  });
});
