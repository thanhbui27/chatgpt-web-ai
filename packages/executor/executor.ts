import { performance } from 'node:perf_hooks';
import type { AgentAction, ActionResult } from '../protocol/actions';
import { actionSchema, actionResultSchema } from '../protocol/actions';
import { PermissionEngine, type Decision } from '../permissions/permission-engine';
import { Workspace } from './workspace';
import { ProcessManager } from './process-manager';
import { RuntimeError, checkAbort, errorMessage, sanitizeValue } from '../shared/util';

export type ApprovalHandler = (action: AgentAction, decision: Decision, signal: AbortSignal) => Promise<boolean>;
export interface Interaction {
  approve: ApprovalHandler;
  ask: (message: string, signal: AbortSignal) => Promise<string>;
  event: (type: string, data: unknown) => void;
}
export class Executor {
  readonly processes: ProcessManager;
  constructor(readonly workspace: Workspace, private permissions: PermissionEngine, private interaction: Interaction, private maxCommandDuration = 120_000) {
    this.processes = new ProcessManager(interaction.event);
  }
  setCommandDurationLimit(timeoutMs: number) { this.maxCommandDuration = timeoutMs; }
  async execute(input: AgentAction, signal: AbortSignal): Promise<ActionResult> {
    const startedAt = new Date().toISOString(), begin = performance.now();
    let action = input;
    try {
      action = actionSchema.parse(input);
      checkAbort(signal);
      const command = await this.commandFor(action);
      const decision = this.permissions.evaluate(action, command);
      if (decision.decision === 'BLOCK') throw new RuntimeError('PERMISSION_BLOCKED', decision.explanation);
      if (decision.decision === 'ASK' && !await this.interaction.approve(action, decision, signal)) throw new RuntimeError('PERMISSION_DENIED', 'User denied this action. Do not retry unchanged.');
      checkAbort(signal);
      const raw = await this.dispatch(action, command, signal);
      const safe = sanitizeValue(raw);
      const output = safe.value;
      const failedCommand = output && typeof output === 'object' && 'exitCode' in output && action.type !== 'START_PROCESS' && !action.type.startsWith('GET_PROCESS') && action.type !== 'STOP_PROCESS'
        && (output.exitCode !== 0 || 'timedOut' in output && output.timedOut === true);
      const truncated = safe.truncated || !!(output && typeof output === 'object' && 'truncated' in output && output.truncated);
      return actionResultSchema.parse({ actionId: action.id, type: action.type, success: !failedCommand, output,
        ...(failedCommand ? { error: { code: 'COMMAND_FAILED', message: 'Command failed or timed out. Inspect stdout/stderr.' } } : {}),
        metadata: { startedAt, durationMs: performance.now() - begin, truncated } });
    } catch (error) {
      return { actionId: action.id, type: action.type, success: false, error: { code: error instanceof RuntimeError ? error.code : 'EXECUTION_ERROR', message: errorMessage(error) }, metadata: { startedAt, durationMs: performance.now() - begin } };
    }
  }
  private async commandFor(action: AgentAction): Promise<string | undefined> {
    if (action.type === 'RUN_COMMAND' || action.type === 'START_PROCESS') return action.args.command;
    const kind = ({ RUN_BUILD: 'build', RUN_TEST: 'test', RUN_LINT: 'lint', RUN_TYPECHECK: 'typecheck' } as Record<string, string>)[action.type];
    if (kind) {
      const project = await this.workspace.project();
      const command = (project.commands as Record<string, string>)[kind];
      if (!command) throw new RuntimeError('NOT_CONFIGURED', `No ${kind} command detected. Define a project script or inspect the project and request RUN_COMMAND.`);
      return command;
    }
    return undefined;
  }
  private async dispatch(a: AgentAction, command: string | undefined, signal: AbortSignal): Promise<unknown> {
    const w = this.workspace;
    switch (a.type) {
      case 'GET_WORKSPACE_INFO': return w.info();
      case 'LIST_FILES': return w.list(a.args.path, a.args.depth, a.args.glob, signal);
      case 'READ_FILE': return w.read(a.args.path, a.args.startLine, a.args.endLine);
      case 'READ_FILES': {
        let remaining = 32_000;
        const files = [];
        for (const name of a.args.paths) {
          checkAbort(signal);
          try { const item = await w.read(name, 1, undefined, Math.max(0, remaining)); remaining -= item.content.length; files.push(item); }
          catch (error) { files.push({ path: name, error: errorMessage(error) }); }
        }
        return { files, truncated: remaining <= 0 || files.some(f => 'truncated' in f && f.truncated) };
      }
      case 'SEARCH_FILES': return w.searchFiles(a.args.pattern, a.args.path, signal);
      case 'SEARCH_TEXT': return w.searchText(a.args.query, a.args.path, a.args.glob, a.args.caseSensitive, a.args.maxResults, signal);
      case 'CREATE_FILE': return this.changed(await w.create(a.args.path, a.args.content));
      case 'APPLY_PATCH': return this.changed(await w.patch(a.args.path, a.args.edits));
      case 'MOVE_FILE': return this.changed(await w.move(a.args.source, a.args.destination));
      case 'DELETE_FILE': return this.changed(await w.delete(a.args.path));
      case 'RUN_COMMAND': case 'START_PROCESS': case 'RUN_BUILD': case 'RUN_TEST': case 'RUN_LINT': case 'RUN_TYPECHECK': {
        if (!command) throw new RuntimeError('MISSING_COMMAND', 'No command resolved');
        const args = 'command' in a.args ? a.args : undefined;
        const cwd = await w.resolve(args?.cwd ?? a.execution?.cwd ?? '.');
        const timeout = Math.min(args?.timeoutMs ?? a.execution?.timeoutMs ?? this.maxCommandDuration, this.maxCommandDuration);
        const processId = this.processes.start(command, cwd, timeout, signal);
        return a.type === 'START_PROCESS' ? { processId, status: 'running', command } : this.processes.wait(processId);
      }
      case 'GET_PROCESS_STATUS': case 'GET_PROCESS_OUTPUT': return this.processes.output(a.args.processId);
      case 'STOP_PROCESS': return this.processes.stop(a.args.processId);
      case 'GIT_STATUS': case 'GIT_DIFF': {
        let command = a.type === 'GIT_STATUS' ? 'git --no-optional-locks status --short --branch' : `git --no-pager diff --no-ext-diff --no-textconv ${a.args.staged ? '--cached' : ''}`;
        if (a.type === 'GIT_DIFF' && a.args.path) {
          await w.resolve(a.args.path);
          // A narrow path alphabet keeps this internally generated shell command inert on both shells.
          if (!/^[\w./ -]+$/.test(a.args.path)) throw new RuntimeError('INVALID_GIT_PATH', 'Git path filter supports letters, numbers, spaces, dash, dot, slash, underscore');
          command += ` -- "${a.args.path}"`;
        }
        return this.processes.wait(this.processes.start(command, w.root, this.maxCommandDuration, signal));
      }
      case 'ASK_USER': return { reply: await this.interaction.ask(a.args.message, signal) };
      case 'REQUEST_APPROVAL': return { approved: true, note: 'This is informational consent only; every subsequent action is independently permission-checked.' };
      case 'UPDATE_PLAN': this.interaction.event('PLAN_UPDATED', a.args.steps); return { steps: a.args.steps };
      case 'DONE': return a.args;
      case 'FAIL': return a.args;
    }
  }
  private changed(output: unknown) { this.interaction.event('FILE_CHANGED', output); return output; }
}
