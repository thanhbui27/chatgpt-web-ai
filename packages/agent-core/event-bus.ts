import { randomUUID } from 'node:crypto';
import type { AgentEvent } from './session';
import { sanitizeValue } from '../shared/util';
export class EventBus {
  private listeners = new Set<(event: AgentEvent) => void>();
  subscribe(listener: (event: AgentEvent) => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  emit(type: string, data: unknown): AgentEvent {
    const safe = sanitizeValue(data, type === 'FILE_CHANGED' ? 28_000 : 6000);
    const event = { id: randomUUID(), type, at: new Date().toISOString(), data: safe.value };
    for (const listener of this.listeners) listener(event);
    return event;
  }
}
