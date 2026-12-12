// TEST ONLY: set up a fight situation in the game and run fight on it.
//   npm run cmd -- scenario <name|all>
// Writes Zomboid/Lua/JevPlays/scenario.txt; the mod's Scenario.lua reads it, spawns marked
// zombies, puts testkit weapons in the inventory, runs fight and prints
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
  'shove',
  'door',
  'all',
] as const;
export type ScenarioName = (typeof SCENARIOS)[number];

export function isScenario(s: string): s is ScenarioName {
  return (SCENARIOS as readonly string[]).includes(s);
}

export interface ScenarioCommand {
  seq: number;
  name: ScenarioName;
}

export function formatScenario(cmd: ScenarioCommand): string {
  return `seq=${cmd.seq}\nname=${cmd.name}\n`;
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
  return { seq, name };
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

export async function sendScenario(file: string, name: ScenarioName): Promise<ScenarioCommand> {
  const cmd = { seq: await nextScenarioSeq(file), name };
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
