import type { Page } from 'playwright';
import { RuntimeError } from '../../shared/util';
export function conversationReference(page: Page): string | undefined {
  const url = page.url();
  return /^https:\/\/chatgpt\.com\/c\/[a-zA-Z0-9-]+$/.test(url) ? url : undefined;
}
export async function openConversation(page: Page, reference?: string) {
  if (reference && !/^https:\/\/chatgpt\.com\/c\/[a-zA-Z0-9-]+$/.test(reference)) throw new RuntimeError('INVALID_CONVERSATION', 'Invalid conversation reference');
  // Authentication/challenge resources can hold DOMContentLoaded indefinitely. Login detection
  // polls actual visible controls after navigation commits, so resource completion is unnecessary.
  try { await page.goto(reference ?? 'https://chatgpt.com/', { waitUntil: 'commit', timeout: 45_000 }); }
  catch (error) {
    if (!page.isClosed() && page.url().startsWith('https://chatgpt.com/') && error instanceof Error && error.name === 'TimeoutError') return;
    throw new RuntimeError('NAVIGATION_FAILED', 'Could not open ChatGPT. Check the browser and network connection, then reconnect.');
  }
}
