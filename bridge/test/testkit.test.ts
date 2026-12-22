import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SKILLS, isSkill } from '../src/action.js';
import { StateSchema } from '../src/state.js';
import {
  describeTestkitChange,
  formatTestkit,
  isKit,
  nextTestkitSeq,
  parseTestkit,
  sendTestkit,
} from '../src/testkit.js';
import { sampleState } from './fixtures.js';

describe('testkit (test only)', () => {
  it('is not a skill Jev can pick', () => {
    expect(isSkill('testkit')).toBe(false);
    expect(SKILLS).not.toContain('testkit');
  });

  it('writes what the mod reads, and skips half-written files', () => {
    const text = formatTestkit({ seq: 12, kit: 'emptygun' });
    expect(text).toBe('seq=12\nkit=emptygun\n');
    expect(parseTestkit(text)).toEqual({ seq: 12, kit: 'emptygun' });
    expect(parseTestkit('seq=12\nkit=empty')).toBeNull();
    expect(parseTestkit('seq=12\nkit=rocket\n')).toBeNull();
    expect(parseTestkit('kit=gun\n')).toBeNull();
  });

  it('revive and clearzombies (nozombies) carry an optional range before kit=, 1 to 50', () => {
    expect(formatTestkit({ seq: 5, kit: 'nozombies', range: 30 })).toBe('seq=5\nrange=30\nkit=nozombies\n');
    expect(parseTestkit('seq=5\nrange=30\nkit=nozombies\n')).toEqual({ seq: 5, kit: 'nozombies', range: 30 });
    expect(parseTestkit(formatTestkit({ seq: 6, kit: 'revive' }))).toEqual({ seq: 6, kit: 'revive' });
    expect(parseTestkit('seq=5\nrange=51\nkit=nozombies\n')).toBeNull();
    expect(parseTestkit('seq=5\nrange=0\nkit=nozombies\n')).toBeNull();
    expect(isKit('revive')).toBe(false); // sent by its own command, not `testkit revive`
    expect(isSkill('revive')).toBe(false);
    expect(isSkill('clearzombies')).toBe(false);
  });

  describe('files', () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(path.join(tmpdir(), 'jev-testkit-'));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('carries the seq on from testkit.txt, or starts from the clock', async () => {
      const file = path.join(dir, 'testkit.txt');
      expect(await nextTestkitSeq(file, () => 1000)).toBe(1000);
      await writeFile(file, 'seq=41\nkit=gun\n');
      expect(await nextTestkitSeq(file)).toBe(42);
      const cmd = await sendTestkit(file, 'clear');
      expect(cmd).toEqual({ seq: 42, kit: 'clear' });
      expect(await readFile(file, 'utf8')).toBe('seq=42\nkit=clear\n');
    });
  });

  it('prints each new result once', () => {
    const r = { seq: 3, result: 'gun added Pistol (16 rounds), Box of 9mm Rounds' };
    expect(describeTestkitChange(null, undefined)).toBeNull();
    expect(describeTestkitChange(null, r)).toBe('[JevPlays] testkit: gun added Pistol (16 rounds), Box of 9mm Rounds');
    expect(describeTestkitChange(r, { ...r })).toBeNull();
    expect(describeTestkitChange(r, { seq: 4, result: 'clear removed 2: Pistol, Box of 9mm Rounds' })).toBe(
      '[JevPlays] testkit: clear removed 2: Pistol, Box of 9mm Rounds',
    );
  });

  it('state.json may carry the last testkit result', () => {
    expect(StateSchema.safeParse({ ...sampleState(), testkit: { seq: 3, result: 'x' } }).success).toBe(true);
    expect(StateSchema.safeParse(sampleState()).success).toBe(true);
  });
});
