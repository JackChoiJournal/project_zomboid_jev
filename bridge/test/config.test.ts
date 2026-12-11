import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../src/config.js';

describe('loadConfig', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-zomboid-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('builds the state file path from ZOMBOID_DIR', () => {
    const c = loadConfig({ ZOMBOID_DIR: dir });
    expect(c.stateFile).toBe(path.join(dir, 'Lua', 'JevPlays', 'state.json'));
    expect(c.usePolling).toBe(false);
  });

  it('fails clearly when the Zomboid folder is missing', () => {
    expect(() => loadConfig({ ZOMBOID_DIR: path.join(dir, 'nope') })).toThrow(ConfigError);
    expect(() => loadConfig({ ZOMBOID_DIR: path.join(dir, 'nope') })).toThrow(/Zomboid folder not found/);
  });

  it('rejects a bad WATCH_POLLING value', () => {
    expect(() => loadConfig({ ZOMBOID_DIR: dir, WATCH_POLLING: 'maybe' })).toThrow(/WATCH_POLLING/);
  });

  it('forces polling when asked', () => {
    expect(loadConfig({ ZOMBOID_DIR: dir, WATCH_POLLING: 'true' }).usePolling).toBe(true);
  });
});
