import type { Page } from 'playwright';
import type { LoginState } from '../provider';
import { selectors as s } from './selectors';
import { delay, RuntimeError } from '../../shared/util';

export async function detectLogin(page: Page, previouslyLoggedIn = false): Promise<LoginState> {
  if (page.isClosed()) return 'LOGGED_OUT';
  if (!page.url().startsWith('https://chatgpt.com/')) return previouslyLoggedIn ? 'SESSION_EXPIRED' : 'LOGIN_REQUIRED';
  if (await page.locator(s.login).filter({ visible: true }).first().isVisible()) return previouslyLoggedIn ? 'SESSION_EXPIRED' : 'LOGGED_OUT';
  if (await page.locator(s.account).filter({ visible: true }).first().isVisible() && await page.locator(s.prompt).filter({ visible: true }).first().isVisible()) return 'LOGGED_IN';
  return 'UNKNOWN';
}
export async function waitForLogin(page: Page, signal: AbortSignal, onState: (state: LoginState) => void, timeoutMs = 300_000) {
  const end = Date.now() + timeoutMs;
  let last: LoginState | undefined;
  while (Date.now() < end) {
    if (page.isClosed()) throw new RuntimeError('BROWSER_CLOSED', 'The ChatGPT browser was closed');
    const state = await detectLogin(page);
    if (state !== last) { onState(state === 'LOGGED_OUT' ? 'LOGIN_REQUIRED' : state); last = state; }
    if (state === 'LOGGED_IN') return;
    await delay(800, signal);
  }
  throw new RuntimeError('LOGIN_TIMEOUT', 'Login was not detected. Complete normal login in the browser, then click Connect again.');
}
