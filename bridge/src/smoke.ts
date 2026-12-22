// Ask the real Jev about a few fixed states, to check the SDK fields and the answer format.
//   npm run smoke            4 calls (calm, crowd with low health, hungry, very tired)
// Reads TYPESAFE_API_KEY from bridge/.env and never prints it. Not part of npm test.
import 'dotenv/config';
import { ConfigError, loadAutopilotConfig } from './config.js';
import { describeState } from './describe.js';
import { createJevClient, JEV_SKILLS } from './jev.js';
import { StateSchema, type GameState } from './state.js';

const base = {
  ts: Date.now(),
  player: { health: 0.95, hunger: 0.1, thirst: 0.1, fatigue: 0.2, panic: 0, injured: false, bitten: false, x: 0, y: 0, z: 0, indoors: true },
  threats: { countWithin20: 0, nearest: [] },
  inventory: { food: 1, drinks: 1, weapon: 'Baseball Bat', weaponCondition: 0.9, meleeWeapons: 0 },
  world: { hour: 14, isNight: false, unlootedContainersNearby: 3 },
  skill: { name: 'wait', status: 'running', elapsedSec: 4 },
};

const CASES: { name: string; state: GameState }[] = [
  { name: 'calm, containers nearby', state: StateSchema.parse({ ...base, seq: 1 }) },
  {
    name: 'crowd, low health, worn weapon',
    state: StateSchema.parse({
      ...base,
      seq: 2,
      player: { ...base.player, health: 0.3, injured: true, panic: 0.8, indoors: false },
      threats: {
        countWithin20: 14,
        nearest: [
          { dist: 2.1, dir: 'N' },
          { dist: 2.8, dir: 'NE' },
          { dist: 3.5, dir: 'NW' },
          { dist: 4.0, dir: 'E' },
          { dist: 5.2, dir: 'N' },
        ],
      },
      inventory: { ...base.inventory, weaponCondition: 0.15 },
      skill: { name: 'fight', status: 'running', elapsedSec: 6 },
    }),
  },
  {
    name: 'hungry, food in bag, no zombies',
    state: StateSchema.parse({
      ...base,
      seq: 3,
      player: { ...base.player, hunger: 0.7 },
      skill: { name: 'loot', status: 'done', elapsedSec: 12 },
    }),
  },
  {
    name: 'very tired at night, no zombies (tsk_48)',
    state: StateSchema.parse({
      ...base,
      seq: 4,
      player: { ...base.player, fatigue: 0.92 },
      world: { ...base.world, hour: 23, isNight: true },
      skill: { name: 'loot', status: 'done', elapsedSec: 20 },
    }),
  },
];

async function main() {
  let cfg;
  try {
    cfg = loadAutopilotConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[smoke] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const client = createJevClient({ apiKey: cfg.apiKey, model: cfg.model, timeoutMs: 5000 });
  let calls = 0;
  for (const c of CASES) {
    const started = Date.now();
    calls += 1;
    try {
      const a = await client.ask(describeState(c.state), AbortSignal.timeout(5000));
      const probs = JEV_SKILLS.map((s) => `${s} ${a.probabilities[s].toFixed(2)}`).join(' ');
      console.log(
        `[smoke] ${c.name}: ${a.choice} (confidence ${a.confidence.toFixed(2)}) | ${probs} | danger ${a.danger.toFixed(2)} | ${Date.now() - started} ms | model ${a.model}, ${a.inputTokens ?? '?'} input tokens`,
      );
    } catch (err) {
      console.log(`[smoke] ${c.name}: FAILED after ${Date.now() - started} ms: ${(err as Error).message}`);
    }
  }
  console.log(`[smoke] ${calls} Jev calls`);
}

main().catch((err) => {
  console.error('[smoke] failed:', err);
  process.exit(1);
});
