import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from 'playwright';
import { detectLogin } from '../packages/providers/chatgpt-web/login-detector';
import { sendPrompt } from '../packages/providers/chatgpt-web/prompt-sender';
import { readResponse } from '../packages/providers/chatgpt-web/response-reader';
import { conversationReference } from '../packages/providers/chatgpt-web/conversation-manager';
import { parseResponse } from '../packages/protocol/parser';
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ channel: process.env.WORKBENCH_BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chromium'), headless: true }); });
afterAll(async () => { await browser?.close(); });
const response = '<agent_action>{"id":"a","type":"READ_FILE","args":{"path":"a.txt"}}</agent_action>';
async function fixture() {
  const page = await browser.newPage();
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<html><body><button data-testid="accounts-profile-button">Profile</button><textarea id="prompt-textarea"></textarea><button data-testid="send-button">Send</button><main></main></body></html>' }));
  await page.goto('https://chatgpt.com/c/fixture');
  return page;
}
async function appendAssistant(page: Page, text: string, finished: boolean) {
  await page.evaluate(({ text, finished }) => {
    const article = document.createElement('article');
    article.innerHTML = '<div data-message-author-role="assistant"><pre class="markdown"></pre></div>';
    article.querySelector('pre')!.textContent = text;
    if (finished) article.insertAdjacentHTML('beforeend', '<button data-testid="copy-turn-action-button">Copy</button>');
    else document.body.insertAdjacentHTML('beforeend', '<button data-testid="stop-button">Stop</button>');
    document.querySelector('main')!.append(article);
  }, { text, finished });
}
describe('ChatGPT DOM transport fixtures (not a live-provider acceptance test)', () => {
  it('does not mistake guest composer for authenticated login', async () => {
    const page = await fixture();
    try {
      expect(await detectLogin(page)).toBe('LOGGED_IN');
      await page.locator('[data-testid="accounts-profile-button"]').evaluate(el => el.remove());
      expect(await detectLogin(page)).toBe('UNKNOWN');
      await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<button data-testid="login-button">Log in</button>'));
      await page.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<button data-testid="login-button" style="display:none">Hidden mobile login</button>'));
      expect(await detectLogin(page)).toBe('LOGGED_OUT'); expect(await detectLogin(page, true)).toBe('SESSION_EXPIRED');
    } finally { await page.close(); }
  });
  it('sends through the composer, waits for final response controls, and reads only the new turn', async () => {
    const page = await fixture();
    try {
      await appendAssistant(page, 'old response', true);
      await page.evaluate(() => document.querySelector('[data-testid="send-button"]')!.addEventListener('click', () => {
        const user = document.createElement('div'); user.dataset.messageAuthorRole = 'user'; user.textContent = (document.querySelector('textarea') as HTMLTextAreaElement).value; document.querySelector('main')!.append(user);
      }));
      const baseline = await sendPrompt(page, 'test task', new AbortController().signal);
      expect(baseline).toBe(1);
      await appendAssistant(page, response.slice(0, -15), false);
      const reading = readResponse(page, baseline, new AbortController().signal, 8000, () => {});
      await page.evaluate(full => setTimeout(() => {
        document.querySelector('article:last-child pre')!.textContent = full;
        document.querySelector('[data-testid="stop-button"]')!.remove();
        document.querySelector('article:last-child')!.insertAdjacentHTML('beforeend', '<button data-testid="copy-turn-action-button">Copy</button>');
      }, 400), response);
      expect(parseResponse(await reading)[0].type).toBe('READ_FILE');
      expect(conversationReference(page)).toBe('https://chatgpt.com/c/fixture');
    } finally { await page.close(); }
  });
  it('never returns a partial response on timeout and supports cancellation', async () => {
    const page = await fixture();
    try {
      await appendAssistant(page, response, false);
      await expect(readResponse(page, 0, new AbortController().signal, 700, () => {})).rejects.toThrow('No partial');
      const abort = new AbortController(); const result = readResponse(page, 0, abort.signal, 5000, () => {}); abort.abort();
      await expect(result).rejects.toThrow('cancelled');
    } finally { await page.close(); }
  });
});
