// M3: the main loop. Each new state may become one question to Jev; Jev's answer may become a new
// command in action.txt. Plan: "主迴圈" and "錯誤處理".
//
//   - one Jev request at a time, and at most one per minIntervalMs (500 ms: 2 a second);
//   - a request that takes longer than timeoutMs (2 s) or fails writes nothing: the character
//     keeps its skill. After maxFailures (5) in a row the bridge writes `wait` once;
//   - state.json not changing for staleMs (5 s) means the game is paused or closed: no requests
//     until it changes again. The state already in the file when the bridge starts is not asked
//     about either, since it may be hours old;
//   - while a scenario runs (state.scenarioRunning), or for manualHoldMs after somebody sent a
//     skill by hand (`npm run cmd -- <skill>`), Jev is not asked: both own the character then;
//   - after writing a command, the loop waits up to settleMs for state.json to show the mod took
//     it, so a state from before the command is not judged as if the command had been ignored;
//   - every answer (and every failure) is one line in decisions.jsonl and one line on the terminal.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { nextSeq, parseAction, writeActionFile, type ActionCommand, type Skill } from './action.js';
import { decide, type Decision } from './decide.js';
import { describeState, stateSummary } from './describe.js';
import { JEV_SKILLS, type JevAnswer, type JevClient } from './jev.js';
import type { GameState } from './state.js';

export interface AutopilotSettings {
  /** Least confidence to switch away from a running skill (SWITCH_CONFIDENCE). */
  threshold: number;
  timeoutMs: number;
  minIntervalMs: number;
  staleMs: number;
  maxFailures: number;
  manualHoldMs: number;
  settleMs: number;
}

export const DEFAULT_SETTINGS: AutopilotSettings = {
  threshold: 0.6,
  timeoutMs: 2000,
  minIntervalMs: 500,
  staleMs: 5000,
  maxFailures: 5,
  manualHoldMs: 30000,
  settleMs: 2500,
};

export interface AutopilotDeps {
  client: JevClient;
  actionFile: string;
  logFile: string;
  settings: AutopilotSettings;
  now?: () => number;
  print?: (line: string) => void;
  /** Called with every record after it is logged (M4: the spectator panel). Its errors are caught. */
  onRecord?: (record: DecisionRecord) => void;
}

/** One line of decisions.jsonl. */
export interface DecisionRecord {
  time: string;
  kind: 'decision' | 'error' | 'fallback';
  state: ReturnType<typeof stateSummary>;
  description: string;
  jev: JevAnswer | null;
  error: string | null;
  decision: Decision | null;
  /** The command written to action.txt, or null when none was. */
  action: { seq: number; skill: Skill } | null;
  latencyMs: number | null;
  failuresInARow: number;
}

/** Why a state was not asked about; returned for tests and the occasional notice. */
export type SkipReason = 'first-state' | 'busy' | 'rate' | 'scenario' | 'manual' | 'settling';

const pct = (v: number) => `${Math.round(v * 100)}%`;
const p2 = (v: number) => v.toFixed(2).replace(/^0/, '');

export function formatDecisionLine(r: DecisionRecord): string {
  const s = r.state;
  const nearest = s.nearest != null ? ` (${s.nearest.toFixed(1)})` : '';
  const weapon = s.weapon ? `${s.weapon}${s.weaponCondition != null ? ` ${pct(s.weaponCondition)}` : ''}` : 'no weapon';
  const head = `[jev] #${s.seq} hp ${pct(s.health)} zeds ${s.zombies}${nearest} ${weapon}`;
  const what =
    r.action != null
      ? `${s.skill} -> ${r.action.skill} (${r.decision?.reason ?? r.kind}) seq ${r.action.seq}`
      : `${s.skill} kept (${r.decision?.reason ?? r.kind})`;
  if (!r.jev) return `${head} | ${r.kind === 'fallback' ? 'FALLBACK' : 'ERROR'} ${r.error} | ${what}`;
  const probs = JEV_SKILLS.map((k) => `${k} ${p2(r.jev!.probabilities[k])}`).join(' ');
  return `${head} | ${probs} | danger ${p2(r.jev.danger)} | ${r.latencyMs} ms | ${what}`;
}

export class Autopilot {
  private readonly deps: AutopilotDeps;
  private readonly now: () => number;
  private readonly print: (line: string) => void;

  private seenFirstState = false;
  private lastStateAt: number | null = null;
  private stale = false;
  private inFlight: Promise<void> | null = null;
  private lastAskAt: number | null = null;
  private failures = 0;
  /** The seq of the last command this bridge wrote, and the highest seq seen in action.txt. */
  private lastWrittenSeq: number | null = null;
  private knownActionSeq: number | null = null;
  private manualUntil = 0;
  private pending: { skill: Skill; at: number } | null = null;
  private lastSkip: SkipReason | null = null;
  private timer: NodeJS.Timeout | null = null;
  /** Calls made to Jev in this run, for the summary line. */
  calls = 0;

  constructor(deps: AutopilotDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.print = deps.print ?? ((line) => console.log(line));
  }

  /** Check for stale state once a second. */
  start(): void {
    this.timer ??= setInterval(() => this.checkStale(), 1000);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight;
  }

  /** True while state.json has not changed for staleMs. */
  checkStale(): boolean {
    if (this.lastStateAt === null) return false;
    const stale = this.now() - this.lastStateAt > this.deps.settings.staleMs;
    if (stale && !this.stale) {
      this.print(
        `[jev] state.json has not changed for ${this.deps.settings.staleMs / 1000} s: the game is paused or closed; not asking Jev until it changes`,
      );
    }
    this.stale = stale;
    return stale;
  }

