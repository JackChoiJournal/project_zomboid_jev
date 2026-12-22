// Send one skill to the JevPlays mod by hand (M2):  npm run cmd -- flee
// TEST ONLY:  npm run cmd -- testkit <kit>  puts test weapons in the inventory (testkit.ts).
// TEST ONLY:  npm run cmd -- scenario <name> [times]  sets up a situation and runs a skill on it (scenario.ts).
// TEST ONLY:  npm run cmd -- revive  heals the player and clears zombies within 10 tiles;
//             npm run cmd -- clearzombies [tiles]  clears zombies nearby (testkit.ts).
// TEST ONLY (M3):  npm run cmd -- horde [n]  spawns n zombies 6-12 tiles off, to see Jev pick flee.
import 'dotenv/config';
import { SKILLS, isSkill, sendCommand } from './action.js';
import { ConfigError, loadConfig } from './config.js';
import { MAX_TIMES, SCENARIOS, isScenario, isTimes, sendScenario } from './scenario.js';
import { KITS, MAX_HORDE, MAX_RANGE, isHordeCount, isKit, isRange, sendTestkit } from './testkit.js';

const USAGE = [
  `usage: npm run cmd -- <${SKILLS.join('|')}>`,
  `       npm run cmd -- testkit <${KITS.join('|')}>   (test only)`,
  `       npm run cmd -- scenario <${SCENARIOS.join('|')}> [times 1-${MAX_TIMES}]   (test only)`,
  `       npm run cmd -- revive   (test only: heal fully, clear zombies within 10 tiles)`,
  `       npm run cmd -- clearzombies [tiles 1-${MAX_RANGE}, default 10]   (test only)`,
  `       npm run cmd -- horde [zombies 1-${MAX_HORDE}, default 12]   (test only: spawn zombies 6-12 tiles off)`,
  '       npm run cmd -- tired   (test only: tiredness to 0.9, to see sleep)',
].join('\n');

async function main() {
  const args = process.argv.slice(2).map((a) => a.trim().toLowerCase());
  const mode =
    args[0] === 'testkit' ||
    args[0] === 'scenario' ||
    args[0] === 'revive' ||
    args[0] === 'clearzombies' ||
    args[0] === 'horde' ||
    args[0] === 'tired'
      ? args[0]
      : 'skill';
  const valid =
    mode === 'testkit'
      ? args.length === 2 && isKit(args[1]!)
      : mode === 'revive'
        ? args.length === 1
      : mode === 'clearzombies'
        ? args.length === 1 || (args.length === 2 && /^\d+$/.test(args[1]!) && isRange(Number(args[1])))
      : mode === 'tired'
        ? args.length === 1
      : mode === 'horde'
        ? args.length === 1 || (args.length === 2 && /^\d+$/.test(args[1]!) && isHordeCount(Number(args[1])))
      : mode === 'scenario'
        ? (args.length === 2 || (args.length === 3 && args[1] !== 'all' && isTimes(Number(args[2])))) &&
          isScenario(args[1]!)
        : args.length === 1 && isSkill(args[0]!);
  if (!valid) {
    console.error(USAGE);
    process.exit(2);
  }

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[cmd] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  if (mode === 'testkit') {
    const cmd = await sendTestkit(config.testkitFile, args[1] as (typeof KITS)[number]);
    console.log(`[cmd] seq=${cmd.seq} testkit=${cmd.kit} -> ${config.testkitFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] testkit: ..." once the mod has done it.');
    return;
  }
  if (mode === 'tired') {
    const cmd = await sendTestkit(config.testkitFile, 'tired');
    console.log(`[cmd] seq=${cmd.seq} tired -> ${config.testkitFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] testkit: tired: tiredness set to 0.90" once the mod has done it.');
    return;
  }
  if (mode === 'horde') {
    const count = args.length === 2 ? Number(args[1]) : undefined;
    const cmd = await sendTestkit(config.testkitFile, 'horde', undefined, count);
    console.log(`[cmd] seq=${cmd.seq} horde${cmd.count !== undefined ? ` ${cmd.count}` : ''} -> ${config.testkitFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] testkit: horde spawned ..." once the mod has done it.');
    return;
  }
  if (mode === 'revive' || mode === 'clearzombies') {
    const range = mode === 'clearzombies' && args.length === 2 ? Number(args[1]) : undefined;
    const cmd = await sendTestkit(config.testkitFile, mode === 'revive' ? 'revive' : 'nozombies', range);
    console.log(`[cmd] seq=${cmd.seq} ${mode}${cmd.range !== undefined ? ` ${cmd.range}` : ''} -> ${config.testkitFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] testkit: ..." once the mod has done it (console.txt too).');
    return;
  }
  if (mode === 'scenario') {
    const times = args.length === 3 ? Number(args[2]) : 1;
    const cmd = await sendScenario(config.scenarioFile, args[1] as (typeof SCENARIOS)[number], times);
    console.log(`[cmd] seq=${cmd.seq} scenario=${cmd.name}${cmd.times ? ` x${cmd.times}` : ''} -> ${config.scenarioFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] scenario <name>: PASS/FAIL (...)" for each one.');
    return;
  }
  const skill = args[0] as (typeof SKILLS)[number];
  const cmd = await sendCommand(config.actionFile, skill, { source: 'cli' });
  console.log(`[cmd] seq=${cmd.seq} skill=${cmd.skill} -> ${config.actionFile}`);
}

main().catch((err) => {
  console.error('[cmd] failed:', err);
  process.exit(1);
});
