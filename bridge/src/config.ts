import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, type AutopilotSettings } from './autopilot.js';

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

export interface AutopilotConfig {
  apiKey: string;
  model: string;
  /** Where every decision is appended (bridge/logs/decisions.jsonl unless DECISIONS_LOG says). */
  logFile: string;
  settings: AutopilotSettings;
}

function numberSetting(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  ok: (n: number) => boolean,
  rule: string,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || !ok(n)) throw new ConfigError(`${name} must be ${rule}, got "${raw}"`);
  return n;
}

/**
 * Settings for auto mode (M3). The API key is only checked for being there: its value is never
 * printed, logged or put in an error message.
 */
export function loadAutopilotConfig(env: NodeJS.ProcessEnv = process.env, bridgeDir = defaultBridgeDir()): AutopilotConfig {
  const apiKey = env.TYPESAFE_API_KEY?.trim() ?? '';
  if (!apiKey) {
    throw new ConfigError(
      [
        'TYPESAFE_API_KEY is missing.',
        'Put it in bridge/.env as TYPESAFE_API_KEY=... (the bridge never prints it),',
        'or run `npm run watch` to only print state without asking Jev.',
      ].join('\n'),
    );
  }
  const d = DEFAULT_SETTINGS;
  const settings: AutopilotSettings = {
    threshold: numberSetting(env, 'SWITCH_CONFIDENCE', d.threshold, (n) => n >= 0 && n <= 1, 'a number from 0 to 1'),
    timeoutMs: numberSetting(env, 'JEV_TIMEOUT_MS', d.timeoutMs, (n) => n >= 100, 'a number >= 100'),
    minIntervalMs: numberSetting(env, 'JEV_MIN_INTERVAL_MS', d.minIntervalMs, (n) => n >= 500, 'a number >= 500 (at most 2 requests a second)'),
    staleMs: numberSetting(env, 'STATE_STALE_MS', d.staleMs, (n) => n >= 1000, 'a number >= 1000'),
    maxFailures: numberSetting(env, 'JEV_MAX_FAILURES', d.maxFailures, (n) => Number.isInteger(n) && n >= 1, 'a whole number >= 1'),
    manualHoldMs: numberSetting(env, 'MANUAL_HOLD_SEC', d.manualHoldMs / 1000, (n) => n >= 0, 'a number >= 0') * 1000,
    settleMs: d.settleMs,
  };
  const logFile = env.DECISIONS_LOG?.trim()
    ? path.resolve(bridgeDir, env.DECISIONS_LOG.trim())
    : path.join(bridgeDir, 'logs', 'decisions.jsonl');
  return { apiKey, model: env.JEV_MODEL?.trim() || 'jev-latest', logFile, settings };
}

function defaultBridgeDir(): string {
  return fileURLToPath(new URL('../', import.meta.url));
}
