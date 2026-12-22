import { z } from 'zod';

const unit = z.number().min(0).max(1);

export const DIRECTIONS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

// Mirrors what mod/JevPlays/.../State.lua writes. Lua drops keys whose value is nil,
// so fields that can be nil in Lua (weapon, weaponCondition) are optional here.
export const StateSchema = z.object({
  seq: z.number().int().positive(),
  ts: z.number(),
  player: z.object({
    health: unit,
    hunger: unit,
    thirst: unit,
    fatigue: unit,
    panic: unit,
    injured: z.boolean(),
    bitten: z.boolean(),
    x: z.number(),
    y: z.number(),
    z: z.number(),
    indoors: z.boolean(),
  }),
  threats: z.object({
    countWithin20: z.number().int().nonnegative(),
    // tsk_45: zombies within 20 tiles whose target is the player (they noticed it and come for it),
    // and the same per zombie in nearest. Absent from older mods.
    noticedCount: z.number().int().nonnegative().nullish(),
    nearest: z.array(
      z.object({ dist: z.number().nonnegative(), dir: z.enum(DIRECTIONS), noticed: z.boolean().nullish() }),
    ),
  }),
  inventory: z.object({
    food: z.number().int().nonnegative(),
    drinks: z.number().int().nonnegative(),
    weapon: z.string().nullish(),
    weaponCondition: unit.nullish(),
    // M3: melee weapons in the inventory other than the one in hand (fight equips the best).
    meleeWeapons: z.number().int().nonnegative().nullish(),
  }),
  world: z.object({
    hour: z.number().int().min(0).max(23),
    isNight: z.boolean(),
    // Unsearched containers loot could go to: those within 8 tiles, or when there are none, those
    // within 40 (tsk_43). nearestContainerTiles is how far the nearest is; absent when there is none.
    unlootedContainersNearby: z.number().int().nonnegative(),
    nearestContainerTiles: z.number().nonnegative().nullish(),
    // tsk_44: how far the nearest clean water (sink, tap, bath, barrel) within 20 tiles is; absent when none.
    waterSourceTiles: z.number().nonnegative().nullish(),
    // tsk_44 (cnv_154): how far the far container count and the water scan looked: 40 and 20 tiles,
    // 100 and 60 when hungry or thirsty. Absent from older mods (then 40 and 20).
    containerSearchTiles: z.number().int().positive().nullish(),
    waterSearchTiles: z.number().int().positive().nullish(),
  }),
  // TEST ONLY: the result of the last `npm run cmd -- testkit` since the game loaded.
  testkit: z.object({ seq: z.number().int().positive(), result: z.string() }).nullish(),
  // TEST ONLY: the result lines of the last `npm run cmd -- scenario` since the game loaded.
  scenario: z.object({ seq: z.number().int().positive(), lines: z.array(z.string()) }).nullish(),
  // TEST ONLY (M3): a scenario is running, so the autopilot stays out of its way.
  scenarioRunning: z.boolean().nullish(),
  // tsk_49: where explore would head now: the nearest house not visited (A), a road ahead (B), or
  // random (C, the bridge's heading). Older mods leave it out.
  explore: z
    .object({
      kind: z.enum(['house', 'road', 'random']),
      tiles: z.number().nonnegative().nullish(),
      heading: z.number().nullish(),
    })
    .nullish(),
  skill: z.object({
    name: z.enum(['flee', 'fight', 'loot', 'eat', 'sneak', 'sleep', 'wait', 'explore', 'travel']),
    status: z.enum(['running', 'done', 'failed']),
    elapsedSec: z.number().nonnegative(),
  }),
});

export type GameState = z.infer<typeof StateSchema>;

export type ReadResult =
  | { kind: 'ok'; state: GameState }
  | { kind: 'empty' }
  | { kind: 'parse-error'; message: string }
  | { kind: 'invalid'; message: string }
  | { kind: 'same-seq'; seq: number };

/**
 * Turn the raw text of state.json into a state, or say why it was skipped.
 * The Lua side cannot write atomically, so a half-written file is normal and is skipped.
 * Only an unchanged seq is skipped: a lower seq means the game was restarted.
 */
export function parseState(text: string, lastSeq: number | null): ReadResult {
  if (text.trim() === '') return { kind: 'empty' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { kind: 'parse-error', message: (err as Error).message };
  }
  const result = StateSchema.safeParse(raw);
  if (!result.success) {
    return { kind: 'invalid', message: z.prettifyError(result.error) };
  }
  if (lastSeq !== null && result.data.seq === lastSeq) {
    return { kind: 'same-seq', seq: lastSeq };
  }
  return { kind: 'ok', state: result.data };
}
