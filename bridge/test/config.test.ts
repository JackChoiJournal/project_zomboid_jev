import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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

  it('uses mod_storage/jevplays/JevPlays once the game is 42.23 or newer', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'jev-zomboid-'));
    await writeFile(path.join(d, 'version.txt'), '42.23.0 bda9fe80f6\nrevision=bda9fe80f6\n');
    const c = loadConfig({ ZOMBOID_DIR: d });
    const dataDir = path.join(d, 'mod_storage', 'jevplays', 'JevPlays');
    expect(c.dataDir).toBe(dataDir);
    expect(c.stateFile).toBe(path.join(dataDir, 'state.json'));
    expect(c.actionFile).toBe(path.join(dataDir, 'action.txt'));
    expect(c.scenarioFile).toBe(path.join(dataDir, 'scenario.txt'));
    expect(c.testkitFile).toBe(path.join(dataDir, 'testkit.txt'));
    await rm(d, { recursive: true, force: true });
  });

  it('uses mod_storage when the game has made that folder, whatever version.txt says', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'jev-zomboid-'));
    await writeFile(path.join(d, 'version.txt'), '42.12.3 abc\n');
    await mkdir(path.join(d, 'mod_storage'));
    expect(loadConfig({ ZOMBOID_DIR: d }).stateFile).toBe(path.join(d, 'mod_storage', 'jevplays', 'JevPlays', 'state.json'));
    await rm(d, { recursive: true, force: true });
  });

  it('keeps Lua/JevPlays for a game older than 42.23', async () => {
    const d = await mkdtemp(path.join(tmpdir(), 'jev-zomboid-'));
    await writeFile(path.join(d, 'version.txt'), '42.12.3 abc\n');
    expect(loadConfig({ ZOMBOID_DIR: d }).actionFile).toBe(path.join(d, 'Lua', 'JevPlays', 'action.txt'));
    await rm(d, { recursive: true, force: true });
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
