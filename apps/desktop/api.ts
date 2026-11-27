import type { AgentSession } from '../../packages/agent-core/session';
import type { ProviderState } from '../../packages/providers/provider';
import type { AgentAction } from '../../packages/protocol/actions';
import type { Decision } from '../../packages/permissions/permission-engine';
export interface PendingInteraction { id: string; kind: 'approval' | 'question'; message: string; action?: AgentAction; decision?: Decision }
export interface DesktopState {
  workspace?: string; provider: { state: ProviderState; message?: string }; connecting: boolean; running: boolean;
  session?: AgentSession; pending?: PendingInteraction; error?: string;
  history: { id: string; userRequest: string; status: string; updatedAt: string }[];
}
export interface DesktopAPI {
  snapshot(): Promise<DesktopState>;
  chooseWorkspace(): Promise<string | undefined>;
  connect(): Promise<void>;
  openLoginBrowser(): Promise<void>;
  start(request: string): Promise<void>;
  cancel(): Promise<void>;
  answer(id: string, value: string | boolean): Promise<void>;
  loadSession(id: string): Promise<void>;
  openConversation(): Promise<void>;
  subscribe(listener: (state: DesktopState) => void): () => void;
}
declare global { interface Window { workbench: DesktopAPI } }
