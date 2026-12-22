// M4: the spectator panel. A local web page (http://127.0.0.1:5173) that shows what Jev is
// thinking, pushed over a WebSocket; it can be added to OBS as a browser source over the game.
//
// The panel must never stop the main loop: every call into it from the bridge is wrapped, a port
// that is taken or a server that fails is reported once and the bridge goes on without it. It
// listens on 127.0.0.1 only, so nothing outside this machine can open it.
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { serve, upgradeWebSocket, type ServerType } from '@hono/node-server';
import { Hono } from 'hono';
import type { WSContext } from 'hono/ws';
import { WebSocketServer } from 'ws';
import type { DecisionRecord } from '../autopilot.js';
import type { GameState } from '../state.js';
import { PanelModel, type PanelSnapshot } from './model.js';

export const PANEL_HOST = '127.0.0.1';
export const DEFAULT_PANEL_PORT = 5173;

const PAGE_FILE = new URL('./panel.html', import.meta.url);

export interface PanelMessage {
  type: 'snapshot';
  data: PanelSnapshot;
}

export interface PanelOptions {
  port: number;
  model?: string | null;
  print?: (line: string) => void;
  now?: () => number;
}

export class Panel {
  readonly model: PanelModel;
  private readonly opts: PanelOptions;
  private readonly print: (line: string) => void;
  private readonly clients = new Set<WSContext>();
  private server: ServerType | null = null;
  private wss: WebSocketServer | null = null;
  private failed = false;
  /** The port it listens on once started (the real one when port 0 was asked for). */
  port: number | null = null;

  constructor(opts: PanelOptions) {
    this.opts = opts;
    this.print = opts.print ?? ((line) => console.log(line));
    this.model = new PanelModel({ model: opts.model ?? null, now: opts.now });
  }

  get url(): string | null {
    return this.port === null ? null : `http://localhost:${this.port}`;
  }

  /** Start listening. Resolves true when it listens, false when it could not (already reported). */
  start(): Promise<boolean> {
    let page: string;
    try {
      page = readFileSync(PAGE_FILE, 'utf8');
    } catch (err) {
      this.fail(`could not read ${PAGE_FILE.pathname}: ${(err as Error).message}`);
      return Promise.resolve(false);
    }

    const app = new Hono();
    app.get('/', (c) => c.html(page));
    app.get('/snapshot.json', (c) => c.json(this.model.snapshot()));
    app.get(
      '/ws',
      upgradeWebSocket(() => ({
        onOpen: (_evt, ws) => {
          this.clients.add(ws);
          this.sendTo(ws, this.message());
        },
        onClose: (_evt, ws) => {
          this.clients.delete(ws);
        },
        onError: (_evt, ws) => {
          this.clients.delete(ws);
        },
      })),
    );

    return new Promise((resolve) => {
      try {
        this.wss = new WebSocketServer({ noServer: true });
        this.server = serve(
          { fetch: app.fetch, port: this.opts.port, hostname: PANEL_HOST, websocket: { server: this.wss } },
          (info: AddressInfo) => {
            this.port = info.port;
            resolve(true);
          },
        );
        this.server.on('error', (err: NodeJS.ErrnoException) => {
          const why =
            err.code === 'EADDRINUSE' ? `port ${this.opts.port} is already in use (set PANEL_PORT to another)` : err.message;
          this.fail(`stopped: ${why}`);
          void this.close();
          resolve(false);
        });
      } catch (err) {
        this.fail(`could not start: ${(err as Error).message}`);
        resolve(false);
      }
    });
  }

  /** A new state from the watcher. Never throws. */
  onState(state: GameState): void {
    this.guard(() => {
      this.model.onState(state);
      this.broadcast();
    });
  }

  /** A decision the autopilot recorded. Never throws. */
  onDecision(record: DecisionRecord): void {
    this.guard(() => {
      this.model.onDecision(record);
      this.broadcast();
    });
  }

  async close(): Promise<void> {
    for (const ws of this.clients) {
      try {
        ws.close();
      } catch {
        // already gone
      }
    }
    this.clients.clear();
    const server = this.server;
    const wss = this.wss;
    this.server = null;
    this.wss = null;
    if (wss) {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => wss.close(() => r()));
    }
    if (server) {
      (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  private message(): string {
    const msg: PanelMessage = { type: 'snapshot', data: this.model.snapshot() };
    return JSON.stringify(msg);
  }

  private broadcast(): void {
    if (this.clients.size === 0) return;
    const text = this.message();
    for (const ws of this.clients) this.sendTo(ws, text);
  }

  private sendTo(ws: WSContext, text: string): void {
    try {
      ws.send(text);
    } catch {
      this.clients.delete(ws);
    }
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      this.fail(`error, the bridge goes on without it: ${(err as Error).message}`);
    }
  }

  /** Report a problem once; later ones are dropped so a broken panel cannot flood the terminal. */
  private fail(why: string): void {
    if (this.failed) return;
    this.failed = true;
    this.print(`[panel] ${why}`);
  }
}
