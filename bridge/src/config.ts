import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface Config {
  zomboidDir: string;
  stateFile: string;
  actionFile: string;
  /** TEST ONLY: where `npm run cmd -- testkit <kit>` writes (testkit.ts). */
  testkitFile: string;
  /** TEST ONLY: where `npm run cmd -- scenario <name>` writes (scenario.ts). */
  scenarioFile: string;
  usePolling: boolean;
  pollIntervalMs: number;
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const zomboidDir = path.resolve(env.ZOMBOID_DIR?.trim() || path.join(homedir(), 'Zomboid'));

  if (!existsSync(zomboidDir) || !statSync(zomboidDir).isDirectory()) {
    throw new ConfigError(
      [
        `Zomboid folder not found: ${zomboidDir}`,
        'Set ZOMBOID_DIR in bridge/.env to the folder that holds Lua/, mods/ and Saves/.',
        'On Windows it is C:\\Users\\<you>\\Zomboid; from WSL use /mnt/c/Users/<you>/Zomboid.',
        'The game creates it the first time it runs.',
      ].join('\n'),
    );
  }

  const pollingSetting = (env.WATCH_POLLING ?? 'auto').trim().toLowerCase();
  let usePolling: boolean;
  if (pollingSetting === 'true') usePolling = true;
  else if (pollingSetting === 'false') usePolling = false;
  else if (pollingSetting === 'auto' || pollingSetting === '') usePolling = zomboidDir.startsWith('/mnt/');
  else throw new ConfigError(`WATCH_POLLING must be auto, true or false, got "${env.WATCH_POLLING}"`);

  const pollIntervalMs = Number(env.POLL_INTERVAL_MS ?? 250);
  if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 50) {
    throw new ConfigError(`POLL_INTERVAL_MS must be a number >= 50, got "${env.POLL_INTERVAL_MS}"`);
  }

  return {
    zomboidDir,
    stateFile: path.join(zomboidDir, 'Lua', 'JevPlays', 'state.json'),
    actionFile: path.join(zomboidDir, 'Lua', 'JevPlays', 'action.txt'),
    testkitFile: path.join(zomboidDir, 'Lua', 'JevPlays', 'testkit.txt'),
    scenarioFile: path.join(zomboidDir, 'Lua', 'JevPlays', 'scenario.txt'),
    usePolling,
    pollIntervalMs,
  };
}
