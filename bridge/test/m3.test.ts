// M3 (tsk_34): the state description, the switch rule, the Jev answer check and the autopilot
// loop. Jev is a fake client here: no test calls the real API.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatAction, parseAction } from '../src/action.js';
import { Autopilot, DEFAULT_SETTINGS, formatDecisionLine, type DecisionRecord } from '../src/autopilot.js';
import { ConfigError, loadAutopilotConfig } from '../src/config.js';
import { decide } from '../src/decide.js';
import { describeState, describeWeapon } from '../src/describe.js';
import { JEV_SKILLS, SKILL_CRITERIA, toJevAnswer, type JevAnswer, type JevClient, type JevSkill } from '../src/jev.js';
import { StateSchema, type GameState } from '../src/state.js';
import { formatTestkit, isHordeCount, parseTestkit } from '../src/testkit.js';
import { sampleState } from './fixtures.js';

type Over = {
  player?: Partial<GameState['player']>;
  threats?: GameState['threats'];
  inventory?: Partial<GameState['inventory']>;
  skill?: GameState['skill'];
  scenarioRunning?: boolean;
};

function makeState(seq: number, over: Over = {}): GameState {
  const base = sampleState(seq);
  return StateSchema.parse({
    ...base,
    player: { ...base.player, ...over.player },
    threats: over.threats ?? base.threats,
    inventory: { ...base.inventory, ...over.inventory },
    skill: over.skill ?? base.skill,
    ...(over.scenarioRunning !== undefined ? { scenarioRunning: over.scenarioRunning } : {}),
  });
}

function answer(choice: JevSkill, confidence = 0.8, danger = 0.3): JevAnswer {
  const probabilities = Object.fromEntries(JEV_SKILLS.map((s) => [s, s === choice ? confidence : (1 - confidence) / 3])) as Record<
    JevSkill,
    number
  >;
  return { choice, confidence, probabilities, danger, model: 'jev-test', inputTokens: 120 };
}

describe('describeState', () => {
  it('says zombie count and directions, health, weapon and condition in plain words', () => {
    const text = describeState(makeState(1));
    expect(text).toContain('Health: 82% (injured, not bitten).');
    expect(text).toContain('Zombies: 7 zombies within 20 tiles. Nearest: 3.2 tiles north, 5.8 tiles north-east.');
    expect(text).toContain('Weapon: Baseball Bat in hand, condition 70%.');
    expect(text).toContain('Carrying 2 food items and 1 drink.');
    expect(text).toContain('Outdoors, 21:00, night. 4 unsearched containers nearby.');
    expect(text).toContain('Current skill: wait, running for 6 s.');
    expect(text).not.toMatch(/10612|9876/); // no raw coordinates
  });

  it('flags zombies within 3 tiles, a bite, low health and an almost broken weapon', () => {
    const text = describeState(
      makeState(1, {
        player: { health: 0.25, bitten: true },
        threats: { countWithin20: 15, nearest: [{ dist: 1.2, dir: 'S' }, { dist: 2.5, dir: 'SW' }, { dist: 4, dir: 'W' }] },
        inventory: { weaponCondition: 0.1 },
      }),
    );
    expect(text).toContain('Health: 25% (injured, BITTEN).');
    expect(text).toContain('15 zombies within 20 tiles');
    expect(text).toContain('2 zombies within 3 tiles.');
    expect(text).toContain('condition 10% (almost broken)');
  });

  it('says when no zombie is near, when skills are done, and what weapon fight could take up', () => {
    const text = describeState(
      makeState(1, { threats: { countWithin20: 0, nearest: [] }, skill: { name: 'loot', status: 'done', elapsedSec: 12 } }),
    );
    expect(text).toContain('Zombies: none within 20 tiles.');
    expect(text).toContain('Current skill: loot, done after 12 s.');
    expect(describeWeapon(makeState(1, { inventory: { weapon: null, weaponCondition: null, meleeWeapons: 2 } }))).toBe(
      'Weapon: nothing in hand; 2 melee weapons in the bag (fight equips the best one).',
    );
    expect(describeWeapon(makeState(1, { inventory: { weapon: null, weaponCondition: null, meleeWeapons: 0 } }))).toMatch(
      /^Weapon: none in hand and no melee weapon in the bag/,
    );
  });
});

