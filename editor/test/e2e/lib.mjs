// e2e 用の補助。gh のトークンはこのプロセスのメモリ上のセッションクッキーにだけ入れ、ファイルには書かない
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { seal, SESSION_COOKIE } from '../../netlify/lib/session.mjs';

export const EDITOR = fileURLToPath(new URL('../..', import.meta.url));
export const ORIGIN = 'http://localhost:8888';
export const OUT = `${EDITOR}test-results/e2e`;
process.loadEnvFile(new URL('../../../.env', import.meta.url));

export const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' }).trim();

export function mintSession() {
  const token = gh('auth', 'token');
  const user = JSON.parse(gh('api', 'user'));
  return seal({ kind: 'app', uid: user.id, login: user.login, token, exp: Date.now() + 8 * 3600e3, refresh: null, refreshExp: Date.now() + 86400e3 });
}

export async function startDev() {
  const child = spawn('node', ['scripts/dev.mjs'], { cwd: EDITOR, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const stop = () => { try { process.kill(-child.pid); } catch {} };
  process.on('exit', stop);
  for (let i = 0; i < 120; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    if (log.includes('Local dev server ready')) return { stop, log: () => log };
  }
  stop();
  throw new Error(`netlify dev が起動しません\n${log.slice(-2000)}`);
}

export async function openBrowser({ width = 1440, height = 900 } = {}) {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', locale: 'ja-JP' });
  await context.addCookies([{ name: SESSION_COOKIE, value: mintSession(), url: ORIGIN, httpOnly: true, sameSite: 'Lax' }]);
  return { browser, context };
}
