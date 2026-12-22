// M4 (tsk_38): the spectator panel. Fake decisions only: no test calls Jev or needs the game.
import { createServer, type Server } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Autopilot, DEFAULT_SETTINGS } from '../src/autopilot.js';
import { ConfigError, loadPanelConfig } from '../src/config.js';
import { JEV_SKILLS, type JevAnswer } from '../src/jev.js';
import { fakeRecord, fakeRun, fakeState } from '../src/panel/fake.js';
import { costUsd, PanelModel, RECENT_DECISIONS, toPanelDecision, USD_PER_MILLION_INPUT_TOKENS } from '../src/panel/model.js';
import { Panel, PANEL_HOST, type PanelMessage } from '../src/panel/server.js';

const T = '2026-12-22T12:00:00.000Z';
const running = (name: 'flee' | 'fight' | 'loot' | 'eat' | 'wait', elapsedSec = 3) => ({ name, status: 'running' as const, elapsedSec });

describe('toPanelDecision: which decisions changed the skill', () => {
  it('a written command for a different skill is a switch', () => {
    const d = toPanelDecision(fakeRecord({ seq: 1, time: T, from: running('loot'), choice: 'fight', probs: [0.1, 0.74, 0.1, 0.06], to: 'fight', reason: 'switch' }));
    expect(d).toMatchObject({ seq: 1, choice: 'fight', from: 'loot/running', to: 'fight', reason: 'switch', switched: true });
    expect(d.probability).toBe(0.74);
  });

  it('the same skill sent again after it ended is not a switch', () => {
    const r = fakeRecord({ seq: 2, time: T, from: { name: 'flee', status: 'done', elapsedSec: 6 }, choice: 'flee', to: 'flee', reason: 'idle' });
    expect(toPanelDecision(r)).toMatchObject({ to: 'flee', switched: false });
  });

  it('no command written is not a switch; the reason says why it was kept', () => {
    const d = toPanelDecision(fakeRecord({ seq: 3, time: T, from: running('loot'), choice: 'fight', reason: 'low-confidence' }));
    expect(d).toMatchObject({ to: null, reason: 'low-confidence', switched: false });
  });

  it('a failed call has no choice and keeps the error as the reason', () => {
    const d = toPanelDecision(fakeRecord({ seq: 4, time: T, from: running('fight'), choice: null, latencyMs: 2000 }));
    expect(d).toMatchObject({ kind: 'error', choice: null, probability: null, confidence: null, to: null, switched: false, latencyMs: 2000 });
    expect(d.reason).toMatch(/timed out/);
  });

  it('the fallback wait after a fight is a switch', () => {
    const r = { ...fakeRecord({ seq: 5, time: T, from: running('fight'), choice: null }), kind: 'fallback' as const, action: { seq: 9, skill: 'wait' as const } };
    expect(toPanelDecision(r)).toMatchObject({ kind: 'fallback', to: 'wait', switched: true });
  });
});

