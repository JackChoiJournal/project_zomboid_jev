import { readFile } from 'node:fs/promises';
import { watch, type FSWatcher } from 'chokidar';
import { parseState, type GameState, type ReadResult } from './state.js';

export interface StateWatcherOptions {
  file: string;
  usePolling: boolean;
  pollIntervalMs: number;
  onState: (state: GameState) => void;
  onSkip?: (result: Exclude<ReadResult, { kind: 'ok' }>) => void;
}

export interface StateWatcher {
  /** Read the file now; used by the watcher and by tests. */
  check(): Promise<ReadResult | null>;
  close(): Promise<void>;
}

export function watchState(opts: StateWatcherOptions): StateWatcher {
  let lastSeq: number | null = null;
  // Reads run one after another, so lastSeq is never read and written by two reads at once.
  let queue: Promise<unknown> = Promise.resolve();

  async function readOnce(): Promise<ReadResult | null> {
    let text: string;
    try {
      text = await readFile(opts.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
    const result = parseState(text, lastSeq);
    if (result.kind === 'ok') {
      lastSeq = result.state.seq;
      opts.onState(result.state);
    } else {
      opts.onSkip?.(result);
    }
    return result;
  }

  function check(): Promise<ReadResult | null> {
    const next = queue.then(readOnce, readOnce);
    queue = next.catch(() => undefined);
    return next;
  }

  const watcher: FSWatcher = watch(opts.file, {
    ignoreInitial: false,
    usePolling: opts.usePolling,
    interval: opts.pollIntervalMs,
  });
  const onEvent = () => void check().catch((err) => console.error('[bridge] read failed:', err));
  watcher.on('add', onEvent).on('change', onEvent);

  return {
    check,
    close: () => watcher.close(),
  };
}
