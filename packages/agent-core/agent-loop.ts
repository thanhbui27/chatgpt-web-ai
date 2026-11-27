import type { AgentProvider, ProviderSession } from '../providers/provider';
import { Executor } from '../executor/executor';
import { EventBus } from './event-bus';
import type { AgentSession } from './session';
import { SessionStore } from '../persistence/session-store';
import { initialPrompt, repairPrompt, resultPrompt } from './context-manager';
import { LoopGuard, defaultLimits, type LoopLimits } from './loop-guard';
import { actionSchema, type ActionResult, type AgentAction } from '../protocol/actions';
import { checkAbort, errorMessage, RuntimeError, sanitizeValue } from '../shared/util';

export class AgentLoop {
  private controller = new AbortController();
  private providerSession?: ProviderSession;
  private taskTimedOut = false;
  readonly limits: LoopLimits;
  constructor(readonly session: AgentSession, private provider: AgentProvider, readonly executor: Executor, private events: EventBus, private store: SessionStore, limits: Partial<LoopLimits> = {}) {
    this.limits = { ...defaultLimits, ...limits };
    this.executor.setCommandDurationLimit(this.limits.maxCommandDuration);
  }
  async cancel() { this.controller.abort(); await Promise.all([this.provider.cancel(this.providerSession), this.executor.processes.stopAll()]); }
  async run() {
    const signal = this.controller.signal, guard = new LoopGuard(this.limits), s = this.session;
    const unsubscribe = this.events.subscribe(event => {
      // Process output has a current snapshot in UI; keep at most 600 audit events.
      s.events.push(event); if (s.events.length > 600) s.events.shift();
      if (event.type.startsWith('PROCESS_')) s.processes = this.executor.processes.snapshot();
      s.updatedAt = event.at;
    });
    const timer = this.limits.maxTaskDuration > 0 ? setTimeout(() => { this.taskTimedOut = true; void this.cancel(); }, this.limits.maxTaskDuration) : undefined;
    try {
      s.status = 'connecting_provider'; this.events.emit('TASK_STARTED', { task: s.userRequest }); await this.store.save(s);
      s.workspaceInfo = await this.executor.workspace.info();
      await this.provider.connect(signal);
      this.providerSession = await this.provider.createSession(s.id, signal);
      s.providerSessionId = this.providerSession.id;
      s.status = 'running';
      let message = initialPrompt(s), repairs = 0;
      while (true) {
        checkAbort(signal); guard.turn();
        const response = await this.provider.send(this.providerSession, { message }, signal);
        s.providerConversationRef = response.conversationRef ?? this.providerSession.conversationRef;
        await this.store.save(s);
        checkAbort(signal);
        let actions: AgentAction[];
        try {
          actions = this.provider.normalize(response).map(a => actionSchema.parse(a));
          if (!actions.length || actions.length > 10) throw new Error('Response must contain 1–10 actions');
          if (new Set(actions.map(a => a.id)).size !== actions.length || actions.some(a => s.actions.some(old => old.id === a.id))) throw new Error('Every action needs a new unique id');
          if (actions.slice(0, -1).some(a => a.type === 'DONE' || a.type === 'FAIL')) throw new Error('Lifecycle action must be last');
        } catch (error) {
          repairs++;
          this.events.emit('PROTOCOL_REPAIR', { attempt: repairs, error: errorMessage(error).slice(0, 2000) });
          if (repairs > this.limits.maxProtocolRepairAttempts) throw new RuntimeError('PROTOCOL_REPAIR_LIMIT', 'Provider repeatedly returned invalid protocol. Nothing from those responses was executed.');
          message = repairPrompt(errorMessage(error)); await this.store.save(s); continue;
        }
        repairs = 0;
        const results: ActionResult[] = [];
        for (const action of actions) {
          checkAbort(signal); guard.action(action);
          s.actions.push(sanitizeValue(action, 220_000).value as AgentAction);
          this.events.emit('ACTION_REQUESTED', action);
          await this.store.save(s); // Record intent before any side effect.
          this.events.emit('ACTION_STARTED', { actionId: action.id, type: action.type });
          const result = await this.executor.execute(action, signal);
          s.results.push(result); results.push(result);
          if (result.success && action.type === 'UPDATE_PLAN') s.plan = action.args.steps;
          if (result.success && ['CREATE_FILE', 'APPLY_PATCH', 'MOVE_FILE', 'DELETE_FILE'].includes(action.type)) {
            const paths = action.type === 'MOVE_FILE' ? [action.args.source, action.args.destination] : 'path' in action.args ? [action.args.path] : [];
            s.changedFiles = [...new Set([...s.changedFiles, ...paths.filter((p): p is string => typeof p === 'string')])];
          }
          s.processes = this.executor.processes.snapshot();
          this.events.emit(result.success ? 'ACTION_COMPLETED' : 'ACTION_FAILED', result);
          await this.store.save(s); checkAbort(signal);
          guard.result(result.success, ['CREATE_FILE', 'APPLY_PATCH', 'MOVE_FILE', 'DELETE_FILE', 'ASK_USER', 'RUN_COMMAND', 'RUN_BUILD', 'RUN_TEST', 'RUN_TYPECHECK', 'RUN_LINT'].includes(action.type));
          if (result.success && (action.type === 'DONE' || action.type === 'FAIL')) {
            s.status = action.type === 'DONE' ? 'completed' : 'failed';
            if (action.type === 'FAIL') s.error = action.args.reason;
            this.events.emit(action.type === 'DONE' ? 'TASK_COMPLETED' : 'TASK_FAILED', result.output);
            return;
          }
        }
        message = resultPrompt(s, results);
      }
    } catch (error) {
      s.status = signal.aborted && !this.taskTimedOut ? 'cancelled' : 'failed';
      s.error = this.taskTimedOut ? 'Maximum task duration exceeded' : errorMessage(error);
      this.events.emit(s.status === 'cancelled' ? 'TASK_CANCELLED' : 'TASK_FAILED', { message: s.error });
    } finally {
      clearTimeout(timer);
      await this.executor.processes.stopAll();
      s.processes = this.executor.processes.snapshot();
      s.updatedAt = new Date().toISOString();
      unsubscribe(); await this.store.save(s);
    }
  }
}
