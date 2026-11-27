import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentProvider, ProviderInput, ProviderResponse, ProviderSession } from '../packages/providers/provider';
import { parseResponse } from '../packages/protocol/parser';
import { AgentLoop } from '../packages/agent-core/agent-loop';
import { createSession } from '../packages/agent-core/session';
import { EventBus } from '../packages/agent-core/event-bus';
import { LoopGuard, defaultLimits } from '../packages/agent-core/loop-guard';
import { Executor } from '../packages/executor/executor';
import { Workspace } from '../packages/executor/workspace';
import { PermissionEngine } from '../packages/permissions/permission-engine';
import { SessionStore } from '../packages/persistence/session-store';
import { delay } from '../packages/shared/util';

const wrap = (value: unknown) => `<agent_action>${JSON.stringify(value)}</agent_action>`;
class ScriptedProvider implements AgentProvider {
  readonly id = 'test-only';
  inputs: { session: ProviderSession; message: string }[] = [];
  constructor(private replies: string[]) {}
  async connect() {}
  async createSession(id: string) { return { id, conversationRef: 'https://chatgpt.com/c/test' }; }
  async send(session: ProviderSession, input: ProviderInput): Promise<ProviderResponse> {
    this.inputs.push({ session, message: input.message });
    const raw = this.replies.shift(); if (!raw) throw new Error('No scripted reply');
    return { raw, conversationRef: session.conversationRef };
  }
  normalize(response: ProviderResponse) { return parseResponse(response.raw); }
  async cancel() {} async dispose() {}
}
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-loop-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
async function setup(replies: string[]) {
  const workspace = await Workspace.open(root); const provider = new ScriptedProvider(replies);
  const session = createSession(root, 'Create a file and inspect it', provider.id); const events = new EventBus();
  const store = new SessionStore(path.join(root, '.sessions'));
  const executor = new Executor(workspace, new PermissionEngine(), { approve: async () => true, ask: async () => 'yes', event: (t, d) => events.emit(t, d) });
  const loop = new AgentLoop(session, provider, executor, events, store);
  return { loop, session, provider, store, executor };
}
describe('agent loop and persistence', () => {
  it('rejects prose, repairs protocol, executes real files and feeds results to the same conversation', async () => {
    const { loop, session, provider, store } = await setup([
      'You should write unwanted.txt with a shell command.',
      wrap({ id: 'create', type: 'CREATE_FILE', args: { path: 'hello.txt', content: 'hello' } }),
      wrap({ actions: [{ id: 'read', type: 'READ_FILE', args: { path: 'hello.txt' } }, { id: 'plan', type: 'UPDATE_PLAN', args: { steps: [{ id: '1', title: 'Write file', status: 'completed' }] } }] }),
      wrap({ id: 'done', type: 'DONE', args: { summary: 'Created and read hello.txt' } }),
    ]);
    await loop.run();
    expect(session.status).toBe('completed'); expect(session.actions).toHaveLength(4);
    expect(await fs.readFile(path.join(root, 'hello.txt'), 'utf8')).toBe('hello');
    expect(provider.inputs[1].message).toContain('No action');
    expect(provider.inputs[2].message).toContain('"actionId":"create"');
    expect(new Set(provider.inputs.map(i => i.session)).size).toBe(1);
    expect(session.events.some(e => e.type === 'PROTOCOL_REPAIR')).toBe(true);
    expect(session.changedFiles).toEqual(['hello.txt']);
    const loaded = await store.load(session.id); expect(loaded.status).toBe('completed'); expect(loaded.plan).toHaveLength(1);
    expect((await store.list())[0].providerConversationRef).toBe('https://chatgpt.com/c/test');
  });
  it('stops at the protocol repair limit with zero actions executed', async () => {
    const { loop, session } = await setup(Array(8).fill('run a command'));
    await loop.run(); expect(session.status).toBe('failed'); expect(session.actions).toHaveLength(0); expect(session.error).toContain('invalid protocol');
  });
  it('returns patch conflicts to the provider and lets it repair', async () => {
    await fs.writeFile(path.join(root, 'a.txt'), 'before');
    const { loop, session, provider } = await setup([
      wrap({ id: 'bad', type: 'APPLY_PATCH', args: { path: 'a.txt', edits: [{ search: 'absent', replace: 'after' }] } }),
      wrap({ id: 'good', type: 'APPLY_PATCH', args: { path: 'a.txt', edits: [{ search: 'before', replace: 'after' }] } }),
      wrap({ id: 'done', type: 'DONE', args: { summary: 'Fixed conflict' } }),
    ]);
    await loop.run(); expect(session.status).toBe('completed'); expect(provider.inputs[1].message).toContain('PATCH_CONFLICT');
    expect(await fs.readFile(path.join(root, 'a.txt'), 'utf8')).toBe('after');
  });
  it('rejects duplicate IDs without replaying a file write', async () => {
    const duplicate = wrap({ id: 'same', type: 'CREATE_FILE', args: { path: 'x.txt', content: 'once' } });
    const { loop, session } = await setup([duplicate, duplicate, wrap({ id: 'done', type: 'DONE', args: { summary: 'ok' } })]);
    await loop.run(); expect(session.actions.filter(a => a.id === 'same')).toHaveLength(1); expect(session.events.some(e => e.type === 'PROTOCOL_REPAIR')).toBe(true);
  });
  it('cancels a provider wait, preserves completed history, and stops task processes', async () => {
    const { loop, provider, session } = await setup([wrap({ id: 'file', type: 'CREATE_FILE', args: { path: 'kept.txt', content: 'keep' } })]);
    const original = provider.send.bind(provider); let count = 0;
    provider.send = async (s, input, signal?: AbortSignal) => { if (count++ === 0) return original(s, input); await delay(30_000, signal); return { raw: '' }; };
    // Bind through the interface because the test provider deliberately adds signal support here.
    const running = loop.run();
    while (count < 2) await delay(10);
    await loop.cancel(); await running;
    expect(session.status).toBe('cancelled'); expect(session.results).toHaveLength(1);
    expect(await fs.readFile(path.join(root, 'kept.txt'), 'utf8')).toBe('keep');
  });
  it('marks interrupted persisted sessions failed rather than automatically replaying actions', async () => {
    const { session, store } = await setup([]); session.status = 'running';
    await store.save(session); expect((await store.load(session.id)).status).toBe('failed');
    await expect(store.load('../escape')).rejects.toThrow();
  });
  it('detects repeated reads and action/turn limits', () => {
    const guard = new LoopGuard({ ...defaultLimits, maxRepeatedActions: 2 });
    guard.action({ id: 'a', type: 'READ_FILE', args: { path: 'a' } }); guard.action({ id: 'b', type: 'READ_FILE', args: { path: 'a' } });
    expect(() => guard.action({ id: 'c', type: 'READ_FILE', args: { path: 'a' } })).toThrow('Identical actions');
    const turns = new LoopGuard({ ...defaultLimits, maxProviderTurns: 1 }); turns.turn(); expect(() => turns.turn()).toThrow();
  });
});
