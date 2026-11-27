import path from 'node:path';
import fs from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { ChatGPTWebProvider } from '../packages/providers/chatgpt-web/chatgpt-web-provider';
import { EventBus } from '../packages/agent-core/event-bus';
import { AgentLoop } from '../packages/agent-core/agent-loop';
import { createSession } from '../packages/agent-core/session';
import { Workspace } from '../packages/executor/workspace';
import { Executor } from '../packages/executor/executor';
import { PermissionEngine } from '../packages/permissions/permission-engine';
import { SessionStore } from '../packages/persistence/session-store';
import { setupFixture } from './setup-fixture';

const workspaceRoot = process.argv[2] ? path.resolve(process.argv[2]) : await setupFixture();
const dataRoot = path.resolve(process.env.WORKBENCH_DATA_DIR ?? '.local/app-data');
const events = new EventBus();
events.subscribe(event => {
  if (event.type !== 'PROCESS_OUTPUT' && event.type !== 'ACTION_OUTPUT') console.log(`${event.at} ${event.type}`, event.type === 'PROVIDER_STATUS' ? JSON.stringify(event.data) : '');
});
const provider = new ChatGPTWebProvider(path.join(dataRoot, 'browser-profiles', 'chatgpt'), (t, d) => events.emit(t, d), 180_000, process.env.WORKBENCH_BROWSER_CHANNEL);
const task = process.env.WORKBENCH_ACCEPTANCE_TASK ?? 'Create a simple todo list on the existing home page. It should allow me to add todos, mark them complete, and remove them. Keep the implementation simple. Make sure the project builds successfully. Inspect the Git diff before finishing.';
const session = createSession(workspaceRoot, task);
const terminal = createInterface({ input: process.stdin, output: process.stdout });
const executor = new Executor(await Workspace.open(workspaceRoot, [dataRoot]), new PermissionEngine(), {
  event: (t, d) => events.emit(t, d),
  ask: (message, signal) => terminal.question(`${message}\n> `, { signal }),
  approve: async (action, decision, signal) => {
    // Explicit opt-in is confined to generated acceptance workspaces and exact verification commands.
    if (process.env.WORKBENCH_ACCEPTANCE_APPROVE_BUILD === '1' && !process.argv[2] && ['RUN_BUILD', 'RUN_TYPECHECK'].includes(action.type)) return true;
    return (await terminal.question(`${decision.risk}: ${decision.command ?? JSON.stringify(action)}\nAllow once? [y/N] `, { signal })).trim().toLowerCase() === 'y';
  },
});
const loop = new AgentLoop(session, provider, executor, events, new SessionStore(path.join(dataRoot, 'sessions')));
process.on('SIGINT', () => { void loop.cancel(); });
console.log(`Workspace: ${workspaceRoot}\nSign in manually in the dedicated browser. No cookies or tokens are read or copied.\n`);
try {
  await loop.run();
  const evidence = {
    sessionId: session.id, workspace: workspaceRoot, status: session.status, error: session.error,
    conversation: session.providerConversationRef,
    read: session.results.some(r => ['READ_FILE', 'READ_FILES'].includes(r.type) && r.success),
    modified: session.results.some(r => ['APPLY_PATCH', 'CREATE_FILE'].includes(r.type) && r.success),
    buildPassed: session.results.some(r => r.type === 'RUN_BUILD' && r.success),
    diffInspected: session.results.some(r => r.type === 'GIT_DIFF' && r.success),
    done: session.results.some(r => r.type === 'DONE' && r.success),
  };
  await fs.mkdir('.local', { recursive: true });
  await fs.writeFile('.local/real-provider-evidence.json', JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
  if (!(evidence.status === 'completed' && evidence.read && evidence.modified && evidence.buildPassed && evidence.diffInspected && evidence.done && evidence.conversation)) process.exitCode = 1;
} finally { terminal.close(); await provider.dispose(); }
