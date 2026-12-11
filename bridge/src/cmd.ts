// Send one skill to the JevPlays mod by hand (M2):  npm run cmd -- flee
// TEST ONLY:  npm run cmd -- testkit <kit>  puts test weapons in the inventory (testkit.ts).
import 'dotenv/config';
import { SKILLS, isSkill, sendCommand } from './action.js';
import { ConfigError, loadConfig } from './config.js';
import { KITS, isKit, sendTestkit } from './testkit.js';

const USAGE = [
  `usage: npm run cmd -- <${SKILLS.join('|')}>`,
  `       npm run cmd -- testkit <${KITS.join('|')}>   (test only)`,
].join('\n');

async function main() {
  const args = process.argv.slice(2).map((a) => a.trim().toLowerCase());
  const isTestkit = args[0] === 'testkit';
  const valid = isTestkit ? args.length === 2 && isKit(args[1]!) : args.length === 1 && isSkill(args[0]!);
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

  if (isTestkit) {
    const cmd = await sendTestkit(config.testkitFile, args[1] as (typeof KITS)[number]);
    console.log(`[cmd] seq=${cmd.seq} testkit=${cmd.kit} -> ${config.testkitFile}`);
    console.log('[cmd] the bridge prints "[JevPlays] testkit: ..." once the mod has done it.');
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