describe('decide (the switch rule)', () => {
  const T = 0.6;
  const running = (name: GameState['skill']['name']) => ({ name, status: 'running' as const, elapsedSec: 3 });
  const ans = (choice: JevSkill, confidence: number, probabilities?: Record<JevSkill, number>) => ({
    choice,
    confidence,
    probabilities: probabilities ?? answer(choice, confidence).probabilities,
  });
  const d = (current: GameState['skill'], a: ReturnType<typeof ans>, threshold = T, cooling: JevSkill[] = []) =>
    decide({ current, answer: a, threshold, cooling: new Set(cooling) });

  it('takes Jev`s choice when the skill is done or failed, whatever the confidence', () => {
    expect(d({ name: 'loot', status: 'done', elapsedSec: 5 }, ans('eat', 0.3))).toEqual({ act: true, skill: 'eat', reason: 'idle' });
    expect(d({ name: 'fight', status: 'failed', elapsedSec: 20 }, ans('fight', 0.3))).toEqual({ act: true, skill: 'fight', reason: 'idle' });
  });

  it('treats a running wait as idle', () => {
    expect(d(running('wait'), ans('loot', 0.2))).toEqual({ act: true, skill: 'loot', reason: 'idle' });
  });

  it('switches a running skill only to a different one at or above the threshold', () => {
    expect(d(running('loot'), ans('loot', 0.99))).toEqual({ act: false, reason: 'same' });
    expect(d(running('loot'), ans('fight', 0.59))).toEqual({ act: false, reason: 'low-confidence' });
    expect(d(running('loot'), ans('fight', 0.6))).toEqual({ act: true, skill: 'fight', reason: 'switch' });
    expect(d(running('loot'), ans('fight', 0.59), 0.5)).toEqual({ act: true, skill: 'fight', reason: 'switch' });
  });

  it('always runs flee at once, even at low confidence', () => {
    expect(d(running('fight'), ans('flee', 0.3))).toEqual({ act: true, skill: 'flee', reason: 'flee' });
    expect(d(running('flee'), ans('flee', 0.3))).toEqual({ act: false, reason: 'same' });
  });

  it('M5: a cooling choice goes to Jev`s next likely skill that is not cooling', () => {
    const probs = { flee: 0.01, fight: 0.01, loot: 0.4, eat: 0.58, sneak: 0, sleep: 0 };
    expect(d({ name: 'eat', status: 'failed', elapsedSec: 0 }, ans('eat', 0.58, probs), T, ['eat'])).toEqual({
      act: true,
      skill: 'loot',
      reason: 'cooldown',
    });
  });

  it('M5: the eat <-> loot swap ends in wait when every likely skill is cooling', () => {
    // the log of tsk_37: eat .94, loot .04, both failing at once
    const probs = { flee: 0.01, fight: 0.01, loot: 0.04, eat: 0.94, sneak: 0, sleep: 0 };
    expect(d({ name: 'loot', status: 'failed', elapsedSec: 0 }, ans('eat', 0.94, probs), T, ['eat', 'loot'])).toEqual({
      act: true,
      skill: 'wait',
      reason: 'cooldown',
    });
    // only eat cooling: loot at .04 and flee at .01 are too unlikely to stand in -> wait, not flee
    expect(d({ name: 'eat', status: 'failed', elapsedSec: 0 }, ans('eat', 0.94, probs), T, ['eat'])).toEqual({
      act: true,
      skill: 'wait',
      reason: 'cooldown',
    });
    // already waiting: nothing to send
    expect(d(running('wait'), ans('eat', 0.94, probs), T, ['eat', 'loot'])).toEqual({ act: false, reason: 'cooldown' });
    // a running skill is not stopped for wait
    expect(d(running('fight'), ans('eat', 0.94, probs), T, ['eat'])).toEqual({ act: false, reason: 'cooldown' });
  });

  it('M5: a cooling flee stands in with fight when Jev finds fight likely enough', () => {
    const probs = { flee: 0.65, fight: 0.3, loot: 0.02, eat: 0.03, sneak: 0, sleep: 0 };
    expect(d({ name: 'flee', status: 'failed', elapsedSec: 0 }, ans('flee', 0.65, probs), T, ['flee'])).toEqual({
      act: true,
      skill: 'fight',
      reason: 'cooldown',
    });
  });
});