  /**
   * A new state from the watcher. Returns the request it started (to await in tests), or the
   * reason it did not ask.
   */
  async onState(state: GameState): Promise<SkipReason | 'asked'> {
    const now = this.now();
    if (this.stale) this.print('[jev] state.json is changing again: asking Jev');
    this.stale = false;
    this.lastStateAt = now;

    if (this.inFlight) return 'busy';
    let result: SkipReason | 'asked' = 'busy';
    const run = (async () => {
      const skip = await this.skipReason(state, now);
      if (skip) {
        this.noteSkip(skip);
        result = skip;
        return;
      }
      this.lastSkip = null;
      this.lastAskAt = now;
      await this.ask(state);
      result = 'asked';
    })();
    // Set before any await, so a state arriving meanwhile is 'busy' and never starts a second request.
    this.inFlight = run.finally(() => {
      this.inFlight = null;
    });
    await this.inFlight;
    return result;
  }

  private noteSkip(skip: SkipReason): void {
    if (skip === this.lastSkip) return;
    this.lastSkip = skip;
    if (skip === 'scenario') this.print('[jev] a scenario is running: not asking Jev until it ends');
    if (skip === 'manual') {
      this.print(
        `[jev] a skill was sent by hand: not asking Jev for ${Math.round(this.deps.settings.manualHoldMs / 1000)} s`,
      );
    }
  }

  private async skipReason(state: GameState, now: number): Promise<SkipReason | null> {
    if (!this.seenFirstState) {
      // The file as it was when the bridge started: maybe from a game closed hours ago.
      this.seenFirstState = true;
      this.knownActionSeq = await this.readActionSeq();
      return 'first-state';
    }
    if (this.lastAskAt !== null && now - this.lastAskAt < this.deps.settings.minIntervalMs) return 'rate';
    if (state.scenarioRunning) return 'scenario';
    if (await this.manualCommandHolds(now)) return 'manual';
    if (this.pending) {
      const took = state.skill.name === this.pending.skill && state.skill.status === 'running';
      if (!took && now - this.pending.at < this.deps.settings.settleMs) return 'settling';
      this.pending = null;
    }
    return null;
  }

  private async readActionSeq(): Promise<number | null> {
    let text: string;
    try {
      text = await readFile(this.deps.actionFile, 'utf8');
    } catch {
      return null;
    }
    const r = parseAction(text, null);
    return r.kind === 'ok' ? r.command.seq : null;
  }

  /** A seq in action.txt newer than anything seen, and not ours, is a command sent by hand. */
  private async manualCommandHolds(now: number): Promise<boolean> {
    const seq = await this.readActionSeq();
    if (seq !== null && (this.knownActionSeq === null || seq > this.knownActionSeq)) {
      this.knownActionSeq = seq;
      if (seq !== this.lastWrittenSeq) {
        this.manualUntil = now + this.deps.settings.manualHoldMs;
        this.pending = null;
      }
    }
    return now < this.manualUntil;
  }

  private async ask(state: GameState): Promise<void> {
    const description = describeState(state);
    const started = this.now();
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`timed out after ${this.deps.settings.timeoutMs} ms`)),
      this.deps.settings.timeoutMs,
    );
    let answer: JevAnswer | null = null;
    let error: string | null = null;
    this.calls += 1;
    try {
      answer = await Promise.race([
        this.deps.client.ask(description, controller.signal),
        new Promise<never>((_, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
        }),
      ]);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
    const latencyMs = this.now() - started;

    if (answer) {
      this.failures = 0;
      const decision = decide(state.skill, answer.choice, answer.confidence, this.deps.settings.threshold, answer.probabilities);
      const action = decision.act
        ? await this.write(decision.skill, { confidence: answer.confidence.toFixed(2), source: 'jev' })
        : null;
      await this.record({ kind: 'decision', state, description, jev: answer, error: null, decision, action, latencyMs });
      return;
    }

    this.failures += 1;
    let action: DecisionRecord['action'] = null;
    let kind: DecisionRecord['kind'] = 'error';
    if (this.failures === this.deps.settings.maxFailures) {
      kind = 'fallback';
      action = await this.write('wait', { source: 'jev-fallback' });
      error = `${this.failures} Jev failures in a row, sent wait (last: ${error})`;
    }
    await this.record({ kind, state, description, jev: null, error, decision: null, action, latencyMs });
  }

  private async write(skill: Skill, extra: ActionCommand['extra']): Promise<{ seq: number; skill: Skill }> {
    const seq = Math.max(await nextSeq(this.deps.actionFile, this.now), (this.knownActionSeq ?? 0) + 1);
    await writeActionFile(this.deps.actionFile, { seq, skill, extra });
    this.lastWrittenSeq = seq;
    this.knownActionSeq = seq;
    this.pending = { skill, at: this.now() };
    return { seq, skill };
  }

  private async record(r: Omit<DecisionRecord, 'time' | 'state' | 'failuresInARow'> & { state: GameState }) {
    const line: DecisionRecord = {
      time: new Date(this.now()).toISOString(),
      kind: r.kind,
      state: stateSummary(r.state),
      description: r.description,
      jev: r.jev,
      error: r.error,
      decision: r.decision,
      action: r.action,
      latencyMs: r.latencyMs,
      failuresInARow: this.failures,
    };
    this.print(formatDecisionLine(line));
    try {
      this.deps.onRecord?.(line);
    } catch (err) {
      this.print(`[jev] onRecord failed: ${(err as Error).message}`);
    }
    try {
      await mkdir(path.dirname(this.deps.logFile), { recursive: true });
      await appendFile(this.deps.logFile, JSON.stringify(line) + '\n', 'utf8');
    } catch (err) {
      this.print(`[jev] could not write ${this.deps.logFile}: ${(err as Error).message}`);
    }
  }
}
