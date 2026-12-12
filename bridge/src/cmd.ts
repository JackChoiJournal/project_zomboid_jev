// Send one skill to the JevPlays mod by hand (M2):  npm run cmd -- flee
// TEST ONLY:  npm run cmd -- testkit <kit>  puts test weapons in the inventory (testkit.ts).
// TEST ONLY:  npm run cmd -- scenario <name> [times]  sets up a situation and runs a skill on it (scenario.ts).
import 'dotenv/config';
import { SKILLS, isSkill, sendCommand } from './action.js';
import { ConfigError, loadConfig } from './config.js';
import { MAX_TIMES, SCENARIOS, isScenario, isTimes, sendScenario } from './scenario.js';
import { KITS, isKit, sendTestkit } from './testkit.js';

const USAGE = [
  `usage: npm run cmd -- <${SKILLS.join('|')}>`,
  `       npm run cmd -- testkit <${KITS.join('|')}>   (test only)`,
  `       npm run cmd -- scenario <${SCENARIOS.join('|')}> [times 1-${MAX_TIMES}]   (test only)`,
].join('\n');

async function main() {
  const args = process.argv.slice(2).map((a) => a.trim().toLowerCase());
  const mode = args[0] === 'testkit' ? 'testkit' : args[0] === 'scenario' ? 'scenario' : 'skill';
  const valid =
    mode === 'testkit'
      ? args.length === 2 && isKit(args[1]!)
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
