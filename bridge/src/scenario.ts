// TEST ONLY: set up a situation in the game and run a skill on it.
//   npm run cmd -- scenario <name|all> [times]
// Writes <dataDir>/scenario.txt (config.ts: mod_storage/jevplays/JevPlays from game 42.23, Lua/JevPlays before); the mod's Scenario.lua reads it, spawns marked
// zombies, puts testkit weapons, food or a crate in place, runs the skill and prints
// "[JevPlays] scenario <name>: PASS/FAIL (...)". This is not a skill: it is kept out of SKILLS
// (action.ts), so it never reaches the list Jev picks skills from.
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './action.js';
import type { GameState } from './state.js';

/** Same names, same order as Scenario.LIST in the mod; `all` runs them all. */
export const SCENARIOS = [
  'gun',
  'melee-walk',
  'emptygun',
  'downed-mixed',
  'downed-only',
  'crawler',
  'stomp',
  'door',
  'flee',
  'cornered',
  'loot',
  'eat',
  'drink',
  'idle',
  'all',
] as const;
export type ScenarioName = (typeof SCENARIOS)[number];

export function isScenario(s: string): s is ScenarioName {
  return (SCENARIOS as readonly string[]).includes(s);
}

/** Most runs one `scenario <name> <times>` asks for; the same as Scenario.MAX_TIMES in the mod. */
export const MAX_TIMES = 20;

export interface ScenarioCommand {
  seq: number;
  name: ScenarioName;
  /** Run it this many times and print "N/times PASS" (1 when left out; `all` runs once). */
  times?: number;
}

export function isTimes(n: number): boolean {
  return Number.isSafeInteger(n) && n >= 1 && n <= MAX_TIMES;
}

/** times goes before name: a file cut off before the name line is never read. */
export function formatScenario(cmd: ScenarioCommand): string {
  const times = cmd.times && cmd.times > 1 ? `times=${cmd.times}\n` : '';
  return `seq=${cmd.seq}\n${times}name=${cmd.name}\n`;
}

/** Same rules as Scenario.parse in the mod: seq and a known name, or null (half-written). */
export function parseScenario(text: string): ScenarioCommand | null {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n|\r/)) {
    const m = /^\s*(\w+)\s*=(.*)$/.exec(line);
    if (m) values[m[1]!] = m[2]!.trim();
  }
  const seq = /^\d+$/.test(values.seq ?? '') ? Number(values.seq) : NaN;
  const name = values.name ?? '';
  if (!Number.isSafeInteger(seq) || seq <= 0 || !isScenario(name)) return null;
  if (values.times === undefined) return { seq, name };
  const times = /^\d+$/.test(values.times) ? Number(values.times) : NaN;
  if (!isTimes(times)) return null;
  return times > 1 && name !== 'all' ? { seq, name, times } : { seq, name };
}

/** One more than the seq in scenario.txt, or the time in ms when there is no readable file. */
export async function nextScenarioSeq(file: string, now: () => number = Date.now): Promise<number> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return now();
    throw err;
  }
  const cmd = parseScenario(text);
  return cmd ? cmd.seq + 1 : now();
}

export async function sendScenario(file: string, name: ScenarioName, times = 1): Promise<ScenarioCommand> {
  const cmd: ScenarioCommand = { seq: await nextScenarioSeq(file), name };
  if (times > 1 && name !== 'all') cmd.times = times;
  await writeFileAtomic(file, formatScenario(cmd));
  return cmd;
}

type ScenarioReport = GameState['scenario'];

/**
 * The result lines to print that were not printed yet. state.json carries every line of the
 * running scenario (the last 20); a new seq starts a new list.
 */
export function newScenarioLines(prev: ScenarioReport, next: ScenarioReport): string[] {
  if (!next) return [];
  const seen = prev && prev.seq === next.seq ? prev.lines : [];
  // The mod drops the oldest lines past 20: find where the old list ends in the new one.
  let start = 0;
  if (seen.length > 0) {
    const last = seen[seen.length - 1];
    const at = next.lines.lastIndexOf(last!);
    start = at >= 0 ? at + 1 : 0;
  }
  return next.lines.slice(start).map((line) => `[JevPlays] ${line}`);
}
