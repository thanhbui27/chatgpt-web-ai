import { z } from 'zod';
import { actionSchema, type AgentAction } from './actions';

/** Only this envelope is executable. Prose and Markdown never become commands. */
export function parseResponse(raw: string): AgentAction[] {
  if (raw.length > 500_000) throw new Error('PROTOCOL_ERROR: response exceeds 500000 characters');
  const blocks = [...raw.matchAll(/<agent_action>\s*([\s\S]*?)\s*<\/agent_action>/g)];
  if (blocks.length !== 1) throw new Error('PROTOCOL_ERROR: expected exactly one <agent_action> JSON block');
  const data: unknown = JSON.parse(blocks[0][1]);
  const actions = typeof data === 'object' && data !== null && 'actions' in data
    ? z.object({ actions: z.array(actionSchema).min(1).max(10) }).strict().parse(data).actions
    : [actionSchema.parse(data)];
  if (new Set(actions.map(a => a.id)).size !== actions.length) throw new Error('PROTOCOL_ERROR: duplicate action IDs');
  const terminal = actions.findIndex(a => a.type === 'DONE' || a.type === 'FAIL');
  if (terminal >= 0 && terminal !== actions.length - 1) throw new Error('PROTOCOL_ERROR: DONE/FAIL must be the last action');
  return actions;
}
