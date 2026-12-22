// tsk_46 (Jack, cnv_132 msg_24): with nothing usable near and no zombie within 20 tiles, the bridge
// sends explore (one leg toward a heading it keeps) instead of wait; anything usable or a zombie
// interrupts it; the heading changes after a distance, a time, or a failed leg. Jev is a fake client.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Autopilot, DEFAULT_SETTINGS, formatDecisionLine, type DecisionRecord } from '../src/autopilot.js';
import { toPanelDecision } from '../src/panel/model.js';
import { clearChange } from '../src/change.js';
import { loadAutopilotConfig } from '../src/config.js';
import { decide, unusableSkills } from '../src/decide.js';
import { describeState } from '../src/describe.js';
import { canExplore, Heading } from '../src/explore.js';
import { JEV_SKILLS, type JevAnswer, type JevSkill } from '../src/jev.js';
import { StateSchema, type GameState } from '../src/state.js';
import { sampleState } from './fixtures.js';

type Over = {
  player?: Partial<GameState['player']>;
  threats?: GameState['threats'];
  inventory?: Partial<GameState['inventory']>;
  world?: Partial<GameState['world']>;
  skill?: GameState['skill'];
};

const calm = { countWithin20: 0, nearest: [] };
const zeds = (n: number, dist: number) => ({ countWithin20: n, nearest: [{ dist, dir: 'N' as const }] });
const run = (name: GameState['skill']['name'], elapsedSec = 2, status: GameState['skill']['status'] = 'running') => ({
  name,
  status,
  elapsedSec,
});

/** Nothing near by default: no zombie, no container, nothing to eat or drink, no water. */
function makeState(seq: number, over: Over = {}): GameState {
  const base = sampleState(seq);
  return StateSchema.parse({
    ...base,
    player: { ...base.player, thirst: 0.05, ...over.player },
    threats: over.threats ?? calm,
    inventory: { ...base.inventory, food: 0, drinks: 0, ...over.inventory },
    world: { ...base.world, unlootedContainersNearby: 0, ...over.world },
    skill: over.skill ?? run('wait', 30),
  });
}

function answer(probs: Partial<Record<JevSkill, number>>): JevAnswer {
  const probabilities = Object.fromEntries(JEV_SKILLS.map((s) => [s, probs[s] ?? 0.01])) as Record<JevSkill, number>;
  const choice = JEV_SKILLS.reduce((a, b) => (probabilities[b] > probabilities[a] ? b : a));
  return { choice, confidence: probabilities[choice], probabilities, danger: 0.05, model: 'jev-test', inputTokens: 100 };
}

describe('canExplore and decide (tsk_46)', () => {
  it('explores only when every skill is unusable or cooling and no zombie is within 20 tiles', () => {
    const empty = makeState(1);
    expect(canExplore(empty, unusableSkills(empty))).toBe(true);
    const box = makeState(1, { world: { unlootedContainersNearby: 1, nearestContainerTiles: 30 } });
    expect(canExplore(box, unusableSkills(box))).toBe(false);
    expect(canExplore(box, new Set([...unusableSkills(box), 'loot']))).toBe(true); // loot cooling
    const zombie = makeState(1, { threats: zeds(1, 18) });
    expect(canExplore(zombie, new Set(JEV_SKILLS))).toBe(false);
  });

  it('sends explore where it would have sent wait, and keeps a running explore', () => {
    const a = { choice: 'loot' as const, confidence: 0.7, probabilities: answer({ loot: 0.7 }).probabilities };
    const unusable = new Set(JEV_SKILLS);
    expect(decide({ current: run('wait', 30), answer: a, threshold: 0.6, unusable, canExplore: true })).toEqual({
      act: true,
      skill: 'explore',
      reason: 'explore',
    });
    expect(decide({ current: run('wait', 30), answer: a, threshold: 0.6, unusable })).toEqual({ act: false, reason: 'unusable' });
    expect(decide({ current: run('explore', 5), answer: a, threshold: 0.6, unusable, canExplore: true })).toEqual({
      act: false,
      reason: 'unusable',
    });
    // a leg ended (done or failed): the next one
    expect(decide({ current: run('explore', 20, 'done'), answer: a, threshold: 0.6, unusable, canExplore: true })).toMatchObject({
      act: true,
      skill: 'explore',
    });
    // a running loot is not stopped for explore, as it is not for wait
    expect(decide({ current: run('loot', 5), answer: a, threshold: 0.6, unusable, canExplore: true })).toEqual({
      act: false,
      reason: 'unusable',
    });
  });

  it('anything usable interrupts explore at once, even under the switch confidence', () => {
    const a = answer({ loot: 0.4, eat: 0.3 });
    expect(decide({ current: run('explore', 5), answer: a, threshold: 0.6, unusable: new Set(['flee', 'fight', 'eat']) })).toEqual({
      act: true,
      skill: 'loot',
      reason: 'idle',
    });
    const f = answer({ flee: 0.5, fight: 0.3 });
    expect(decide({ current: run('explore', 5), answer: f, threshold: 0.6, unusable: new Set(['loot', 'eat']) })).toEqual({
      act: true,
      skill: 'flee',
      reason: 'idle',
    });
  });

  it('a container or water coming into range while exploring is a clear change', () => {
    const exploring = makeState(1, { skill: run('explore', 3) });
    expect(clearChange(exploring, makeState(2, { skill: run('explore', 4) }))).toBeNull();
    expect(clearChange(exploring, makeState(2, { skill: run('explore', 4), world: { unlootedContainersNearby: 2 } }))).toBe('containers');
    expect(clearChange(exploring, makeState(2, { skill: run('explore', 4), world: { waterSourceTiles: 14 } }))).toBe('water');
  });

  it('tells Jev the survivor is exploring', () => {
    expect(describeState(makeState(1, { skill: run('explore', 7) }))).toMatch(
      /Current skill: exploring \(walking one way to find something\), running for 7 s\./,
    );
  });
});