describe('PanelModel', () => {
  it('starts empty with nothing made up', () => {
    const s = new PanelModel({ model: 'jev-latest', now: () => Date.parse(T) }).snapshot();
    expect(s).toEqual({
      updatedAt: T, model: 'jev-latest', goal: null, skill: null, stateAt: null, world: null, status: null, jev: null,
      latencyMs: null, calls: 0, failedCalls: 0, inputTokens: 0, costUsd: 0, recent: [],
    });
  });

  it('a state fills the skill and the status card', () => {
    const m = new PanelModel();
    m.onState(fakeState(7, { skill: running('loot', 12), zombies: 3, health: 0.5 }));
    const s = m.snapshot();
    expect(s.skill).toEqual({ name: 'loot', status: 'running', elapsedSec: 12 });
    expect(s.status).toEqual({ health: 0.5, hunger: 0.35, thirst: 0.18, zombies: 3, nearest: 3.2 });
  });

  it('a state says when the game last sent one and the in-game hour (night is dark on screen)', () => {
    const m = new PanelModel({ now: () => Date.parse(T) });
    const st = fakeState(7, {});
    st.world = { ...st.world, hour: 0, isNight: true };
    m.onState(st);
    expect(m.snapshot()).toMatchObject({ stateAt: T, world: { hour: 0, isNight: true } });
  });

  it('a decision fills the bars, danger and latency from the latest answer', () => {
    const m = new PanelModel();
    m.onDecision(fakeRecord({ seq: 1, time: T, from: running('fight'), choice: 'flee', probs: [0.72, 0.21, 0.05, 0.02], danger: 0.66, to: 'flee', latencyMs: 203 }));
    const s = m.snapshot();
    expect(s.jev).toMatchObject({ choice: 'flee', danger: 0.66, probabilities: { flee: 0.72, fight: 0.21, loot: 0.05, eat: 0.02, sneak: 0, sleep: 0 } });
    expect(Object.keys(s.jev!.probabilities)).toEqual([...JEV_SKILLS]);
    expect(s.latencyMs).toBe(203);
    // A failed call after it keeps the last answer's bars but shows its own latency.
    m.onDecision(fakeRecord({ seq: 2, time: T, from: running('flee'), choice: null, latencyMs: 2000 }));
    expect(m.snapshot().jev?.choice).toBe('flee');
    expect(m.snapshot().latencyMs).toBe(2000);
  });

  it('keeps the last 10 decisions, newest first', () => {
    const { records } = fakeRun();
    const m = new PanelModel();
    for (const r of records) m.onDecision(r);
    const s = m.snapshot();
    expect(records.length).toBe(12);
    expect(s.recent).toHaveLength(RECENT_DECISIONS);
    expect(s.recent.map((d) => d.seq)).toEqual([111, 110, 109, 108, 107, 106, 105, 104, 103, 102]);
    expect(s.recent.filter((d) => d.switched).map((d) => d.seq)).toEqual([108, 104]);
  });

  it('counts calls (failed ones too) and adds up the cost of the input tokens', () => {
    const m = new PanelModel();
    m.onDecision(fakeRecord({ seq: 1, time: T, from: running('wait'), choice: 'loot', inputTokens: 1_000_000 }));
    m.onDecision(fakeRecord({ seq: 2, time: T, from: running('loot'), choice: null }));
    m.onDecision(fakeRecord({ seq: 3, time: T, from: running('loot'), choice: 'loot', inputTokens: 500_000 }));
    const s = m.snapshot();
    expect(s).toMatchObject({ calls: 3, failedCalls: 1, inputTokens: 1_500_000 });
    expect(s.costUsd).toBeCloseTo(0.063, 10);
  });

  it('a call with no token count costs nothing rather than breaking the sum', () => {
    const m = new PanelModel();
    const r = fakeRecord({ seq: 1, time: T, from: running('wait'), choice: 'loot' });
    r.jev!.inputTokens = null;
    m.onDecision(r);
    expect(m.snapshot()).toMatchObject({ calls: 1, inputTokens: 0, costUsd: 0 });
  });

  it('snapshots are copies', () => {
    const m = new PanelModel();
    m.onDecision(fakeRecord({ seq: 1, time: T, from: running('wait'), choice: 'loot', to: 'loot', reason: 'idle' }));
    const s = m.snapshot();
    s.recent.length = 0;
    expect(m.snapshot().recent).toHaveLength(1);
  });
});

describe('costUsd', () => {
  it('is 0.042 USD per million input tokens', () => {
    expect(USD_PER_MILLION_INPUT_TOKENS).toBe(0.042);
    expect(costUsd(1_000_000)).toBeCloseTo(0.042, 12);
    expect(costUsd(180)).toBeCloseTo(0.00000756, 12);
    expect(costUsd(0)).toBe(0);
  });
});

describe('loadPanelConfig', () => {
  it('is on at 5173 by default', () => {
    expect(loadPanelConfig({})).toEqual({ enabled: true, port: 5173 });
  });
  it('reads PANEL and PANEL_PORT', () => {
    expect(loadPanelConfig({ PANEL: 'off', PANEL_PORT: '6000' })).toEqual({ enabled: false, port: 6000 });
  });
  it('refuses a bad value', () => {
    expect(() => loadPanelConfig({ PANEL: 'maybe' })).toThrow(ConfigError);
    expect(() => loadPanelConfig({ PANEL_PORT: '70000' })).toThrow(ConfigError);
  });
});

