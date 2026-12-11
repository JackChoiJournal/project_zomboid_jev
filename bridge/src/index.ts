import 'dotenv/config';
import { ConfigError, loadConfig } from './config.js';
import { formatState } from './format.js';
import { watchState } from './watcher.js';

function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[bridge] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  console.log(`[bridge] watching ${config.stateFile}${config.usePolling ? ` (polling every ${config.pollIntervalMs} ms)` : ''}`);
  console.log('[bridge] waiting for the JevPlays mod to write state; load a game with the mod enabled.');

  // Half-written files are expected about once in a while; only report repeated problems.
  let skipsInARow = 0;
  const watcher = watchState({
    file: config.stateFile,
    usePolling: config.usePolling,
    pollIntervalMs: config.pollIntervalMs,
    onState: (state) => {
      skipsInARow = 0;
      console.log(formatState(state));
    },
    onSkip: (result) => {
      if (result.kind === 'same-seq') return;
      skipsInARow += 1;
      if (skipsInARow === 3) {
        const detail = 'message' in result ? `: ${result.message}` : '';
        console.warn(`[bridge] state.json skipped 3 times in a row (${result.kind})${detail}`);
      }
    },
  });

  const stop = () => {
    void watcher.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
