import type { Page } from 'playwright';
import type { AgentProvider, ProviderSession, ProviderInput, ProviderResponse, ProviderState } from '../provider';
import { BrowserSession } from './browser-session';
import { detectLogin, waitForLogin } from './login-detector';
import { conversationReference, openConversation } from './conversation-manager';
import { sendPrompt } from './prompt-sender';
import { readResponse } from './response-reader';
import { selectors } from './selectors';
import { parseResponse } from '../../protocol/parser';
import { checkAbort, RuntimeError } from '../../shared/util';
import { openManualLogin } from './manual-login';
import type { ChildProcess } from 'node:child_process';

export class ChatGPTWebProvider implements AgentProvider {
  readonly id = 'chatgpt-web';
  private browser: BrowserSession;
  private pages = new Map<string, Page>();
  private busy = false;
  private manualBrowser?: ChildProcess;
  constructor(private profileDirectory: string, private onEvent: (type: string, data: unknown) => void = () => {}, private responseTimeoutMs = 180_000, channel?: string) {
    this.browser = new BrowserSession(profileDirectory, channel);
  }
  private status(state: ProviderState, message?: string) { this.onEvent('PROVIDER_STATUS', { state, message }); }
  async openLoginBrowser() {
    if (this.busy) throw new RuntimeError('PROVIDER_BUSY', 'Cancel the active task before opening manual sign-in');
    if (this.manualBrowser && this.manualBrowser.exitCode === null && this.manualBrowser.signalCode === null) throw new RuntimeError('LOGIN_BROWSER_OPEN', 'The normal Edge sign-in window is already open.');
    await this.browser.close(); this.pages.clear();
    this.manualBrowser = await openManualLogin(this.profileDirectory);
    this.status('LOGIN_REQUIRED', 'Sign in in the normal Edge window, close that window, then click Connect ChatGPT.');
  }
  async connect(signal: AbortSignal) {
    if (this.manualBrowser && this.manualBrowser.exitCode === null && this.manualBrowser.signalCode === null) throw new RuntimeError('LOGIN_BROWSER_OPEN', 'Finish signing in and close the dedicated Edge sign-in window before connecting.');
    this.status('CONNECTING'); this.onEvent('PROVIDER_CONNECTING', {});
    try {
      const page = await this.browser.page(signal);
      await page.bringToFront();
      if (!page.url().startsWith('https://chatgpt.com/')) await openConversation(page);
      await waitForLogin(page, signal, state => { this.status(state); if (state === 'LOGIN_REQUIRED') this.onEvent('PROVIDER_LOGIN_REQUIRED', {}); });
      this.status('LOGGED_IN'); this.onEvent('PROVIDER_CONNECTED', {});
    } catch (error) {
      const safe = error instanceof RuntimeError ? error : new RuntimeError('CONNECTION_FAILED', 'Browser navigation failed. Check your network and retry.');
      this.status(signal.aborted ? 'UNKNOWN' : 'ERROR', safe.message); throw safe;
    }
  }
  async createSession(id: string, signal: AbortSignal, conversationRef?: string): Promise<ProviderSession> {
    checkAbort(signal);
    if (this.pages.has(id)) return { id, conversationRef: conversationReference(this.pages.get(id)!) };
    const context = await this.browser.open(signal);
    const page = await context.newPage();
    try {
      await openConversation(page, conversationRef);
      await waitForLogin(page, signal, state => this.status(state));
      this.pages.set(id, page);
      return { id, conversationRef };
    } catch (error) { await page.close(); throw error; }
  }
  async send(session: ProviderSession, input: ProviderInput, signal: AbortSignal): Promise<ProviderResponse> {
    const page = this.pages.get(session.id);
    if (!page || page.isClosed()) throw new RuntimeError('CONVERSATION_LOST', 'Task conversation is no longer open');
    if (this.busy) throw new RuntimeError('PROVIDER_BUSY', 'A provider request is already active');
    this.busy = true;
    try {
      checkAbort(signal);
      const state = await detectLogin(page, true);
      if (state !== 'LOGGED_IN') { this.status(state); await waitForLogin(page, signal, next => this.status(next)); }
      if (session.conversationRef && conversationReference(page) !== session.conversationRef) throw new RuntimeError('CONVERSATION_CHANGED', 'The task tab navigated to another conversation. Start a new task to avoid mixing results.');
      this.status('WAITING'); this.onEvent('PROVIDER_REQUEST_STARTED', { sessionId: session.id });
      const baseline = await sendPrompt(page, input.message, signal);
      const raw = await readResponse(page, baseline, signal, this.responseTimeoutMs, () => this.onEvent('PROVIDER_RESPONSE_STARTED', {}));
      session.conversationRef = conversationReference(page);
      this.status('LOGGED_IN'); this.onEvent('PROVIDER_RESPONSE_COMPLETED', { conversationRef: session.conversationRef });
      return { raw, conversationRef: session.conversationRef };
    } catch (error) {
      await this.cancel(session);
      this.status(signal.aborted ? 'LOGGED_IN' : error instanceof RuntimeError && error.code === 'SESSION_EXPIRED' ? 'SESSION_EXPIRED' : 'ERROR');
      this.onEvent('PROVIDER_ERROR', { code: error instanceof RuntimeError ? error.code : 'BROWSER_ERROR', message: error instanceof RuntimeError ? error.message : 'Browser operation failed. Check the provider tab and connection.' });
      throw error instanceof RuntimeError ? error : new RuntimeError('BROWSER_ERROR', 'Browser operation failed. Check the provider tab and connection.');
    } finally { this.busy = false; }
  }
  normalize(response: ProviderResponse) { return parseResponse(response.raw); }
  async cancel(session?: ProviderSession) {
    const pages = session ? [this.pages.get(session.id)] : [...this.pages.values()];
    await Promise.all(pages.map(async page => { if (page && !page.isClosed()) { const stop = page.locator(selectors.stop).filter({ visible: true }).first(); if (await stop.isVisible().catch(() => false)) await stop.click({ timeout: 1500 }).catch(() => {}); } }));
  }
  async dispose() { await this.browser.close(); this.pages.clear(); }
}
