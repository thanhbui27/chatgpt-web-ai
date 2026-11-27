import { chromium, type BrowserContext, type Page } from 'playwright';
import fs from 'node:fs/promises';
import { checkAbort, RuntimeError } from '../../shared/util';

export class BrowserSession {
  context?: BrowserContext;
  private launching?: Promise<BrowserContext>;
  constructor(private profileDirectory: string, private channel?: string) {}
  async open(signal: AbortSignal): Promise<BrowserContext> {
    checkAbort(signal);
    if (this.context) return this.context;
    if (!this.launching) this.launching = this.launch(signal).finally(() => { this.launching = undefined; });
    return this.launching;
  }
  private async launch(signal: AbortSignal) {
    await fs.mkdir(this.profileDirectory, { recursive: true });
    const channels = this.channel ? [this.channel] : process.platform === 'win32' ? ['msedge', 'chrome', 'chromium'] : ['chrome', 'chromium'];
    for (const channel of channels) {
      checkAbort(signal);
      try {
        const context = await chromium.launchPersistentContext(this.profileDirectory, {
          channel, headless: false, viewport: null, acceptDownloads: false,
          chromiumSandbox: true, timeout: 30_000,
        });
        if (signal.aborted) { await context.close(); checkAbort(signal); }
        this.context = context;
        context.on('close', () => { if (this.context === context) this.context = undefined; });
        return context;
      } catch (error) {
        checkAbort(signal);
        // Only a missing executable permits fallback. Profile locks/policy failures should be surfaced.
        if (!/executable.*(?:exist|found)|distribution.*not found/i.test(String(error)))
          throw new RuntimeError('BROWSER_LAUNCH_FAILED', 'Browser could not open. Close another Workbench using this profile, or check installed browser policy.');
      }
    }
    throw new RuntimeError('BROWSER_NOT_INSTALLED', 'Install Edge/Chrome, or run npm run browser:install.');
  }
  async page(signal: AbortSignal): Promise<Page> {
    const context = await this.open(signal);
    return context.pages().find(p => !p.isClosed() && (p.url() === 'about:blank' || p.url().startsWith('https://chatgpt.com/'))) ?? await context.newPage();
  }
  async close() { await this.context?.close(); this.context = undefined; }
}
