import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  formatAction,
  nextSeq,
  parseAction,
  sendCommand,
  writeActionFile,
} from '../src/action.js';
import { describeSkillChange } from '../src/format.js';

describe('parseAction', () => {
  it('reads a complete file', () => {
    expect(parseAction('seq=318\nskill=flee\nconfidence=0.91\n', null)).toEqual({
      kind: 'ok',
      command: { seq: 318, skill: 'flee' },
    });
  });

  it('accepts CRLF line endings and spaces around values', () => {
    expect(parseAction('seq = 7\r\nskill= loot \r\n', null)).toEqual({
      kind: 'ok',
      command: { seq: 7, skill: 'loot' },
    });
  });

  it('treats a half-written file as incomplete', () => {
    // Every cut shorter than "seq=318\nskill=fight" is incomplete: no skill name is a prefix of another.
    const full = 'seq=318\nskill=fight\n';
    for (let cut = 0; cut < full.length - 1; cut++) {
      expect(parseAction(full.slice(0, cut), null).kind, `cut at ${cut}`).toBe('incomplete');
    }
    expect(parseAction('', null).kind).toBe('incomplete');
    expect(parseAction('skill=eat\n', null).kind).toBe('incomplete');
    expect(parseAction('seq=abc\nskill=eat\n', null).kind).toBe('incomplete');
    expect(parseAction('seq=5\nskill=dance\n', null).kind).toBe('incomplete');
  });

  it('skips a seq that did not change', () => {
    expect(parseAction('seq=10\nskill=eat\n', 10)).toEqual({ kind: 'stale', seq: 10 });
  });

  it('skips a seq that went down', () => {
    expect(parseAction('seq=9\nskill=eat\n', 10)).toEqual({ kind: 'stale', seq: 9 });
  });

  it('accepts a larger seq', () => {
    expect(parseAction('seq=11\nskill=eat\n', 10).kind).toBe('ok');
  });

  it('reads what formatAction writes', () => {
    const text = formatAction({ seq: 42, skill: 'wait', extra: { source: 'cli', confidence: 0.5 } });
    expect(text).toBe('seq=42\nskill=wait\nsource=cli\nconfidence=0.5\n');
    expect(parseAction(text, null)).toEqual({ kind: 'ok', command: { seq: 42, skill: 'wait' } });
  });

  it('refuses extra keys that would clash with seq or skill', () => {
    expect(() => formatAction({ seq: 1, skill: 'wait', extra: { skill: 'flee' } })).toThrow(/bad action key/);
  });
});

describe('action.txt on disk', () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-action-'));
    file = path.join(dir, 'Lua', 'JevPlays', 'action.txt');
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('writes through a .tmp file and leaves only action.txt behind', async () => {
    await writeActionFile(file, { seq: 1, skill: 'flee' });
    expect(await readFile(file, 'utf8')).toBe('seq=1\nskill=flee\n');
    expect(await readdir(path.dirname(file))).toEqual(['action.txt']);

    await writeActionFile(file, { seq: 2, skill: 'eat' });
    expect(await readFile(file, 'utf8')).toBe('seq=2\nskill=eat\n');
    expect(await readdir(path.dirname(file))).toEqual(['action.txt']);
  });

  it('overwrites a leftover .tmp file from a crashed write', async () => {
    await writeActionFile(file, { seq: 1, skill: 'flee' });
    await writeFile(`${file}.tmp`, 'seq=99\nski');
    await writeActionFile(file, { seq: 2, skill: 'loot' });
    expect(await readFile(file, 'utf8')).toBe('seq=2\nskill=loot\n');
  });

  it('starts seq from the clock when there is no action.txt', async () => {
    expect(await nextSeq(file, () => 1765467000123)).toBe(1765467000123);
  });

  it('carries seq on from the existing action.txt', async () => {
    await writeActionFile(file, { seq: 41, skill: 'wait' });
    expect(await nextSeq(file, () => 5)).toBe(42);
  });

  it('falls back to the clock when action.txt is unreadable', async () => {
    await writeActionFile(file, { seq: 41, skill: 'wait' });
    await writeFile(file, 'garbage');
    expect(await nextSeq(file, () => 1765467000123)).toBe(1765467000123);
  });

  it('sends commands with a growing seq, as a restarted CLI would', async () => {
    const a = await sendCommand(file, 'flee');
    const b = await sendCommand(file, 'fight');
    const c = await sendCommand(file, 'fight');
    expect(b.seq).toBe(a.seq + 1);
    expect(c.seq).toBe(b.seq + 1);
    expect(parseAction(await readFile(file, 'utf8'), b.seq)).toEqual({
      kind: 'ok',
      command: { seq: c.seq, skill: 'fight' },
    });
  });
});

describe('describeSkillChange', () => {
  it('prints the first skill, status changes and new skills, and nothing when unchanged', () => {
    const run = { name: 'flee', status: 'running', elapsedSec: 1 } as const;
    expect(describeSkillChange(null, run)).toBe('[skill] flee/running');
    expect(describeSkillChange(run, { ...run, elapsedSec: 2 })).toBeNull();
    expect(describeSkillChange(run, { name: 'flee', status: 'done', elapsedSec: 7 })).toBe(
      '[skill] flee: running -> done after 7s',
    );
    expect(
      describeSkillChange({ name: 'flee', status: 'done', elapsedSec: 7 }, { name: 'eat', status: 'running', elapsedSec: 0 }),
    ).toBe('[skill] flee/done -> eat/running');
    expect(
      describeSkillChange({ name: 'loot', status: 'done', elapsedSec: 9 }, { name: 'loot', status: 'running', elapsedSec: 0 }),
    ).toBe('[skill] loot/done -> loot/running');
  });
});
