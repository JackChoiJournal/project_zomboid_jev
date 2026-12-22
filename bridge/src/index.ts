// npm start        auto mode (M3): ask Jev about each new state and send it the skill it picks.
// npm run watch    print each state only (M1/M2); skills are sent by hand with npm run cmd.
// In both, `npm run cmd -- <skill|scenario|testkit|...>` still works from another terminal.
import 'dotenv/config';
import { Autopilot } from './autopilot.js';
import { ConfigError, loadAutopilotConfig, loadConfig, loadPanelConfig, type PanelConfig } from './config.js';
import { createJevClient } from './jev.js';
import { describeSkillChange, formatState } from './format.js';
import { Panel } from './panel/server.js';
import { newScenarioLines } from './scenario.js';
import { describeTestkitChange } from './testkit.js';
import { watchState } from './watcher.js';

function main() {
  const auto = !process.argv.slice(2).includes('--watch');
  let config;
  let autoConfig;
  let panelConfig: PanelConfig | undefined;
  try {
    config = loadConfig();
    if (auto) {
      autoConfig = loadAutopilotConfig();
      panelConfig = loadPanelConfig();
    }
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[bridge] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }

  console.log(`[bridge] watching ${config.stateFile}${config.usePolling ? ` (polling every ${config.pollIntervalMs} ms)` : ''}`);
  console.log('[bridge] waiting for the JevPlays mod to write state; load a game with the mod enabled.');
  let autopilot: Autopilot | null = null;
  let panel: Panel | null = null;
  if (autoConfig) {
    if (panelConfig?.enabled) {
      // M4: the panel only listens and shows; whatever happens to it, the loop below goes on.
      const p = new Panel({ port: panelConfig.port, model: autoConfig.model });
      panel = p;
      void p.start().then((ok) => {
        if (ok) console.log(`[panel] spectator panel on ${p.url} (127.0.0.1 only; add it to OBS as a browser source)`);
        else console.log('[panel] the bridge goes on without the panel');
      });
    } else {
      console.log('[panel] off (PANEL=off)');
    }
    autopilot = new Autopilot({
      client: createJevClient({ apiKey: autoConfig.apiKey, model: autoConfig.model, timeoutMs: autoConfig.settings.timeoutMs }),
      actionFile: config.actionFile,
      logFile: autoConfig.logFile,
      settings: autoConfig.settings,
      onRecord: (record) => panel?.onDecision(record),
    });
    autopilot.start();
    const st = autoConfig.settings;
    console.log(`[bridge] AUTO mode: asking ${autoConfig.model} about each new state; decisions -> ${autoConfig.logFile}`);
    console.log(
      `[bridge] switch confidence ${st.threshold}, timeout ${st.timeoutMs} ms, ${st.maxFailures} failures -> wait, a skill sent by hand holds Jev ${st.manualHoldMs / 1000} s`,
    );
    console.log(
      `[bridge] M5: a skill that fails at once cools ${st.cooldownMs / 1000} s; while a skill runs Jev is asked on a clear change or every ${st.reaskMs / 1000} s (${st.waitReaskMs / 1000} s in wait)`,
    );
    console.log(
      `[bridge] tsk_45: flee is unusable while no zombie has noticed the survivor and none is within ${st.unnoticedSafeTiles} tiles; sneak is the fifth skill`,
    );
    console.log(
      `[bridge] tsk_48: sleep is the sixth skill, usable from tiredness ${st.sleepFatigueMin} with no zombie within 20; while asleep only flee or fight take over`,
    );
    console.log(
      `[bridge] tsk_46: nothing usable and no zombie within 20 -> explore, ${st.explore.legTiles} tiles a leg; new heading after ${st.explore.headingTiles} tiles, ${st.explore.headingMs / 1000} s or a failed leg`,
    );
    console.log('[bridge] only print state, no Jev: npm run watch');
  } else {
    console.log('[bridge] WATCH mode: printing state only, Jev is not asked.');
  }
  console.log('[bridge] send a skill by hand from another terminal: npm run cmd -- <flee|fight|loot|eat|sneak|sleep|wait|explore>');

  // Half-written files are expected about once in a while; only report repeated problems.
  let skipsInARow = 0;
  let lastSkill: Parameters<typeof describeSkillChange>[0] = null;
  let lastTestkit: Parameters<typeof describeTestkitChange>[0] = null;
  let lastScenario: Parameters<typeof newScenarioLines>[0] = null;
  const watcher = watchState({
    file: config.stateFile,
    usePolling: config.usePolling,
    pollIntervalMs: config.pollIntervalMs,
    onState: (state) => {
      skipsInARow = 0;
      const change = describeSkillChange(lastSkill, state.skill);
      if (change) console.log(change);
      lastSkill = state.skill;
      const testkit = describeTestkitChange(lastTestkit, state.testkit);
      if (testkit) console.log(testkit);
      lastTestkit = state.testkit;
      for (const line of newScenarioLines(lastScenario, state.scenario)) console.log(line);
      lastScenario = state.scenario;
      panel?.onState(state);
      if (autopilot) {
        autopilot.onState(state).catch((err) => console.error('[jev] loop failed:', err));
      } else {
        console.log(formatState(state));
      }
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
    void Promise.all([watcher.close(), autopilot?.stop(), panel?.close()]).then(() => {
      if (autopilot) console.log(`[bridge] stopped; ${autopilot.calls} Jev calls this run`);
      process.exit(0);
    });
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main();
