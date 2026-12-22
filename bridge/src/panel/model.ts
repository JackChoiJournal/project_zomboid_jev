// M4: what the spectator panel shows, built from the states and decisions the bridge already has.
// Pure (no server, no clock of its own), so the shape, the last-10 list and the cost are unit tested.
//
// The panel is sent the whole snapshot every time something changes (one state a second, one
// decision at most twice a second): it is a few hundred bytes, and a page that opens late or
// reconnects needs no history to catch up.
import type { DecisionRecord } from '../autopilot.js';
import { JEV_SKILLS, type JevSkill } from '../jev.js';
import type { GameState } from '../state.js';

/** Jev's price (plan, "技術決策"): input tokens cost 0.042 USD per million, output is free. */
export const USD_PER_MILLION_INPUT_TOKENS = 0.042;
/** How many decisions the panel lists. */
export const RECENT_DECISIONS = 10;

export interface PanelDecision {
  time: string;
  seq: number;
  kind: DecisionRecord['kind'];
  /** Jev's choice, its probability (the same number as the bar) and Jev's confidence; null when the call failed. */
  choice: JevSkill | null;
  probability: number | null;
  confidence: number | null;
  /** The skill before the decision, as `name/status`. */
  from: string;
  /** The skill written to action.txt, or null when nothing was written. */
  to: string | null;
  /** decide()'s reason, or the error for a failed call. */
  reason: string;
  /** True when a command was written and it is a different skill from the one before. */
  switched: boolean;
  /** tsk_49: where an explore that was written heads (house, road or random); null otherwise. */
  explore: DecisionRecord['explore'] | null;
  latencyMs: number | null;
}

export interface PanelSnapshot {
  updatedAt: string;
  model: string | null;
  /** M6 (Claude's long-term goal and why). Always null until then; the page keeps the space empty. */
  goal: { goal: string; why: string } | null;
  skill: GameState['skill'] | null;
  /** When the latest game state arrived; null until the game has sent one (the page then says it is waiting). */
  stateAt: string | null;
  /** In-game hour and whether it is night, so the page can say why the game screen is dark. */
  world: { hour: number; isNight: boolean } | null;
  status: { health: number; hunger: number; thirst: number; zombies: number; nearest: number | null } | null;
  /** Jev's latest answer that came back. */
  jev: {
    time: string;
    choice: JevSkill;
    confidence: number;
    probabilities: Record<JevSkill, number>;
    danger: number;
  } | null;
  /** Latency of the latest call, failed or not. */
  latencyMs: number | null;
  calls: number;
  failedCalls: number;
  inputTokens: number;
  costUsd: number;
  /** Newest first, at most RECENT_DECISIONS. */
  recent: PanelDecision[];
}

export function costUsd(inputTokens: number): number {
  return (inputTokens * USD_PER_MILLION_INPUT_TOKENS) / 1_000_000;
}

export function toPanelDecision(r: DecisionRecord): PanelDecision {
  const before = r.state.skill.split('/')[0];
  return {
    time: r.time,
    seq: r.state.seq,
    kind: r.kind,
    choice: r.jev?.choice ?? null,
    probability: r.jev ? r.jev.probabilities[r.jev.choice] : null,
    confidence: r.jev?.confidence ?? null,
    from: r.state.skill,
    to: r.action?.skill ?? null,
    reason: r.decision?.reason ?? r.error ?? r.kind,
    switched: r.action != null && r.action.skill !== before,
    explore: r.explore ?? null,
    latencyMs: r.latencyMs,
  };
}

export class PanelModel {
  private snap: PanelSnapshot;

  constructor(opts: { model?: string | null; now?: () => number } = {}) {
    this.now = opts.now ?? Date.now;
    this.snap = {
      updatedAt: new Date(this.now()).toISOString(),
      model: opts.model ?? null,
      goal: null,
      skill: null,
      stateAt: null,
      world: null,
      status: null,
      jev: null,
      latencyMs: null,
      calls: 0,
      failedCalls: 0,
      inputTokens: 0,
      costUsd: 0,
      recent: [],
    };
  }

  private readonly now: () => number;

  /** A new state from the watcher: skill, seconds and the status card. */
  onState(s: GameState): void {
    this.snap.skill = { ...s.skill };
    this.snap.stateAt = new Date(this.now()).toISOString();
    this.snap.world = { hour: s.world.hour, isNight: s.world.isNight };
    this.snap.status = {
      health: s.player.health,
      hunger: s.player.hunger,
      thirst: s.player.thirst,
      zombies: s.threats.countWithin20,
      nearest: s.threats.nearest[0]?.dist ?? null,
    };
    this.touch();
  }

  /** One line of decisions.jsonl: one Jev call, answered or not. */
  onDecision(r: DecisionRecord): void {
    this.snap.calls += 1;
    this.snap.latencyMs = r.latencyMs;
    if (r.jev) {
      this.snap.model = r.jev.model;
      this.snap.inputTokens += r.jev.inputTokens ?? 0;
      this.snap.costUsd = costUsd(this.snap.inputTokens);
      const probabilities = {} as Record<JevSkill, number>;
      for (const k of JEV_SKILLS) probabilities[k] = r.jev.probabilities[k];
      this.snap.jev = {
        time: r.time,
        choice: r.jev.choice,
        confidence: r.jev.confidence,
        probabilities,
        danger: r.jev.danger,
      };
    } else {
      this.snap.failedCalls += 1;
    }
    this.snap.recent = [toPanelDecision(r), ...this.snap.recent].slice(0, RECENT_DECISIONS);
    this.touch();
  }

  snapshot(): PanelSnapshot {
    return structuredClone(this.snap);
  }

  private touch(): void {
    this.snap.updatedAt = new Date(this.now()).toISOString();
  }
}
