// Send one skill to the JevPlays mod by hand (M2):  npm run cmd -- flee
import 'dotenv/config';
import { SKILLS, isSkill, sendCommand } from './action.js';
import { ConfigError, loadConfig } from './config.js';

async function main() {
  const skill = process.argv[2]?.trim().toLowerCase();
  if (!skill || !isSkill(skill) || process.argv.length > 3) {
    console.error(`usage: npm run cmd -- <${SKILLS.join('|')}>`);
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

  const cmd = await sendCommand(config.actionFile, skill, { source: 'cli' });
  console.log(`[cmd] seq=${cmd.seq} skill=${cmd.skill} -> ${config.actionFile}`);
}

main().catch((err) => {
  console.error('[cmd] failed:', err);
  process.exit(1);
});
