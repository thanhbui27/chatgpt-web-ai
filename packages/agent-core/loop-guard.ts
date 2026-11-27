import type { AgentAction } from '../protocol/actions';
import { RuntimeError } from '../shared/util';
export interface LoopLimits {
  maxProviderTurns: number; maxActions: number; maxConsecutiveFailures: number;
  maxProtocolRepairAttempts: number; maxRepeatedActions: number; maxCommandDuration: number; maxTaskDuration: number;
}
export const defaultLimits: LoopLimits = { maxProviderTurns: 80, maxActions: 200, maxConsecutiveFailures: 5, maxProtocolRepairAttempts: 3, maxRepeatedActions: 3, maxCommandDuration: 120_000, maxTaskDuration: 3_600_000 };
export class LoopGuard {
  private turns = 0; private count = 0; private failures = 0; private ids = new Set<string>();
  private repetitions = new Map<string, number>();
  constructor(private limits: LoopLimits) {}
  turn() { if (++this.turns > this.limits.maxProviderTurns) throw new RuntimeError('TURN_LIMIT', 'Maximum provider turns reached'); }
  action(action: AgentAction) {
    if (++this.count > this.limits.maxActions) throw new RuntimeError('ACTION_LIMIT', 'Maximum action count reached');
    if (this.ids.has(action.id)) throw new RuntimeError('DUPLICATE_ACTION', 'Repeated action ID rejected to prevent duplicate side effects');
    this.ids.add(action.id);
    const fingerprint = JSON.stringify({ type: action.type, args: action.args, execution: action.execution });
    const repetitions = (this.repetitions.get(fingerprint) ?? 0) + 1;
    this.repetitions.set(fingerprint, repetitions);
    if (repetitions > this.limits.maxRepeatedActions) throw new RuntimeError('LOOP_DETECTED', 'Identical actions repeated without a state change');
  }
  result(success: boolean, changed: boolean) {
    this.failures = success ? 0 : this.failures + 1;
    if (this.failures >= this.limits.maxConsecutiveFailures) throw new RuntimeError('FAILURE_LIMIT', 'Too many consecutive action failures');
    if (success && changed) this.repetitions.clear();
  }
}