describe('Panel server', () => {
  const open: { close(): Promise<void> | void }[] = [];
  afterEach(async () => {
    for (const o of open.splice(0)) await o.close();
  });

  async function started(print: (l: string) => void = () => {}) {
    const panel = new Panel({ port: 0, model: 'jev-latest', print });
    open.push(panel);
    expect(await panel.start()).toBe(true);
    return panel;
  }

  function nextMessage(ws: WebSocket): Promise<PanelMessage> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no message within 2 s')), 2000);
      ws.once('message', (data) => {
        clearTimeout(timer);
        resolve(JSON.parse(String(data)) as PanelMessage);
      });
    });
  }

  it('serves one HTML page with every section and a transparent background', async () => {
    const panel = await started();
    const res = await fetch(`http://${PANEL_HOST}:${panel.port}/`, { signal: AbortSignal.timeout(2000) });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const html = await res.text();
    for (const id of ['skill', 'probs', 'danger', 'status', 'recent', 'stats']) expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/html, body \{ background: transparent/);
    expect(html).not.toMatch(/<script[^>]+src=/); // no framework, no outside scripts
    expect(html).toContain('等遊戲中'); // says it is waiting for the game instead of a blank page
  });

  it('listens on 127.0.0.1 only', async () => {
    const panel = await started();
    expect(panel.url).toBe(`http://localhost:${panel.port}`);
    // Reaching it through another local address fails: it is not bound to every interface.
    const { networkInterfaces } = await import('node:os');
    const other = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal);
    if (other) {
      await expect(fetch(`http://${other.address}:${panel.port}/`, { signal: AbortSignal.timeout(1000) })).rejects.toThrow();
    }
  });

  it('pushes the snapshot on connect and after every state and decision', async () => {
    const panel = await started();
    const ws = new WebSocket(`ws://${PANEL_HOST}:${panel.port}/ws`);
    open.push({ close: () => ws.close() });
    const first = await nextMessage(ws);
    expect(first).toMatchObject({ type: 'snapshot', data: { calls: 0, recent: [] } });

    const afterState = nextMessage(ws);
    panel.onState(fakeState(5, { skill: running('fight', 2) }));
    expect((await afterState).data.skill).toEqual({ name: 'fight', status: 'running', elapsedSec: 2 });

    const afterDecision = nextMessage(ws);
    panel.onDecision(fakeRecord({ seq: 6, time: T, from: running('fight'), choice: 'flee', probs: [0.72, 0.21, 0.05, 0.02], to: 'flee', reason: 'flee' }));
    const d = (await afterDecision).data;
    expect(d).toMatchObject({ calls: 1, jev: { choice: 'flee' }, recent: [{ seq: 6, switched: true }] });

    const json = await (await fetch(`http://${PANEL_HOST}:${panel.port}/snapshot.json`, { signal: AbortSignal.timeout(2000) })).json();
    expect(json).toMatchObject({ calls: 1 });
  });

  it('a taken port is reported once and start() says false, without throwing', async () => {
    const blocker: Server = createServer();
    await new Promise<void>((r) => blocker.listen(0, PANEL_HOST, () => r()));
    open.push({ close: () => new Promise<void>((r) => blocker.close(() => r())) });
    const port = (blocker.address() as { port: number }).port;

    const lines: string[] = [];
    const panel = new Panel({ port, print: (l) => lines.push(l) });
    open.push(panel);
    expect(await panel.start()).toBe(false);
    expect(lines).toEqual([`[panel] stopped: port ${port} is already in use (set PANEL_PORT to another)`]);
    // Still safe to feed after it failed.
    expect(() => panel.onState(fakeState(1))).not.toThrow();
  });

  it('a broken record does not throw out of the panel', async () => {
    const lines: string[] = [];
    const panel = await started((l) => lines.push(l));
    expect(() => panel.onDecision({} as never)).not.toThrow();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[panel\] error, the bridge goes on without it/);
  });
});

describe('Autopilot with a panel', () => {
  let dir: string | null = null;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = null;
  });

  it('hands every record to onRecord, and a throwing onRecord does not stop decisions being written', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'jev-m4-'));
    const logFile = path.join(dir, 'logs', 'decisions.jsonl');
    const answer: JevAnswer = {
      choice: 'loot', confidence: 0.7, probabilities: { flee: 0.1, fight: 0.1, loot: 0.7, eat: 0.1, sneak: 0, sleep: 0 }, danger: 0.1, model: 'jev-test', inputTokens: 100,
    };
    const lines: string[] = [];
    const seen: number[] = [];
    let clock = 1_000_000;
    const ap = new Autopilot({
      client: { ask: async () => answer },
      actionFile: path.join(dir, 'JevPlays', 'action.txt'),
      logFile,
      settings: { ...DEFAULT_SETTINGS, reaskMs: 500 },
      now: () => clock,
      print: (l) => lines.push(l),
      onRecord: (r) => {
        seen.push(r.state.seq);
        throw new Error('panel blew up');
      },
    });
    expect(await ap.onState(fakeState(1))).toBe('first-state');
    clock += 1000;
    expect(await ap.onState(fakeState(2, { skill: running('wait') }))).toBe('asked');
    clock += 3000;
    expect(await ap.onState(fakeState(3, { skill: running('loot') }))).toBe('asked');

    expect(seen).toEqual([2, 3]);
    const logged = (await readFile(logFile, 'utf8')).trim().split('\n').map((l) => JSON.parse(l).state.seq);
    expect(logged).toEqual([2, 3]);
    expect(lines.filter((l) => l.includes('onRecord failed: panel blew up'))).toHaveLength(2);
  });
});
