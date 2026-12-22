// TEST ONLY: put the weapons the fight test needs into the player's inventory.
//   npm run cmd -- testkit <gun|emptygun|melee|all|clear>
// and keep a test going (the mod's Rescue.lua, tsk_25):
//   npm run cmd -- revive              heal fully (wounds, bites, infection), clear zombies within 10
//   npm run cmd -- clearzombies [n]    clear zombies within n tiles (10 when left out, 1-MAX_RANGE)
// and set up the M3 crowd check (tsk_34):
//   npm run cmd -- horde [n]           spawn n zombies (12 when left out, 1-MAX_HORDE) 6-12 tiles off
// and the sleep check (tsk_48):
//   npm run cmd -- tired               set tiredness to 0.9 (the mod's TestKit.TIRED_FATIGUE)
// Writes <dataDir>/testkit.txt (config.ts: mod_storage/jevplays/JevPlays from game 42.23, Lua/JevPlays before); the mod's TestKit.lua reads it. This is not a skill:
// it is kept out of SKILLS (action.ts), so it never reaches the list Jev picks skills from.
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './action.js';
import type { GameState } from './state.js';

export const KITS = ['gun', 'emptygun', 'melee', 'all', 'clear'] as const;
/** Sent by their own commands (revive, clearzombies), not by `testkit <kit>`. No kit name is a
 * prefix of another (the mod relies on it), so clearzombies travels as `nozombies`. */
export const RESCUE_KITS = ['revive', 'nozombies', 'horde', 'tired'] as const;
export type Kit = (typeof KITS)[number] | (typeof RESCUE_KITS)[number];
/** clearzombies range limit: Rescue.MAX_RANGE in the mod. */
export const MAX_RANGE = 50;
/** horde count limit: TestKit.HORDE_MAX in the mod. */
export const MAX_HORDE = 40;

export function isHordeCount(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= MAX_HORDE;
}

export function isRange(n: number): boolean {
  return Number.isInteger(n) && n >= 1 && n <= MAX_RANGE;
}

/** A kit `testkit <kit>` may send. */
export function isKit(s: string): s is (typeof KITS)[number] {
  return (KITS as readonly string[]).includes(s);
}

function isAnyKit(s: string): s is Kit {
  return isKit(s) || (RESCUE_KITS as readonly string[]).includes(s);
}

export interface TestkitCommand {
  seq: number;
  kit: Kit;
  /** nozombies only: tiles. */
  range?: number;
  /** horde only: how many zombies. */
  count?: number;
}

/** range and count go before kit, so a file cut short never carries a whole kit with half a number. */
export function formatTestkit(cmd: TestkitCommand): string {
  const range = cmd.range !== undefined ? `range=${cmd.range}\n` : '';
  const count = cmd.count !== undefined ? `count=${cmd.count}\n` : '';
  return `seq=${cmd.seq}\n${range}${count}kit=${cmd.kit}\n`;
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
  if (!Number.isSafeInteger(seq) || seq <= 0 || !isAnyKit(kit)) return null;
  const cmd: TestkitCommand = { seq, kit };
  if (values.range !== undefined) {
    const range = /^\d+$/.test(values.range) ? Number(values.range) : NaN;
    if (!isRange(range)) return null;
    cmd.range = range;
  }
  if (values.count !== undefined) {
    const count = /^\d+$/.test(values.count) ? Number(values.count) : NaN;
    if (!isHordeCount(count)) return null;
    cmd.count = count;
  }
  return cmd;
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

export async function sendTestkit(file: string, kit: Kit, range?: number, count?: number): Promise<TestkitCommand> {
  const cmd: TestkitCommand = {
    seq: await nextTestkitSeq(file),
    kit,
    ...(range !== undefined ? { range } : {}),
    ...(count !== undefined ? { count } : {}),
  };
  await writeFileAtomic(file, formatTestkit(cmd));
  return cmd;
}

type TestkitReport = GameState['testkit'];

/** The line to print when the mod reports a new testkit result, or null. */
export function describeTestkitChange(prev: TestkitReport, next: TestkitReport): string | null {
  if (!next || (prev && prev.seq === next.seq)) return null;
  return `[JevPlays] testkit: ${next.result}`;
}