describe('Heading (tsk_46)', () => {
  const settings = { legTiles: 30, headingTiles: 150, headingMs: 300000 };
  const at = (x: number, y: number, skill = run('explore', 20, 'done')) => makeState(1, { player: { x, y }, skill });

  it('keeps one heading leg after leg', () => {
    const h = new Heading(settings, () => 0.25);
    expect(h.next(at(0, 0, run('wait', 30)), 0)).toBe(90);
    expect(h.lastChange).toBe('first');
    expect(h.next(at(30, 0), 30_000)).toBe(90);
    expect(h.next(at(100, 10), 90_000)).toBe(90);
    expect(h.lastChange).toBeNull();
  });

  it('turns at least 90 degrees after headingTiles, headingMs, or a failed leg', () => {
    const turned = (from: number, to: number) => {
      const d = Math.abs(((to - from + 540) % 360) - 180);
      return d >= 90;
    };
    const h = new Heading(settings, () => 0.5);
    const first = h.next(at(0, 0, run('wait', 30)), 0);

    const afterDistance = h.next(at(150, 0), 60_000);
    expect(h.lastChange).toBe('distance');
    expect(turned(first, afterDistance)).toBe(true);

    const afterTime = h.next(at(160, 0), 60_000 + 300_000);
    expect(h.lastChange).toBe('time');
    expect(turned(afterDistance, afterTime)).toBe(true);

    const afterFail = h.next(at(161, 0, run('explore', 0, 'failed')), 60_000 + 301_000);
    expect(h.lastChange).toBe('failed');
    expect(turned(afterTime, afterFail)).toBe(true);
    for (const d of [first, afterDistance, afterTime, afterFail]) {
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThan(360);
    }
  });
});

