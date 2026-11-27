import type { AgentAction } from '../protocol/actions';
export type LoginState = 'LOGGED_OUT' | 'LOGIN_REQUIRED' | 'LOGGED_IN' | 'SESSION_EXPIRED' | 'UNKNOWN';
export type ProviderState = LoginState | 'CONNECTING' | 'WAITING' | 'ERROR';
export interface ProviderSession { id: string; conversationRef?: string }
export interface ProviderInput { message: string }
export interface ProviderResponse { raw: string; conversationRef?: string }
export interface AgentProvider {
  readonly id: string;
  connect(signal: AbortSignal): Promise<void>;
  createSession(id: string, signal: AbortSignal, conversationRef?: string): Promise<ProviderSession>;
  send(session: ProviderSession, input: ProviderInput, signal: AbortSignal): Promise<ProviderResponse>;
  normalize(response: ProviderResponse): AgentAction[];
  cancel(session?: ProviderSession): Promise<void>;
  dispose(): Promise<void>;
}
export class ProviderRouter {
  constructor(private providers: AgentProvider[]) {}
  get(id: string): AgentProvider {
    const provider = this.providers.find(p => p.id === id);
    if (!provider) throw new Error(`Provider ${id} is not implemented in Phase 1`);
    return provider;
  }
}
