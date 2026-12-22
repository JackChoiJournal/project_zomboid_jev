// FAKE DATA ONLY: states and decisions for the panel demo, its screenshot and its tests. Nothing
// here calls Jev or reads the game.
import type { DecisionRecord } from '../autopilot.js';
import { stateSummary } from '../describe.js';
import { JEV_SKILLS, type JevSkill } from '../jev.js';
import { StateSchema, type GameState } from '../state.js';

export function fakeState(seq: number, over: { skill?: GameState['skill']; zombies?: number; health?: number } = {}): GameState {
  const zombies = over.zombies ?? 7;
  return StateSchema.parse({
    seq,
    ts: 1765467000123 + seq * 1000,
    player: {
      health: over.health ?? 0.82, hunger: 0.35, thirst: 0.18, fatigue: 0.4, panic: 0.6,
      injured: true, bitten: false, x: 10612, y: 9876, z: 0, indoors: false,
    },
    threats: {
      countWithin20: zombies,
      nearest: zombies > 0 ? [{ dist: 3.2, dir: 'N' }, { dist: 5.8, dir: 'NE' }].slice(0, zombies) : [],
    },
    inventory: { food: 2, drinks: 1, weapon: 'Baseball Bat', weaponCondition: 0.7 },
    world: { hour: 21, isNight: true, unlootedContainersNearby: 4 },
    skill: over.skill ?? { name: 'fight', status: 'running', elapsedSec: 4 },
  });
}

/** One fake decision: Jev chose `choice` with `probs` (in JEV_SKILLS order); `to` is the skill written, if any. */
export function fakeRecord(opts: {
  seq: number;
  time: string;
  from: GameState['skill'];
  choice: JevSkill | null;
  probs?: [number, number, number, number] | [number, number, number, number, number];
  danger?: number;
  to?: JevSkill | 'wait' | 'explore' | null;
  reason?: string;
  latencyMs?: number;
  inputTokens?: number;
  zombies?: number;
}): DecisionRecord {
  const state = fakeState(opts.seq, { skill: opts.from, zombies: opts.zombies });
  const probs = opts.probs ?? [0.25, 0.25, 0.25, 0.25];
  const jev =
    opts.choice === null
      ? null
      : {
          choice: opts.choice,
          confidence: Math.max(...probs) - 0.1,
          probabilities: Object.fromEntries(JEV_SKILLS.map((k, i) => [k, probs[i] ?? 0])) as Record<JevSkill, number>,
          danger: opts.danger ?? 0.3,
          model: 'jev-latest',
          inputTokens: opts.inputTokens ?? 180,
        };
  const to = opts.to ?? null;
  return {
    time: opts.time,
    kind: jev ? 'decision' : 'error',
    state: stateSummary(state),
    description: '(fake)',
    jev,
    error: jev ? null : 'timed out after 2000 ms',
    decision: jev
      ? to
        ? { act: true, skill: to as JevSkill, reason: (opts.reason ?? 'switch') as 'switch' }
        : { act: false, reason: (opts.reason ?? 'same') as 'same' }
      : null,
    action: to ? { seq: 1765467000000 + opts.seq, skill: to } : null,
    latencyMs: opts.latencyMs ?? 180,
    failuresInARow: jev ? 0 : 1,
  };
}

/** A short fight that turns into a flight: 12 decisions, some switches, one failed call. */
export function fakeRun(start = Date.parse('2026-12-22T12:00:00Z')): { states: GameState[]; records: DecisionRecord[] } {
  const t = (i: number) => new Date(start + i * 1000).toISOString();
  const run = (name: GameState['skill']['name'], elapsedSec: number, status: GameState['skill']['status'] = 'running') => ({
    name, status, elapsedSec,
  });
  const records: DecisionRecord[] = [
    fakeRecord({ seq: 100, time: t(0), from: run('wait', 30), choice: 'loot', probs: [0.05, 0.1, 0.7, 0.15], danger: 0.05, to: 'loot', reason: 'idle', zombies: 0 }),
    fakeRecord({ seq: 101, time: t(1), from: run('loot', 1), choice: 'loot', probs: [0.04, 0.08, 0.76, 0.12], danger: 0.04, reason: 'same', zombies: 0 }),
    fakeRecord({ seq: 102, time: t(2), from: run('loot', 2), choice: 'loot', probs: [0.06, 0.1, 0.71, 0.13], danger: 0.06, reason: 'same', zombies: 1 }),
    fakeRecord({ seq: 103, time: t(3), from: run('loot', 3), choice: 'fight', probs: [0.1, 0.48, 0.32, 0.1], danger: 0.3, reason: 'low-confidence', zombies: 2 }),
    fakeRecord({ seq: 104, time: t(4), from: run('loot', 4), choice: 'fight', probs: [0.12, 0.74, 0.1, 0.04], danger: 0.38, to: 'fight', reason: 'switch', zombies: 2 }),
    fakeRecord({ seq: 105, time: t(5), from: run('fight', 1), choice: 'fight', probs: [0.15, 0.72, 0.09, 0.04], danger: 0.41, reason: 'same', zombies: 3 }),
    fakeRecord({ seq: 106, time: t(6), from: run('fight', 2), choice: null, latencyMs: 2000, zombies: 4 }),
    fakeRecord({ seq: 107, time: t(7), from: run('fight', 3), choice: 'fight', probs: [0.3, 0.6, 0.06, 0.04], danger: 0.52, reason: 'same', zombies: 5 }),
    fakeRecord({ seq: 108, time: t(8), from: run('fight', 4), choice: 'flee', probs: [0.72, 0.21, 0.05, 0.02], danger: 0.66, to: 'flee', reason: 'flee', zombies: 9 }),
    fakeRecord({ seq: 109, time: t(9), from: run('flee', 1), choice: 'flee', probs: [0.81, 0.13, 0.04, 0.02], danger: 0.7, reason: 'same', zombies: 9 }),
    fakeRecord({ seq: 110, time: t(10), from: run('flee', 6, 'done'), choice: 'flee', probs: [0.55, 0.3, 0.1, 0.05], danger: 0.45, to: 'flee', reason: 'idle', zombies: 6 }),
    fakeRecord({ seq: 111, time: t(11), from: run('flee', 2), choice: 'flee', probs: [0.72, 0.21, 0.05, 0.02], danger: 0.62, reason: 'same', latencyMs: 203, zombies: 7 }),
  ];
  const states = [fakeState(112, { skill: run('flee', 3), zombies: 7, health: 0.64 })];
  return { states, records };
}