describe('toJevAnswer (the SDK result shape)', () => {
  const raw = {
    model: 'jev-1',
    usage: { input_tokens: 150, output_tokens: 0 },
    answers: {
      skill: { type: 'choice', choice: 'flee', confidence: 0.7, probabilities: { flee: 0.7, fight: 0.2, loot: 0.05, eat: 0.05, sneak: 0, sleep: 0 } },
      danger: { type: 'noul', noul: 0.9 },
    },
  };

  it('keeps the choice, confidence, probabilities, danger and tokens', () => {
    expect(toJevAnswer(raw)).toEqual({
      choice: 'flee',
      confidence: 0.7,
      probabilities: { flee: 0.7, fight: 0.2, loot: 0.05, eat: 0.05, sneak: 0, sleep: 0 },
      danger: 0.9,
      model: 'jev-1',
      inputTokens: 150,
    });
  });

  it('rejects an unknown skill or a missing probability', () => {
    expect(() => toJevAnswer({ ...raw, answers: { ...raw.answers, skill: { ...raw.answers.skill, choice: 'dance' } } })).toThrow(
      /unknown skill/,
    );
    expect(() =>
      toJevAnswer({
        ...raw,
        answers: { ...raw.answers, skill: { ...raw.answers.skill, probabilities: { flee: 1, fight: 0, loot: 0 } } },
      }),
    ).toThrow(/no probability for eat/);
  });

  it('describes all six skills (sneak since tsk_45, sleep since tsk_48), and wait is not one of them', () => {
    expect(Object.keys(SKILL_CRITERIA)).toEqual(['flee', 'fight', 'loot', 'eat', 'sneak', 'sleep']);
    expect(JEV_SKILLS).not.toContain('wait');
  });
});

