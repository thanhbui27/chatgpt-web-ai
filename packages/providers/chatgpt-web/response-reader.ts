import type { Page } from 'playwright';
import { selectors as s } from './selectors';
import { checkAbort, delay, RuntimeError } from '../../shared/util';

export async function readResponse(page: Page, baseline: number, signal: AbortSignal, timeoutMs: number, onStarted: () => void) {
  const deadline = Date.now() + timeoutMs;
  let last = '', stableSince = Date.now(), started = false;
  while (Date.now() < deadline) {
    checkAbort(signal);
    if (page.isClosed()) throw new RuntimeError('BROWSER_CLOSED', 'ChatGPT browser closed during response');
    if (!page.url().startsWith('https://chatgpt.com/')) throw new RuntimeError('SESSION_EXPIRED', 'ChatGPT navigated away. Log in and reconnect.');
    if (await page.locator(s.login).filter({ visible: true }).first().isVisible()) throw new RuntimeError('SESSION_EXPIRED', 'ChatGPT login expired.');
    const alert = page.locator(s.errors).filter({ hasText: /something went wrong|network error|unable to|limit|try again/i }).first();
    if (await alert.isVisible()) throw new RuntimeError('CHATGPT_PAGE_ERROR', 'ChatGPT displayed an error or usage limit. Inspect the browser.');
    const messages = page.locator(s.assistant);
    if (await messages.count() > baseline) {
      if (!started) { started = true; onStarted(); }
      const lastMessage = messages.last();
      const content = lastMessage.locator(s.content).first();
      const text = await content.count() ? await content.innerText({ timeout: 3000 }) : await lastMessage.innerText({ timeout: 3000 });
      if (text !== last) { stableSince = Date.now(); last = text; }
      const turn = lastMessage.locator('xpath=ancestor::*[@data-testid and starts-with(@data-testid,"conversation-turn-") or self::article][1]');
      const finishedControls = await turn.locator(s.completed).filter({ visible: true }).first().isVisible().catch(() => false);
      const streaming = await page.locator(s.stop).filter({ visible: true }).first().isVisible();
      // Require final-turn controls, no streaming control, AND stable content. Never execute partial JSON.
      if (last.trim() && finishedControls && !streaming && Date.now() - stableSince >= 1800) return last;
    }
    await delay(400, signal);
  }
  throw new RuntimeError('PROVIDER_TIMEOUT', 'ChatGPT did not finish a response before the timeout. No partial response was executed.');
}
