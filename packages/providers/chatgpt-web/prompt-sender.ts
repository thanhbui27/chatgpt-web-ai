import type { Page } from 'playwright';
import { selectors as s } from './selectors';
import { checkAbort, delay, RuntimeError } from '../../shared/util';

export async function sendPrompt(page: Page, message: string, signal: AbortSignal) {
  checkAbort(signal);
  if (message.length > 100_000) throw new RuntimeError('PAYLOAD_TOO_LARGE', 'Provider message exceeds 100000 characters');
  if (await page.locator(s.stop).filter({ visible: true }).first().isVisible()) throw new RuntimeError('PROVIDER_BUSY', 'ChatGPT is already generating. Stop it in the browser before retrying.');
  const baseline = await page.locator(s.assistant).count();
  const userCount = await page.locator(s.user).count();
  const prompt = page.locator(s.prompt).filter({ visible: true }).first();
  await prompt.fill(message, { timeout: 15_000 });
  checkAbort(signal);
  await page.locator(s.send).filter({ visible: true }).first().click({ timeout: 15_000 });
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    checkAbort(signal);
    if (await page.locator(s.user).count() > userCount) return baseline;
    await delay(250, signal);
  }
  // Never resend automatically after an ambiguous delivery: that could duplicate an action turn.
  throw new RuntimeError('SEND_UNCONFIRMED', 'Message delivery could not be confirmed. Inspect the browser; no automatic resend was attempted.');
}
