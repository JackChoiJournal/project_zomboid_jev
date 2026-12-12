import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SKILLS, isSkill } from '../src/action.js';
import {
  SCENARIOS,
  formatScenario,
  newScenarioLines,
  nextScenarioSeq,
  parseScenario,
  sendScenario,
} from '../src/scenario.js';
import { StateSchema } from '../src/state.js';
import { sampleState } from './fixtures.js';

describe('scenario (test only)', () => {
  it('is not a skill Jev can pick', () => {
    expect(isSkill('scenario')).toBe(false);
    expect(SKILLS).not.toContain('scenario');
    // flee, loot and eat share a skill's name, but only ever go to scenario.txt, never action.txt.
    for (const name of SCENARIOS) expect(['flee', 'loot', 'eat'].includes(name) || !isSkill(name)).toBe(true);
  });

  it('has every fight scenario, one for each other skill (tsk_21), and all', () => {
    expect(SCENARIOS).toEqual([
      'gun', 'melee-walk', 'emptygun', 'downed-mixed', 'downed-only', 'crawler', 'stomp', 'door',
      'flee', 'cornered', 'loot', 'eat', 'drink', 'idle', 'all',
    ]);
  });

  it('writes times before the name, reads it back, and refuses a bad count', () => {
    const text = formatScenario({ seq: 12, name: 'flee', times: 5 });
    expect(text).toBe('seq=12\ntimes=5\nname=flee\n');
    expect(parseScenario(text)).toEqual({ seq: 12, name: 'flee', times: 5 });
    expect(formatScenario({ seq: 12, name: 'flee', times: 1 })).toBe('seq=12\nname=flee\n');
    expect(parseScenario('seq=12\ntimes=1\nname=flee\n')).toEqual({ seq: 12, name: 'flee' });
    expect(parseScenario('seq=12\ntimes=5\nname=all\n')).toEqual({ seq: 12, name: 'all' });
    expect(parseScenario('seq=12\ntimes=0\nname=flee\n')).toBeNull();
    expect(parseScenario('seq=12\ntimes=21\nname=flee\n')).toBeNull();
  });

  it('writes what the mod reads, and skips half-written files', () => {
    const text = formatScenario({ seq: 12, name: 'downed-mixed' });
    expect(text).toBe('seq=12\nname=downed-mixed\n');
    expect(parseScenario(text)).toEqual({ seq: 12, name: 'downed-mixed' });
    expect(parseScenario('seq=12\nname=downed-')).toBeNull();
    expect(parseScenario('seq=12\nname=rocket\n')).toBeNull();
    expect(parseScenario('name=gun\n')).toBeNull();
  });

  describe('files', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'jev-scenario-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('carries the seq on from scenario.txt, or starts from the clock', async () => {
      const file = path.join(dir, 'scenario.txt');
      expect(await nextScenarioSeq(file, () => 1000)).toBe(1000);
      await writeFile(file, 'seq=41\nname=gun\n');
      const cmd = await sendScenario(file, 'all');
      expect(cmd).toEqual({ seq: 42, name: 'all' });
      expect(await readFile(file, 'utf8')).toBe('seq=42\nname=all\n');
      expect(await sendScenario(file, 'loot', 5)).toEqual({ seq: 43, name: 'loot', times: 5 });
      expect(await readFile(file, 'utf8')).toBe('seq=43\ntimes=5\nname=loot\n');
    });
  });

  it('prints each result line once, and a new seq starts over', () => {
    const a = { seq: 3, lines: ['scenario gun: PASS (x)'] };
    expect(newScenarioLines(null, undefined)).toEqual([]);
    expect(newScenarioLines(null, a)).toEqual(['[JevPlays] scenario gun: PASS (x)']);
    expect(newScenarioLines(a, { ...a, lines: [...a.lines] })).toEqual([]);
    const b = { seq: 3, lines: ['scenario gun: PASS (x)', 'scenario melee-walk: FAIL (y)', 'scenario all: 1/2 PASS'] };
    expect(newScenarioLines(a, b)).toEqual(['[JevPlays] scenario melee-walk: FAIL (y)', '[JevPlays] scenario all: 1/2 PASS']);
    expect(newScenarioLines(b, { seq: 4, lines: [] })).toEqual([]);
    expect(newScenarioLines(b, { seq: 4, lines: ['scenario gun: PASS (z)'] })).toEqual(['[JevPlays] scenario gun: PASS (z)']);
    // The mod keeps the last 20 lines: the oldest dropped off the front.
    const c = { seq: 3, lines: ['scenario melee-walk: FAIL (y)', 'scenario all: 1/2 PASS', 'scenario door: SKIP (no door)'] };
    expect(newScenarioLines(b, c)).toEqual(['[JevPlays] scenario door: SKIP (no door)']);
  });

  it('state.json may carry the scenario lines', () => {
    expect(StateSchema.safeParse({ ...sampleState(), scenario: { seq: 3, lines: [] } }).success).toBe(true);
    expect(StateSchema.safeParse(sampleState()).success).toBe(true);
  });
});
