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
    for (const name of SCENARIOS) expect(isSkill(name)).toBe(false);
  });

  it('has every fight scenario the task asks for, and all', () => {
    expect(SCENARIOS).toEqual([
      'gun', 'melee-walk', 'emptygun', 'downed-mixed', 'downed-only', 'crawler', 'stomp', 'shove', 'door', 'all',
    ]);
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
