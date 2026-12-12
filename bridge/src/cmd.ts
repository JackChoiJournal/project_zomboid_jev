// Send one skill to the JevPlays mod by hand (M2):  npm run cmd -- flee
// TEST ONLY:  npm run cmd -- testkit <kit>  puts test weapons in the inventory (testkit.ts).
// TEST ONLY:  npm run cmd -- scenario <name>  spawns a fight situation and runs fight (scenario.ts).
import 'dotenv/config';
import { SKILLS, isSkill, sendCommand } from './action.js';
import { ConfigError, loadConfig } from './config.js';
import { SCENARIOS, isScenario, sendScenario } from './scenario.js';
import { KITS, isKit, sendTestkit } from './testkit.js';

const USAGE = [
  `usage: npm run cmd -- <${SKILLS.join('|')}>`,
  `       npm run cmd -- testkit <${KITS.join('|')}>   (test only)`,
  `       npm run cmd -- scenario <${SCENARIOS.join('|')}>   (test only)`,
].join('\n');

async function main() {
  const args = process.argv.slice(2).map((a) => a.trim().toLowerCase());
  const mode = args[0] === 'testkit' ? 'testkit' : args[0] === 'scenario' ? 'scenario' : 'skill';
  const valid =
    mode === 'testkit'
      ? args.length === 2 && isKit(args[1]!)
      : mode === 'scenario'
        ? args.length === 2 && isScenario(args[1]!)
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
    const cmd = await sendScenario(config.scenarioFile, args[1] as (typeof SCENARIOS)[number]);
    console.log(`[cmd] seq=${cmd.seq} scenario=${cmd.name} -> ${config.scenarioFile}`);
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
