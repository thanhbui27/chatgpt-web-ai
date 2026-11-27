import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Workspace } from '../../packages/executor/workspace';
import { Executor } from '../../packages/executor/executor';
import { PermissionEngine } from '../../packages/permissions/permission-engine';
import { ChatGPTWebProvider } from '../../packages/providers/chatgpt-web/chatgpt-web-provider';
import { ProviderRouter } from '../../packages/providers/provider';
import { SessionStore } from '../../packages/persistence/session-store';
import { EventBus } from '../../packages/agent-core/event-bus';
import { createSession } from '../../packages/agent-core/session';
import { AgentLoop } from '../../packages/agent-core/agent-loop';
import { checkAbort, errorMessage, RuntimeError, sanitizeValue } from '../../packages/shared/util';
import type { DesktopState, PendingInteraction } from './api';

app.setName('Workbench Agent');
if (process.env.WORKBENCH_DATA_DIR) app.setPath('userData', path.resolve(process.env.WORKBENCH_DATA_DIR));
let window: BrowserWindow;
let loop: AgentLoop | undefined;
let runPromise: Promise<void> | undefined;
let connectController: AbortController | undefined;
let answerPending: ((value: string | boolean) => void) | undefined;
const state: DesktopState = { provider: { state: 'LOGGED_OUT' }, connecting: false, running: false, history: [] };
const bus = new EventBus();
let provider: ChatGPTWebProvider;
let store: SessionStore;
let shutdown = false;
const publish = () => { if (window && !window.isDestroyed()) window.webContents.send('workbench:state', sanitizeValue(state, 8_000_000).value); };
bus.subscribe(event => {
  if (event.type === 'PROVIDER_STATUS') state.provider = event.data as DesktopState['provider'];
  // Core adds this event to the session after this callback; publish at end of current turn.
  queueMicrotask(publish);
});
async function history() { state.history = (await store.list()).map(({ id, userRequest, status, updatedAt }) => ({ id, userRequest, status, updatedAt })); }
function pending(request: Omit<PendingInteraction, 'id'>, signal: AbortSignal): Promise<string | boolean> {
  checkAbort(signal);
  if (state.pending) throw new Error('An interaction is already pending');
  state.pending = { ...request, id: randomUUID() };
  if (state.session) state.session.status = request.kind === 'approval' ? 'waiting_for_approval' : 'waiting_for_user';
  bus.emit(request.kind === 'approval' ? 'APPROVAL_REQUIRED' : 'USER_INPUT_REQUIRED', state.pending);
  return new Promise((resolve, reject) => {
    const cleanup = () => { signal.removeEventListener('abort', abort); state.pending = undefined; answerPending = undefined; if (state.session) state.session.status = 'running'; publish(); };
    const abort = () => { cleanup(); reject(new RuntimeError('CANCELLED', 'Task cancelled')); };
    answerPending = value => { cleanup(); resolve(value); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
function register() {
  const handle = (name: string, fn: (...args: unknown[]) => unknown) => ipcMain.handle(`workbench:${name}`, (event, ...args: unknown[]) => {
    const trustedURL = process.env.WORKBENCH_DEV_URL ?? pathToFileURL(path.join(__dirname, 'renderer/index.html')).href;
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame || !event.senderFrame?.url.startsWith(trustedURL)) throw new Error('Untrusted IPC sender');
    return fn(...args);
  });
  handle('snapshot', () => sanitizeValue(state, 8_000_000).value);
  handle('choose-workspace', async () => {
    if (state.running) throw new Error('Cancel the current task before changing workspace');
    const result = await dialog.showOpenDialog(window, { title: 'Choose a coding workspace', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return;
    state.workspace = (await Workspace.open(result.filePaths[0], [app.getPath('userData')])).root; publish(); return state.workspace;
  });
  handle('connect', () => {
    if (state.running || state.connecting) return;
    state.error = undefined; state.connecting = true; connectController = new AbortController(); publish();
    void provider.connect(connectController.signal).catch(error => { state.error = errorMessage(error); }).finally(() => { state.connecting = false; connectController = undefined; publish(); });
  });
  handle('manual-login', async () => {
    if (state.running || state.connecting) throw new Error('Cancel the active task or connection before opening normal Edge sign-in');
    state.error = undefined;
    await provider.openLoginBrowser(); publish();
  });
  handle('start', async request => {
    const task = z.string().trim().min(1).max(20_000).parse(request);
    if (state.running || state.connecting) throw new Error('A task or connection is already active');
    if (!state.workspace) throw new Error('Select a workspace first');
    state.running = true; state.error = undefined; publish();
    let workspace: Workspace;
    try { workspace = await Workspace.open(state.workspace, [app.getPath('userData')]); }
    catch (error) { state.running = false; publish(); throw error; }
    const session = createSession(workspace.root, task); state.session = session;
    const executor = new Executor(workspace, new PermissionEngine(), {
      event: (type, data) => bus.emit(type, data),
      ask: async (message, signal) => String(await pending({ kind: 'question', message }, signal)),
      approve: async (action, decision, signal) => {
        const granted = await pending({ kind: 'approval', message: decision.explanation, action, decision }, signal) === true;
        bus.emit(granted ? 'APPROVAL_GRANTED' : 'APPROVAL_DENIED', { actionId: action.id }); return granted;
      },
    });
    loop = new AgentLoop(session, new ProviderRouter([provider]).get(session.providerId), executor, bus, store);
    publish();
    runPromise = loop.run().catch(error => { session.status = 'failed'; session.error = errorMessage(error); state.error = `Session error: ${errorMessage(error)}`; }).finally(async () => {
      state.running = false; loop = undefined; state.pending = undefined; await history(); publish();
    });
  });
  handle('cancel', async () => { connectController?.abort(); await loop?.cancel(); });
  handle('answer', (id, value) => {
    if (typeof id !== 'string' || state.pending?.id !== id) throw new Error('This interaction is no longer pending');
    if (state.pending.kind === 'approval' ? typeof value !== 'boolean' : typeof value !== 'string' || value.length > 20_000 || !value.trim()) throw new Error('Invalid answer');
    answerPending?.(value as string | boolean);
  });
  handle('load-session', async id => {
    if (state.running) throw new Error('Cancel the current task before opening history');
    state.session = await store.load(z.string().regex(/^[\w-]{1,100}$/).parse(id)); publish();
  });
  handle('open-conversation', async () => {
    const ref = state.session?.providerConversationRef;
    if (ref && /^https:\/\/chatgpt\.com\/c\/[a-zA-Z0-9-]+$/.test(ref)) await shell.openExternal(ref);
  });
}
app.whenReady().then(async () => {
  store = new SessionStore(path.join(app.getPath('userData'), 'sessions'));
  provider = new ChatGPTWebProvider(path.join(app.getPath('userData'), 'browser-profiles', 'chatgpt'), (type, data) => bus.emit(type, data), 180_000, process.env.WORKBENCH_BROWSER_CHANNEL);
  await history();
  window = new BrowserWindow({ title: 'Workbench Agent', width: 1460, height: 960, minWidth: 1050, minHeight: 720, backgroundColor: '#101213',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => { event.preventDefault(); });
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  register();
  if (process.env.WORKBENCH_DEV_URL) await window.loadURL(process.env.WORKBENCH_DEV_URL);
  else await window.loadFile(path.join(__dirname, 'renderer/index.html'));
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', event => {
  if (shutdown) return;
  event.preventDefault(); shutdown = true;
  void (async () => { connectController?.abort(); await loop?.cancel(); await runPromise; await provider?.dispose(); app.quit(); })();
});
