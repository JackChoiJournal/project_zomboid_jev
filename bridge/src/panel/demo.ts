// npm run panel:demo
// The panel with FAKE decisions, one a second on a loop: to place it in OBS or check how it looks
// without the game or Jev. Ctrl+C to stop. Uses PANEL_PORT (5173) like npm start, so stop the
// bridge first or set PANEL_PORT to another port.
import 'dotenv/config';
import { ConfigError, loadPanelConfig } from '../config.js';
import { fakeRun, fakeState } from './fake.js';
import type { GameState } from '../state.js';
import { Panel } from './server.js';

async function main() {
  let port;
  try {
    port = loadPanelConfig().port;
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[panel:demo] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  const panel = new Panel({ port, model: 'jev-latest (fake)' });
  if (!(await panel.start())) process.exit(1);
  console.log(`[panel:demo] FAKE data on ${panel.url}; Ctrl+C to stop`);

  let i = 0;
  let { records } = fakeRun();
  const timer = setInterval(() => {
    if (i === records.length) {
      i = 0;
      ({ records } = fakeRun(Date.now()));
    }
    const r = records[i++]!;
    panel.onDecision({ ...r, time: new Date().toISOString() });
    const [name, status] = r.state.skill.split('/') as [GameState['skill']['name'], GameState['skill']['status']];
    panel.onState(fakeState(r.state.seq, { skill: { name, status, elapsedSec: i % 7 }, zombies: r.state.zombies }));
  }, 1000);

  const stop = () => {
    clearInterval(timer);
    void panel.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main();
