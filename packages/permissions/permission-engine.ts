import type { AgentAction } from '../protocol/actions';
export type Risk = 'SAFE' | 'REVIEW' | 'DESTRUCTIVE' | 'BLOCKED';
export interface Decision { decision: 'ALLOW' | 'ASK' | 'BLOCK'; risk: Risk; explanation: string; command?: string }
export function classifyCommand(command: string): Risk {
  const value = command.trim();
  if (/\b(format(?:\.com)?|diskpart|mkfs|shutdown|reboot)\b|\b(?:curl|wget|Invoke-WebRequest)\b[^\r\n]*\|[^\r\n]*\b(?:sh|bash|iex|Invoke-Expression|powershell)\b/i.test(value)) return 'BLOCKED';
  if (/\b(rm|rmdir|del|erase|Remove-Item)\b|\bgit\s+(?:reset\s+--hard|clean\b|push\b[^\r\n]*(?:--force|-f\b))/i.test(value)) return 'DESTRUCTIVE';
  if (/[;&|<>`$\r\n%!]/.test(value)) return 'REVIEW';
  if (/^git (?:status(?: --short)?|diff(?: --stat)?)(?: --no-ext-diff)?$/.test(value)) return 'SAFE';
  if (/^(?:npm (?:test|run (?:build|test|lint|typecheck))|pnpm (?:build|test|lint|typecheck)|yarn (?:build|test|lint|typecheck)|tsc --noEmit)$/.test(value)) return 'SAFE';
  return 'REVIEW';
}
export class PermissionEngine {
  evaluate(action: AgentAction, command?: string): Decision {
    if (action.type === 'DELETE_FILE') return { decision: 'ASK', risk: 'DESTRUCTIVE', explanation: 'Permanently delete this workspace file.' };
    if (action.type === 'REQUEST_APPROVAL') return { decision: 'ASK', risk: 'REVIEW', explanation: action.args.message };
    if (command !== undefined) {
      const risk = classifyCommand(command);
      if (risk === 'BLOCKED') return { decision: 'BLOCK', risk, explanation: 'Disk/system operations and download-and-execute pipelines are blocked.', command };
      // Project scripts and shell commands can execute arbitrary code. Phase 1 asks even for familiar build/test names.
      return { decision: 'ASK', risk, explanation: 'This command runs with your OS permissions. The working directory is scoped, but the shell is not a sandbox.', command };
    }
    return { decision: 'ALLOW', risk: 'SAFE', explanation: 'Scoped workspace operation.' };
  }
}
