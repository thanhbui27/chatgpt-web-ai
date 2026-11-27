import { randomUUID } from 'node:crypto';
import type { AgentAction, ActionResult, PlanStep } from '../protocol/actions';
export type SessionStatus = 'idle' | 'connecting_provider' | 'running' | 'waiting_for_user' | 'waiting_for_approval' | 'completed' | 'failed' | 'cancelled';
export interface AgentEvent { id: string; type: string; at: string; data: unknown }
export interface AgentSession {
  version: 1; id: string; workspaceRoot: string; providerId: string;
  providerSessionId?: string; providerConversationRef?: string;
  userRequest: string; status: SessionStatus; plan: PlanStep[];
  actions: AgentAction[]; results: ActionResult[]; changedFiles: string[];
  events: AgentEvent[]; createdAt: string; updatedAt: string;
  error?: string; workspaceInfo?: unknown; processes?: unknown;
}
export function createSession(workspaceRoot: string, userRequest: string, providerId = 'chatgpt-web'): AgentSession {
  const now = new Date().toISOString();
  return { version: 1, id: randomUUID(), workspaceRoot, providerId, userRequest, status: 'idle', plan: [], actions: [], results: [], changedFiles: [], events: [], createdAt: now, updatedAt: now };
}
