// Copies mod/JevPlays into <ZOMBOID_DIR>/mods/JevPlays, replacing what is there, and writes
// JevPlays/Build.lua into the copy with the git commit. Main.lua prints it at load
// ("[JevPlays] loaded build <sha>"), so console.txt shows which code the game really runs.
//
// The game reads mod Lua only when it starts: going back to the main menu and loading the save
// again keeps running the old code. After deploying, quit the game to the desktop and start it.
import 'dotenv/config';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError, loadConfig } from './config.js';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const source = path.join(repoRoot, 'mod', 'JevPlays');
const buildFile = path.join('42', 'media', 'lua', 'client', 'JevPlays', 'Build.lua');

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
}

/** Short commit, with -dirty when mod/ has changes that are not committed. */
function buildId(): string {
  const sha = git('rev-parse', '--short', 'HEAD');
  const dirty = git('status', '--porcelain', '--', 'mod') !== '';
  return dirty ? `${sha}-dirty` : sha;
}

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[deploy] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  const target = path.join(config.zomboidDir, 'mods', 'JevPlays');
  const build = buildId();
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true });
  writeFileSync(path.join(target, buildFile), `-- written by npm run deploy\nreturn '${build}'\n`);

  console.log(`[deploy] copied ${source} -> ${target}`);
  console.log(`[deploy] build ${build}`);
  console.log('[deploy] quit the game to the desktop and start it again: loading the save from the');
  console.log(`[deploy] main menu keeps the old code. console.txt should then say "[JevPlays] loaded build ${build}".`);
}

main();
