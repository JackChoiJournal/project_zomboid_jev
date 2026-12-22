import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS, type AutopilotSettings } from './autopilot.js';

export interface Config {
  zomboidDir: string;
  /** The folder the mod's files live in: mod_storage/jevplays/JevPlays from game 42.23, Lua/JevPlays before. */
  dataDir: string;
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
        'Set ZOMBOID_DIR in bridge/.env to the folder that holds mods/, Saves/ and console.txt.',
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

  const dataDir = modDataDir(zomboidDir);
  return {
    zomboidDir,
    dataDir,
    stateFile: path.join(dataDir, 'state.json'),
    actionFile: path.join(dataDir, 'action.txt'),
    testkitFile: path.join(dataDir, 'testkit.txt'),
    scenarioFile: path.join(dataDir, 'scenario.txt'),
    usePolling,
    pollIntervalMs,
  };
}

/**
 * Game 42.23 sends the mod's getFileWriter("JevPlays/x") to Zomboid/mod_storage/jevplays/JevPlays/x
 * (lower-case mod id) and its getFileReader looks there first, then in the old Zomboid/Lua/ folder.
 * So from 42.23 on every file goes in mod_storage; older games keep using Lua/.
 */
export function modDataDir(zomboidDir: string): string {
  const modStorage = path.join(zomboidDir, 'mod_storage', 'jevplays', 'JevPlays');
  const legacy = path.join(zomboidDir, 'Lua', 'JevPlays');
  if (existsSync(path.join(zomboidDir, 'mod_storage'))) return modStorage;
  const version = gameVersion(zomboidDir);
  if (version && (version.major > 42 || (version.major === 42 && version.minor >= 23))) return modStorage;
  return legacy;
}

/** The game version from Zomboid/version.txt ("42.23.0 bda9fe80f6"), or null if it cannot be read. */
export function gameVersion(zomboidDir: string): { major: number; minor: number } | null {
  try {
    const m = /^(\d+)\.(\d+)/.exec(readFileSync(path.join(zomboidDir, 'version.txt'), 'utf8').trim());
    return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
  } catch {
    return null;
  }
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
    cooldownMs: numberSetting(env, 'SKILL_COOLDOWN_SEC', d.cooldownMs / 1000, (n) => n >= 0, 'a number >= 0') * 1000,
    minFallbackProbability: numberSetting(
      env, 'FALLBACK_MIN_PROBABILITY', d.minFallbackProbability, (n) => n >= 0 && n <= 1, 'a number from 0 to 1',
    ),
    reaskMs: numberSetting(env, 'REASK_SEC', d.reaskMs / 1000, (n) => n >= 0.5, 'a number >= 0.5') * 1000,
    waitReaskMs: numberSetting(env, 'WAIT_REASK_SEC', d.waitReaskMs / 1000, (n) => n >= 0.5, 'a number >= 0.5') * 1000,
    unnoticedSafeTiles: numberSetting(env, 'UNNOTICED_SAFE_TILES', d.unnoticedSafeTiles, (n) => n >= 0, 'a number >= 0'),
    sleepFatigueMin: numberSetting(env, 'SLEEP_FATIGUE_MIN', d.sleepFatigueMin, (n) => n > 0 && n <= 1, 'a number in (0, 1]'),
    explore: {
      legTiles: numberSetting(env, 'EXPLORE_LEG_TILES', d.explore.legTiles, (n) => n >= 8 && n <= 60, 'a number from 8 to 60'),
      headingTiles: numberSetting(env, 'EXPLORE_HEADING_TILES', d.explore.headingTiles, (n) => n >= 10, 'a number >= 10'),
      headingMs: numberSetting(env, 'EXPLORE_HEADING_SEC', d.explore.headingMs / 1000, (n) => n >= 10, 'a number >= 10') * 1000,
    },
  };
  const logFile = env.DECISIONS_LOG?.trim()
    ? path.resolve(bridgeDir, env.DECISIONS_LOG.trim())
    : path.join(bridgeDir, 'logs', 'decisions.jsonl');
  return { apiKey, model: env.JEV_MODEL?.trim() || 'jev-latest', logFile, settings };
}

function defaultBridgeDir(): string {
  return fileURLToPath(new URL('../', import.meta.url));
}

export interface PanelConfig {
  /** False when PANEL=off. */
  enabled: boolean;
  port: number;
}

/** M4: the spectator panel. It runs with auto mode on 127.0.0.1:PANEL_PORT (5173) unless PANEL=off. */
export function loadPanelConfig(env: NodeJS.ProcessEnv = process.env): PanelConfig {
  const raw = (env.PANEL ?? 'on').trim().toLowerCase();
  if (!['on', 'off', ''].includes(raw)) throw new ConfigError(`PANEL must be on or off, got "${env.PANEL}"`);
  const port = numberSetting(env, 'PANEL_PORT', 5173, (n) => Number.isInteger(n) && n >= 1 && n <= 65535, 'a port from 1 to 65535');
  return { enabled: raw !== 'off', port };
}