describe('Autopilot', () => {
  let dir: string;
  let actionFile: string;
  let logFile: string;
  let clock: number;
  let lines: string[];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-m3-'));
    actionFile = path.join(dir, 'Lua', 'JevPlays', 'action.txt');
    logFile = path.join(dir, 'logs', 'decisions.jsonl');
    clock = 1_000_000;
    lines = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  function fakeClient(reply: (n: number) => Promise<JevAnswer> | JevAnswer) {
    const client: JevClient & { calls: number } = {
      calls: 0,
      async ask() {
        client.calls += 1;
        return reply(client.calls);
      },
    };
    return client;
  }

  function pilot(client: JevClient, settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
    return new Autopilot({
      client,
      actionFile,
      logFile,
      settings: { ...DEFAULT_SETTINGS, ...settings },
      now: () => clock,
      print: (l) => lines.push(l),
    });
  }

  async function action() {
    const r = parseAction(await readFile(actionFile, 'utf8'), null);
    if (r.kind !== 'ok') throw new Error(`action.txt: ${r.kind}`);
    return { ...r.command, text: await readFile(actionFile, 'utf8') };
  }

  async function records(): Promise<DecisionRecord[]> {
    try {
      return (await readFile(logFile, 'utf8'))
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as DecisionRecord);
    } catch {
      return [];
    }
  }

  /** The state already in the file at start is only a baseline; this gets past it. */
  async function started(client: JevClient, settings: Partial<typeof DEFAULT_SETTINGS> = {}) {
    const ap = pilot(client, settings);
    expect(await ap.onState(makeState(1))).toBe('first-state');
    clock += 1000;
    return ap;
  }

  it('does not ask about the state already there at start; then asks, writes action.txt and logs', async () => {
    const client = fakeClient(() => answer('loot', 0.55, 0.2));
    const ap = await started(client);
    expect(client.calls).toBe(0);

    expect(await ap.onState(makeState(2))).toBe('asked');
    expect(client.calls).toBe(1);
    const cmd = await action();
    expect(cmd.skill).toBe('loot'); // wait was running: idle, so even 0.55 is taken
    expect(cmd.text).toMatch(/^seq=\d+\nskill=loot\nconfidence=0\.55\nsource=jev\n$/);

    const [r] = await records();
    expect(r).toMatchObject({
      kind: 'decision',
      state: { seq: 2, health: 0.82, zombies: 7, nearest: 3.2, weapon: 'Baseball Bat', weaponCondition: 0.7, skill: 'wait/running' },
      jev: { choice: 'loot', confidence: 0.55, danger: 0.2, probabilities: { flee: 0.15, fight: 0.15, loot: 0.55, eat: 0.15, sneak: 0.15, sleep: 0.15 } },
      error: null,
      decision: { act: true, skill: 'loot', reason: 'idle' },
      action: { seq: cmd.seq, skill: 'loot' },
      failuresInARow: 0,
    });
    expect(typeof r!.latencyMs).toBe('number');
    expect(r!.description).toContain('Zombies: 7 zombies within 20 tiles');
    expect(new Date(r!.time).getTime()).toBe(clock);
    expect(lines.at(-1)).toMatch(
      /^\[jev\] #2 hp 82% zeds 7 \(3\.2\) Baseball Bat 70% \| flee \.15 fight \.15 loot \.55 eat \.15 sneak \.15 sleep \.15 \| danger \.20 \| \d+ ms \| wait\/running -> loot \(idle\) seq \d+$/,
    );
  });

  it('carries on the seq in action.txt (also one written by hand earlier)', async () => {
    await mkdir(path.dirname(actionFile), { recursive: true });
    await writeFile(actionFile, formatAction({ seq: 500, skill: 'eat', extra: { source: 'cli' } }));
    const ap = await started(fakeClient(() => answer('fight')));
    await ap.onState(makeState(2));
    expect((await action()).seq).toBe(501);
  });

  it('keeps a running skill unless Jev picks another at the threshold; flee always', async () => {
    let next = answer('fight', 0.5);
    // reaskMs short: this is about the switch rule, not about how often to ask (M5 tests below)
    const ap = await started(fakeClient(() => next), { threshold: 0.6, reaskMs: 500 });
    const loot = { name: 'loot', status: 'running', elapsedSec: 2 } as const;

    await ap.onState(makeState(2, { skill: loot }));
    clock += 1000;
    let r = await records();
    expect(r.at(-1)).toMatchObject({ decision: { act: false, reason: 'low-confidence' }, action: null });
    await expect(readFile(actionFile, 'utf8')).rejects.toThrow(); // nothing written

    next = answer('flee', 0.35);
    await ap.onState(makeState(3, { skill: loot }));
    clock += 3000;
    expect((await action()).skill).toBe('flee');

    next = answer('fight', 0.6);
    await ap.onState(makeState(4, { skill: { name: 'flee', status: 'running', elapsedSec: 1 } }));
    r = await records();
    expect(r.at(-1)).toMatchObject({ decision: { act: true, skill: 'fight', reason: 'switch' } });
  });

  it('takes Jev`s choice after a skill is done, even the same skill again', async () => {
    const ap = await started(fakeClient(() => answer('loot', 0.3)));
    await ap.onState(makeState(2, { skill: { name: 'loot', status: 'done', elapsedSec: 9 } }));
    expect((await action()).skill).toBe('loot');
  });

  it('sends one request at a time and at most one per minIntervalMs', async () => {
    let release!: (a: JevAnswer) => void;
    const client = fakeClient(() => new Promise<JevAnswer>((r) => (release = r)));
    const ap = await started(client);
    const first = ap.onState(makeState(2));
    while (client.calls === 0) await new Promise((r) => setTimeout(r, 1));
    clock += 100;
    expect(await ap.onState(makeState(3))).toBe('busy');
    release(answer('eat'));
    expect(await first).toBe('asked');
    clock += 100; // 200 ms after the request started
    expect(await ap.onState(makeState(4, { skill: { name: 'eat', status: 'running', elapsedSec: 0 } }))).toBe('rate');
    expect(client.calls).toBe(1);
  });

  it('writes nothing when Jev times out or fails; after 5 in a row writes wait once; a success resets', async () => {
    let mode: 'hang' | 'fail' | 'ok' = 'hang';
    const client = fakeClient(() => {
      if (mode === 'hang') return new Promise<JevAnswer>(() => {});
      if (mode === 'fail') throw new Error('500 Internal Server Error');
      return answer('loot', 0.9);
    });
    const ap = await started(client, { timeoutMs: 20, maxFailures: 5 });
    const busy = { name: 'loot', status: 'running', elapsedSec: 1 } as const;

    for (let i = 0; i < 4; i++) {
      await ap.onState(makeState(2 + i, { skill: busy }));
      clock += 1000;
      if (i === 1) mode = 'fail';
    }
    let r = await records();
    expect(r.map((x) => x.kind)).toEqual(['error', 'error', 'error', 'error']);
    expect(r[0]!.error).toBe('timed out after 20 ms');
    expect(r[3]!.error).toBe('500 Internal Server Error');
    expect(r.map((x) => x.failuresInARow)).toEqual([1, 2, 3, 4]);
    await expect(readFile(actionFile, 'utf8')).rejects.toThrow();

    await ap.onState(makeState(6, { skill: busy }));
    clock += 3000;
    r = await records();
    expect(r.at(-1)).toMatchObject({ kind: 'fallback', failuresInARow: 5, action: { skill: 'wait' } });
    expect(r.at(-1)!.error).toMatch(/^5 Jev failures in a row, sent wait \(last: 500/);
    const wait = await action();
    expect(wait.text).toContain('source=jev-fallback');

    await ap.onState(makeState(7, { skill: { name: 'wait', status: 'running', elapsedSec: 0 } }));
    clock += 1000;
    expect((await records()).at(-1)).toMatchObject({ kind: 'error', failuresInARow: 6, action: null });
    expect((await action()).seq).toBe(wait.seq); // wait is not written again

    mode = 'ok';
    await ap.onState(makeState(8, { skill: { name: 'wait', status: 'running', elapsedSec: 1 } }));
    expect((await records()).at(-1)).toMatchObject({ kind: 'decision', failuresInARow: 0 });
    expect((await action()).skill).toBe('loot');
    expect(lines.some((l) => l.includes('FALLBACK 5 Jev failures in a row'))).toBe(true);
  });

  it('stops asking when state.json stops changing for 5 s, and says so once', async () => {
    const client = fakeClient(() => answer('eat'));
    const ap = await started(client);
    await ap.onState(makeState(2));
    expect(ap.checkStale()).toBe(false);
    clock += 5001;
    expect(ap.checkStale()).toBe(true);
    expect(ap.checkStale()).toBe(true);
    expect(lines.filter((l) => l.includes('has not changed for 5 s'))).toHaveLength(1);
    // Nothing asks Jev without a new state; when one comes, it is asked about again.
    expect(client.calls).toBe(1);
    await ap.onState(makeState(3, { skill: { name: 'eat', status: 'running', elapsedSec: 0 } }));
    expect(lines.some((l) => l.includes('changing again'))).toBe(true);
    expect(client.calls).toBe(2);
  });

  it('stays out of the way while a scenario runs', async () => {
    const client = fakeClient(() => answer('flee'));
    const ap = await started(client);
    expect(await ap.onState(makeState(2, { scenarioRunning: true }))).toBe('scenario');
    clock += 1000;
    expect(await ap.onState(makeState(3, { scenarioRunning: true }))).toBe('scenario');
    expect(client.calls).toBe(0);
    expect(lines.filter((l) => l.includes('a scenario is running'))).toHaveLength(1);
    clock += 1000;
    expect(await ap.onState(makeState(4, { scenarioRunning: false }))).toBe('asked');
  });

  it('holds Jev back for manualHoldMs after a skill sent by hand', async () => {
    await mkdir(path.dirname(actionFile), { recursive: true });
    const client = fakeClient(() => answer('loot'));
    const ap = await started(client, { manualHoldMs: 30000 });
    await writeFile(actionFile, formatAction({ seq: 900, skill: 'fight', extra: { source: 'cli' } }));
    expect(await ap.onState(makeState(2))).toBe('manual');
    clock += 29000;
    expect(await ap.onState(makeState(3))).toBe('manual');
    clock += 1500;
    expect(await ap.onState(makeState(4, { skill: { name: 'fight', status: 'done', elapsedSec: 8 } }))).toBe('asked');
    expect((await action()).seq).toBe(901);
    expect(client.calls).toBe(1);
  });

  it('after writing a command, waits for state to show the mod took it (at most settleMs)', async () => {
    const client = fakeClient(() => answer('fight', 0.9));
    const ap = await started(client, { settleMs: 2500 });
    await ap.onState(makeState(2)); // writes fight
    clock += 1000;
    expect(await ap.onState(makeState(3))).toBe('settling'); // still wait/running: the mod has not read it
    clock += 1000;
    // took it: fight running is what Jev was last told, so nothing to ask (M5)
    expect(await ap.onState(makeState(4, { skill: { name: 'fight', status: 'running', elapsedSec: 0 } }))).toBe('steady');
    clock += 1000;
    await ap.onState(makeState(5, { skill: { name: 'loot', status: 'running', elapsedSec: 0 } })); // writes fight
    clock += 1000;
    expect(await ap.onState(makeState(6, { skill: { name: 'loot', status: 'running', elapsedSec: 1 } }))).toBe('settling');
    clock += 2000; // 3 s after the write: stop waiting
    expect(await ap.onState(makeState(7, { skill: { name: 'loot', status: 'running', elapsedSec: 2 } }))).toBe('asked');
  });
});