describe('Autopilot sends explore (tsk_46)', () => {
  let dir: string;
  let actionFile: string;
  let logFile: string;
  let clock: number;
  let next: JevAnswer;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-explore-'));
    actionFile = path.join(dir, 'JevPlays', 'action.txt');
    logFile = path.join(dir, 'logs', 'decisions.jsonl');
    clock = 1_800_000_000_000;
    next = answer({ loot: 0.8 });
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
      random: () => 0.25,
    });
    expect(await ap.onState(makeState(1))).toBe('first-state');
    clock += 1000;
    return ap;
  }

  const action = async () => Object.fromEntries(
    (await readFile(actionFile, 'utf8')).trim().split('\n').map((l) => l.split('=') as [string, string]),
  );
  const last = async () => JSON.parse((await readFile(logFile, 'utf8')).trim().split('\n').at(-1)!) as DecisionRecord;

  it('nothing near and no zombie: explore with heading and leg, not wait', async () => {
    const ap = await started();
    expect(await ap.onState(makeState(2))).toBe('asked');
    expect(await action()).toMatchObject({ skill: 'explore', heading: '90', leg: '30', source: 'jev' });
    const r = await last();
    expect(r.decision).toEqual({ act: true, skill: 'explore', reason: 'explore' });
    expect(r.heading).toBe(90);
  });

  it('a zombie within 20 tiles: no explore (wait as before)', async () => {
    const ap = await started();
    next = answer({ loot: 0.9, flee: 0.05, fight: 0.04 });
    await ap.onState(makeState(2, { threats: zeds(1, 15) })); // already waiting: nothing sent
    expect((await last()).decision).toEqual({ act: false, reason: 'unusable' });
    clock += 1000;
    await ap.onState(makeState(3, { threats: zeds(1, 15), skill: run('loot', 9, 'done') }));
    expect((await last()).decision).toEqual({ act: true, skill: 'wait', reason: 'unusable' });
  });

  it('a container coming into range while exploring is asked about at once and loot is sent', async () => {
    const ap = await started();
    await ap.onState(makeState(2)); // explore
    clock += 1000;
    expect(await ap.onState(makeState(3, { skill: run('explore', 1) }))).toBe('steady');
    clock += 1000;
    expect(await ap.onState(makeState(4, { skill: run('explore', 2), world: { unlootedContainersNearby: 3, nearestContainerTiles: 35 } }))).toBe('asked');
    expect(await action()).toMatchObject({ skill: 'loot' });
  });

  it('a zombie showing up while exploring: flee is sent', async () => {
    const ap = await started();
    await ap.onState(makeState(2)); // explore
    next = answer({ flee: 0.5, fight: 0.4 });
    clock += 1000;
    expect(await ap.onState(makeState(3, { skill: run('explore', 1), threats: zeds(2, 9) }))).toBe('asked');
    expect(await action()).toMatchObject({ skill: 'flee' });
  });

  it('tsk_49: logs where explore heads as state.json says (house A, road B, random C)', async () => {
    const ap = await started();
    const withAim = (seq: number, explore: unknown, skill = run('explore', 9, 'done')) =>
      StateSchema.parse({ ...makeState(seq, { skill }), explore });
    await ap.onState(withAim(2, { kind: 'house', tiles: 85, heading: 90 }, run('wait', 30)));
    const house = await last();
    clock += 25_000;
    await ap.onState(withAim(3, { kind: 'road', tiles: 22, heading: 270 }));
    const road = await last();
    clock += 25_000;
    await ap.onState(withAim(4, { kind: 'random' }));
    const random = await last();
    clock += 25_000;
    await ap.onState(withAim(5, null)); // an older mod: no explore field
    const older = await last();
    expect([house.explore, road.explore, random.explore, older.explore]).toEqual([
      { kind: 'house', tiles: 85 },
      { kind: 'road', tiles: 22 },
      { kind: 'random', tiles: null },
      { kind: 'random', tiles: null },
    ]);
    expect(formatDecisionLine(house)).toMatch(/-> explore to the nearest house 85 tiles \(explore\)/);
    expect(formatDecisionLine(road)).toMatch(/-> explore along the road \(/);
    expect(formatDecisionLine(random)).toMatch(/-> explore heading \d+ \(random\) \(/);
    expect(toPanelDecision(house).explore).toEqual({ kind: 'house', tiles: 85 });
    expect(toPanelDecision(road).explore).toEqual({ kind: 'road', tiles: 22 });
  });

  it('keeps the heading across legs and turns after a failed leg', async () => {
    const ap = await started();
    await ap.onState(makeState(2));
    expect((await action()).heading).toBe('90');
    clock += 25_000;
    await ap.onState(makeState(3, { skill: run('explore', 25, 'done'), player: { x: 10642 } }));
    expect((await action()).heading).toBe('90');
    clock += 3000;
    await ap.onState(makeState(4, { skill: run('explore', 0, 'failed'), player: { x: 10642 } }));
    expect((await action()).heading).toBe('225'); // 90 + 90 + 0.25 * 180
  });
});

describe('loadAutopilotConfig (tsk_46 settings)', () => {
  it('has the explore defaults and takes overrides', () => {
    expect(loadAutopilotConfig({ TYPESAFE_API_KEY: 'k' }, '/b').settings.explore).toEqual({
      legTiles: 30,
      headingTiles: 150,
      headingMs: 300000,
    });
    const s = loadAutopilotConfig(
      { TYPESAFE_API_KEY: 'k', EXPLORE_LEG_TILES: '20', EXPLORE_HEADING_TILES: '80', EXPLORE_HEADING_SEC: '120' },
      '/b',
    ).settings.explore;
    expect(s).toEqual({ legTiles: 20, headingTiles: 80, headingMs: 120000 });
    expect(() => loadAutopilotConfig({ TYPESAFE_API_KEY: 'k', EXPLORE_LEG_TILES: '200' }, '/b')).toThrow(/EXPLORE_LEG_TILES/);
  });
});
