// TEST ONLY: put the weapons the fight test needs into the player's inventory.
//   npm run cmd -- testkit <gun|emptygun|melee|all|clear>
// Writes Zomboid/Lua/JevPlays/testkit.txt; the mod's TestKit.lua reads it. This is not a skill:
// it is kept out of SKILLS (action.ts), so it never reaches the list Jev picks skills from.
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './action.js';
import type { GameState } from './state.js';

export const KITS = ['gun', 'emptygun', 'melee', 'all', 'clear'] as const;
export type Kit = (typeof KITS)[number];

export function isKit(s: string): s is Kit {
  return (KITS as readonly string[]).includes(s);
}

export interface TestkitCommand {
  seq: number;
  kit: Kit;
}

export function formatTestkit(cmd: TestkitCommand): string {
  return `seq=${cmd.seq}\nkit=${cmd.kit}\n`;
}

/** Same rules as TestKit.parse in the mod: seq and a known kit, or null (half-written). */
export function parseTestkit(text: string): TestkitCommand | null {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n|\r/)) {
    const m = /^\s*(\w+)\s*=(.*)$/.exec(line);
    if (m) values[m[1]!] = m[2]!.trim();
  }
  const seq = /^\d+$/.test(values.seq ?? '') ? Number(values.seq) : NaN;
  const kit = values.kit ?? '';
  if (!Number.isSafeInteger(seq) || seq <= 0 || !isKit(kit)) return null;
  return { seq, kit };
}

/** One more than the seq in testkit.txt, or the time in ms when there is no readable file. */
export async function nextTestkitSeq(file: string, now: () => number = Date.now): Promise<number> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return now();
    throw err;
  }
  const cmd = parseTestkit(text);
  return cmd ? cmd.seq + 1 : now();
}

export async function sendTestkit(file: string, kit: Kit): Promise<TestkitCommand> {
  const cmd = { seq: await nextTestkitSeq(file), kit };
  await writeFileAtomic(file, formatTestkit(cmd));
  return cmd;
}

type TestkitReport = GameState['testkit'];

/** The line to print when the mod reports a new testkit result, or null. */
export function describeTestkitChange(prev: TestkitReport, next: TestkitReport): string | null {
  if (!next || (prev && prev.seq === next.seq)) return null;
  return `[JevPlays] testkit: ${next.result}`;
}
