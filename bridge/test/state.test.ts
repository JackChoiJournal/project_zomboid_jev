import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatState } from '../src/format.js';
import { parseState, type GameState } from '../src/state.js';
import { watchState, type StateWatcher } from '../src/watcher.js';
import { sampleState } from './fixtures.js';

describe('parseState', () => {
  it('accepts a normal state', () => {
    const r = parseState(JSON.stringify(sampleState()), null);
    expect(r.kind).toBe('ok');
  });

  it('skips a half-written file', () => {
    const full = JSON.stringify(sampleState());
    const r = parseState(full.slice(0, Math.floor(full.length / 2)), null);
    expect(r.kind).toBe('parse-error');
  });

  it('skips an empty file (the writer truncated it and has not written yet)', () => {
    expect(parseState('', null).kind).toBe('empty');
  });

  it('skips broken JSON', () => {
    expect(parseState('{"seq": 1,, }', null).kind).toBe('parse-error');
  });

  it('skips JSON that does not match the schema', () => {
    const bad = { ...sampleState(), player: { ...sampleState().player, health: 82 } };
    const r = parseState(JSON.stringify(bad), null);
    expect(r.kind).toBe('invalid');
    if (r.kind === 'invalid') expect(r.message).toContain('health');
  });

  it('skips a state whose seq did not change', () => {
    const r = parseState(JSON.stringify(sampleState(5)), 5);
    expect(r).toEqual({ kind: 'same-seq', seq: 5 });
  });

  it('accepts a lower seq (the game was restarted)', () => {
    expect(parseState(JSON.stringify(sampleState(1)), 900).kind).toBe('ok');
  });

  it('accepts a state with no weapon (Lua drops nil keys)', () => {
    const s = sampleState();
    const inventory: Record<string, unknown> = { ...s.inventory };
    delete inventory.weapon;
    delete inventory.weaponCondition;
    expect(parseState(JSON.stringify({ ...s, inventory }), null).kind).toBe('ok');
  });
});

describe('formatState', () => {
  it('prints the main numbers on one line', () => {
    const r = parseState(JSON.stringify(sampleState()), null);
    if (r.kind !== 'ok') throw new Error('fixture should parse');
    const line = formatState(r.state);
    expect(line).toContain('#1042');
    expect(line).toContain('hp  82%');
    expect(line).toContain('zeds 7 [3.2N 5.8NE]');
    expect(line).toContain('Baseball Bat 70%');
    expect(line).not.toContain('\n');
  });
});

describe('watchState on fake state files', () => {
  let dir: string;
  let file: string;
  let watcher: StateWatcher | undefined;
  const seen: GameState[] = [];
  const skipped: string[] = [];

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-bridge-'));
    file = path.join(dir, 'state.json');
    seen.length = 0;
    skipped.length = 0;
    watcher = watchState({
      file,
      usePolling: true,
      pollIntervalMs: 50,
      onState: (s) => seen.push(s),
      onSkip: (r) => skipped.push(r.kind),
    });
  });

  afterEach(async () => {
    await watcher?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('reads normal, half-written, broken and repeated files in order', async () => {
    const w = watcher!;
    await writeFile(file, JSON.stringify(sampleState(1)));
    await w.check();
    const full = JSON.stringify(sampleState(2));
    await writeFile(file, full.slice(0, 40));
    await w.check();
    await writeFile(file, 'not json at all');
    await w.check();
    await writeFile(file, JSON.stringify(sampleState(2)));
    await w.check();
    await w.check(); // same file again: seq unchanged

    expect(seen.map((s) => s.seq)).toEqual([1, 2]);
    expect(skipped).toEqual(expect.arrayContaining(['parse-error', 'same-seq']));
  });

  it('picks up changes from the file watcher by itself', async () => {
    await writeFile(file, JSON.stringify(sampleState(10)));
    await expect.poll(() => seen.map((s) => s.seq), { timeout: 5000 }).toContain(10);
    await writeFile(file, JSON.stringify(sampleState(11)));
    await expect.poll(() => seen.map((s) => s.seq), { timeout: 5000 }).toContain(11);
  });
});