describe('formatDecisionLine', () => {
  it('shows an error without probabilities', () => {
    const line = formatDecisionLine({
      time: '2026-12-22T00:00:00.000Z',
      kind: 'error',
      state: {
        seq: 9, health: 0.5, bitten: false, hunger: 0, thirst: 0, zombies: 0, noticed: null, nearest: null, weapon: null,
        weaponCondition: null, meleeWeapons: 0, food: 0, drinks: 0, containers: 0, nearestContainer: null, water: null, skill: 'loot/running',
      },
      description: '',
      jev: null,
      error: 'timed out after 2000 ms',
      decision: null,
      action: null,
      latencyMs: 2001,
      failuresInARow: 1,
    });
    expect(line).toBe('[jev] #9 hp 50% zeds 0 no weapon | ERROR timed out after 2000 ms | loot/running kept (error)');
  });
});

describe('loadAutopilotConfig', () => {
  it('says the key is missing without printing anything that looks like a key', () => {
    expect(() => loadAutopilotConfig({}, '/b')).toThrow(ConfigError);
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: '   ' }, '/b')).toThrow(/^TYPESAFE_API_KEY is missing\./);
  });

  it('reads the settings with the plan`s defaults', () => {
    const c = loadAutopilotConfig({ TYPESAFE_API_KEY: 'sk-secret-value' }, '/b');
    expect(c.model).toBe('jev-latest');
    expect(c.logFile).toBe(path.join('/b', 'logs', 'decisions.jsonl'));
    expect(c.settings).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({ threshold: 0.6, timeoutMs: 2000, staleMs: 5000, maxFailures: 5, minIntervalMs: 500 });
  });

  it('takes overrides and rejects bad ones without echoing the key', () => {
    const c = loadAutopilotConfig(
      { TYPESAFE_API_KEY: 'k', SWITCH_CONFIDENCE: '0.75', MANUAL_HOLD_SEC: '10', JEV_MODEL: 'jev-preview' },
      '/b',
    );
    expect(c.settings.threshold).toBe(0.75);
    expect(c.settings.manualHoldMs).toBe(10000);
    expect(c.model).toBe('jev-preview');
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'sk-secret-value', SWITCH_CONFIDENCE: '2' }, '/b')).toThrow(
      /SWITCH_CONFIDENCE must be a number from 0 to 1/,
    );
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', JEV_MIN_INTERVAL_MS: '100' }, '/b')).toThrow(/at most 2 requests a second/);
    try {
      loadAutopilotConfig({ TYPESAFE_API_KEY: 'sk-secret-value', JEV_TIMEOUT_MS: 'x' }, '/b');
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-secret-value');
    }
  });
});

describe('tired (test only, tsk_48)', () => {
  it('travels as kit=tired', () => {
    expect(formatTestkit({ seq: 5, kit: 'tired' })).toBe('seq=5\nkit=tired\n');
    expect(parseTestkit('seq=5\nkit=tired\n')).toEqual({ seq: 5, kit: 'tired' });
  });
});

describe('horde (test only)', () => {
  it('carries an optional count before kit=, 1 to 40', () => {
    expect(formatTestkit({ seq: 3, kit: 'horde', count: 15 })).toBe('seq=3\ncount=15\nkit=horde\n');
    expect(parseTestkit('seq=3\ncount=15\nkit=horde\n')).toEqual({ seq: 3, kit: 'horde', count: 15 });
    expect(parseTestkit('seq=3\nkit=horde\n')).toEqual({ seq: 3, kit: 'horde' });
    expect(parseTestkit('seq=3\ncount=41\nkit=horde\n')).toBeNull();
    expect(isHordeCount(0)).toBe(false);
    expect(isHordeCount(40)).toBe(true);
  });
});
