import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** Skills the JevPlays mod runs from action.txt (M2). travel comes in M6. */
// explore (tsk_46): the bridge's stand-in for wait when nothing is near; Jev does not pick it.
export const SKILLS = ['flee', 'fight', 'loot', 'eat', 'sneak', 'sleep', 'wait', 'explore'] as const;
export type Skill = (typeof SKILLS)[number];

export function isSkill(s: string): s is Skill {
  return (SKILLS as readonly string[]).includes(s);
}

export interface ActionCommand {
  seq: number;
  skill: Skill;
  /** Extra keys (confidence, source...) are written for debugging; the mod ignores them. */
  extra?: Record<string, string | number>;
}

export type ActionReadResult =
  | { kind: 'ok'; command: ActionCommand }
  | { kind: 'incomplete' }
  | { kind: 'stale'; seq: number };

/** key=value, one per line, seq first. Same format the mod's Action.lua reads. */
export function formatAction(cmd: ActionCommand): string {
  const lines = [`seq=${cmd.seq}`, `skill=${cmd.skill}`];
  for (const [k, v] of Object.entries(cmd.extra ?? {})) {
    if (!/^\w+$/.test(k) || k === 'seq' || k === 'skill') throw new Error(`bad action key "${k}"`);
    lines.push(`${k}=${String(v).replace(/[\r\n]/g, ' ')}`);
  }
  return lines.join('\n') + '\n';
}

/**
 * Parse action.txt the way the mod does (mod/JevPlays/.../Action.lua):
 * seq and a known skill must both be there, or the file is incomplete (half-written);
 * a seq not larger than lastSeq is stale (already handled).
 */
export function parseAction(text: string, lastSeq: number | null): ActionReadResult {
  const values: Record<string, string> = {};
  for (const line of text.split(/\r?\n|\r/)) {
    const m = /^\s*(\w+)\s*=(.*)$/.exec(line);
    if (m) values[m[1]!] = m[2]!.trim();
  }
  const seqText = values.seq;
  const skill = values.skill;
  if (!seqText || !/^\d+$/.test(seqText) || !skill || !isSkill(skill)) return { kind: 'incomplete' };
  const seq = Number(seqText);
  if (seq <= 0 || !Number.isSafeInteger(seq)) return { kind: 'incomplete' };
  if (lastSeq !== null && seq <= lastSeq) return { kind: 'stale', seq };
  return { kind: 'ok', command: { seq, skill } };
}

/**
 * The seq for the next command: one more than the one in action.txt, so it carries on across
 * bridge restarts. With no readable file, the current time in ms, which is larger than any
 * seq written before.
 */
export async function nextSeq(file: string, now: () => number = Date.now): Promise<number> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return now();
    throw err;
  }
  const r = parseAction(text, null);
  return r.kind === 'ok' ? r.command.seq + 1 : now();
}

const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Write action.txt so the mod never reads half a file: write action.txt.tmp, then rename it
 * over action.txt. On Windows drives the rename can fail for a moment while the game has the
 * file open for reading, so it is retried briefly.
 */
export async function writeActionFile(file: string, cmd: ActionCommand, retries = 20): Promise<void> {
  await writeFileAtomic(file, formatAction(cmd), retries);
}

/** Write text to file.tmp, then rename it over file (retried as above). */
export async function writeFileAtomic(file: string, text: string, retries = 20): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, text, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(tmp, file);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!RETRY_CODES.has(code) || attempt >= retries) throw err;
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

/** Write the next command for skill and return it. */
export async function sendCommand(
  file: string,
  skill: Skill,
  extra?: ActionCommand['extra'],
): Promise<ActionCommand> {
  const cmd: ActionCommand = { seq: await nextSeq(file), skill, ...(extra ? { extra } : {}) };
  await writeActionFile(file, cmd);
  return cmd;
}
