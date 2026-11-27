import path from 'node:path';
import fs from 'node:fs/promises';
import { BrowserSession } from '../packages/providers/chatgpt-web/browser-session';
import { selectors } from '../packages/providers/chatgpt-web/selectors';
import { detectLogin } from '../packages/providers/chatgpt-web/login-detector';
import { delay } from '../packages/shared/util';

// Development-only browser diagnostics: visible state/counts only; no cookies, storage, or raw page content.
const browser = new BrowserSession(path.resolve('.local/app-data/browser-profiles/chatgpt'), process.env.WORKBENCH_BROWSER_CHANNEL ?? 'msedge');
const controller = new AbortController();
process.on('SIGINT', () => controller.abort());
try {
  const page = await browser.page(controller.signal);
  try { await page.goto('https://chatgpt.com/', { waitUntil: 'commit', timeout: 30_000 }); }
  catch (error) { console.log('Navigation:', error instanceof Error ? error.message.split('\n')[0] : 'failed'); }
  console.log('Browser stays open for manual login/navigation for up to 5 minutes.');
  await fs.mkdir('.local', { recursive: true });
  let last = '';
  inspect: for (let i = 0; i < 60; i++) {
    const pages = browser.context?.pages() ?? [];
    for (const p of pages) {
      if (p.isClosed()) continue;
      const url = new URL(p.url());
      const counts: Record<string, number> = {};
      for (const [name, selector] of Object.entries(selectors)) counts[name] = await p.locator(selector).count();
      const status = JSON.stringify({ location: url.origin + url.pathname, title: await p.title(), login: await detectLogin(p), counts });
      if (status === last) continue;
      last = status; console.log(status);
      if (url.hostname === 'chatgpt.com') {
        await p.screenshot({ path: '.local/provider-state.png' });
        console.log('Visible input metadata:', await p.locator('textarea, [contenteditable="true"]').filter({ visible: true }).evaluateAll(elements => elements.map(el => ({ tag: el.tagName, id: el.id, role: el.getAttribute('role'), label: el.getAttribute('aria-label'), placeholder: el.getAttribute('placeholder'), testid: el.getAttribute('data-testid') }))));
        console.log('Test ID names:', await p.locator('[data-testid]').evaluateAll(elements => [...new Set(elements.map(el => el.getAttribute('data-testid')))].filter(id => id && /profile|account|prompt|login|send|composer/i.test(id))));
      }
      if (await detectLogin(p) === 'LOGGED_IN') break inspect;
    }
    await delay(5000, controller.signal);
  }
} finally { await browser.close(); }
