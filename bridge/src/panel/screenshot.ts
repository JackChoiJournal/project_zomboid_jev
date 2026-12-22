// npm run panel:shot [out.png]
// Starts the panel on a free port with FAKE decisions (no Jev, no game), opens it in headless
// Chromium (Playwright), checks the page background is transparent and every section is there,
// and saves a screenshot with the transparency kept (docs/m4-panel.png by default). The browser
// and the server are closed whatever happens. Exits 1 when a check fails.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser } from 'playwright';
import { fakeRun } from './fake.js';
import { Panel } from './server.js';

export const SECTIONS = ['#skill', '#probs', '#danger', '#status', '#recent', '#stats'] as const;

export interface ShotResult {
  file: string;
  background: string;
  sections: Record<string, boolean>;
  recentRows: number;
  switchRows: number;
}

export async function takePanelScreenshot(file: string): Promise<ShotResult> {
  const panel = new Panel({ port: 0, model: 'jev-latest', print: () => {} });
  let browser: Browser | null = null;
  try {
    if (!(await panel.start())) throw new Error('panel did not start');
    const { states, records } = fakeRun();
    for (const r of records) panel.onDecision(r);
    for (const s of states) panel.onState(s);

    browser = await chromium.launch({ timeout: 30_000 });
    const page = await browser.newPage({ viewport: { width: 480, height: 1000 }, deviceScaleFactor: 1 });
    // Look like OBS's browser source: the page keeps its transparent background only there.
    await page.addInitScript(() => { (window as unknown as { obsstudio: object }).obsstudio = {}; });
    await page.goto(panel.url!, { timeout: 10_000 });
    await page.waitForFunction(() => document.querySelectorAll('#recent-list li').length === 10, null, { timeout: 10_000 });
    // Let the bar transitions (.25 s) finish before the picture.
    await page.waitForTimeout(400);

    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const sections: Record<string, boolean> = {};
    for (const sel of SECTIONS) sections[sel] = await page.locator(sel).isVisible();
    const recentRows = await page.locator('#recent-list li').count();
    const switchRows = await page.locator('#recent-list li.switch').count();

    mkdirSync(path.dirname(file), { recursive: true });
    const height = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
    await page.screenshot({ path: file, omitBackground: true, clip: { x: 0, y: 0, width: 480, height } });
    return { file, background, sections, recentRows, switchRows };
  } finally {
    await browser?.close();
    await panel.close();
  }
}

async function main() {
  const repo = fileURLToPath(new URL('../../../', import.meta.url));
  const file = path.resolve(process.argv[2] ?? path.join(repo, 'docs', 'm4-panel.png'));
  const r = await takePanelScreenshot(file);
  const transparent = r.background === 'rgba(0, 0, 0, 0)' || r.background === 'transparent';
  const missing = Object.entries(r.sections).filter(([, ok]) => !ok).map(([s]) => s);
  console.log(`[panel:shot] background ${r.background}${transparent ? ' (transparent)' : ' NOT TRANSPARENT'}`);
  console.log(`[panel:shot] sections ${missing.length ? `missing ${missing.join(' ')}` : 'all there'}: ${Object.keys(r.sections).join(' ')}`);
  console.log(`[panel:shot] recent decisions ${r.recentRows}, marked as switches ${r.switchRows}`);
  console.log(`[panel:shot] saved ${r.file}`);
  if (!transparent || missing.length || r.recentRows !== 10) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[panel:shot]', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
