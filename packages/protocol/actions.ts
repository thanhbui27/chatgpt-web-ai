import { z } from 'zod';

const path = z.string().min(1).max(1024);
const text = z.string().max(200_000);
const timeout = z.number().int().min(100).max(600_000);
const empty = z.object({}).strict();
const file = z.object({ path }).strict();
const command = z.object({ command: z.string().min(1).max(8000), cwd: path.optional(), timeoutMs: timeout.optional() }).strict();
export const planStepSchema = z.object({ id: z.string().min(1), title: z.string().min(1).max(500), status: z.enum(['pending', 'in_progress', 'completed', 'failed']) }).strict();
const action = <T extends string, S extends z.ZodType>(type: T, args: S) => z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/), type: z.literal(type), args,
  reason: z.string().max(2000).optional(),
  execution: z.object({ cwd: path.optional(), timeoutMs: timeout.optional() }).strict().optional(),
}).strict();

export const actionSchema = z.discriminatedUnion('type', [
  action('GET_WORKSPACE_INFO', empty),
  action('LIST_FILES', z.object({ path: path.optional(), depth: z.number().int().min(0).max(12).optional(), glob: z.string().max(200).optional() }).strict()),
  action('READ_FILE', z.object({ path, startLine: z.number().int().positive().optional(), endLine: z.number().int().positive().optional() }).strict()),
  action('READ_FILES', z.object({ paths: z.array(path).min(1).max(20) }).strict()),
  action('SEARCH_FILES', z.object({ pattern: z.string().min(1).max(200), path: path.optional() }).strict()),
  action('SEARCH_TEXT', z.object({ query: z.string().min(1).max(1000), path: path.optional(), glob: z.string().max(200).optional(), caseSensitive: z.boolean().optional(), maxResults: z.number().int().min(1).max(100).optional() }).strict()),
  action('CREATE_FILE', z.object({ path, content: text }).strict()),
  action('APPLY_PATCH', z.object({ path, edits: z.array(z.object({ search: text.min(1), replace: text }).strict()).min(1).max(50) }).strict()),
  action('MOVE_FILE', z.object({ source: path, destination: path }).strict()),
  action('DELETE_FILE', file),
  action('RUN_COMMAND', command),
  action('START_PROCESS', command),
  action('GET_PROCESS_STATUS', z.object({ processId: z.string().min(1) }).strict()),
  action('GET_PROCESS_OUTPUT', z.object({ processId: z.string().min(1) }).strict()),
  action('STOP_PROCESS', z.object({ processId: z.string().min(1) }).strict()),
  action('RUN_BUILD', empty), action('RUN_TEST', empty), action('RUN_LINT', empty), action('RUN_TYPECHECK', empty),
  action('GIT_STATUS', empty), action('GIT_DIFF', z.object({ path: path.optional(), staged: z.boolean().optional() }).strict()),
  action('ASK_USER', z.object({ message: z.string().min(1).max(4000) }).strict()),
  action('REQUEST_APPROVAL', z.object({ message: z.string().min(1).max(4000) }).strict()),
  action('UPDATE_PLAN', z.object({ steps: z.array(planStepSchema).max(30) }).strict()),
  action('DONE', z.object({ summary: z.string().min(1).max(6000), changedFiles: z.array(path).max(200).optional(), verification: z.record(z.string(), z.string()).optional() }).strict()),
  action('FAIL', z.object({ reason: z.string().min(1).max(6000), blockingCondition: text.optional(), attempted: text.optional(), nextStep: text.optional() }).strict()),
]);
export type AgentAction = z.infer<typeof actionSchema>;
export type ActionType = AgentAction['type'];
export type PlanStep = z.infer<typeof planStepSchema>;
export const actionResultSchema = z.object({
  actionId: z.string().min(1), type: z.string().min(1), success: z.boolean(), output: z.unknown().optional(),
  error: z.object({ code: z.string(), message: z.string() }).optional(),
  metadata: z.object({ startedAt: z.string().datetime(), durationMs: z.number().nonnegative(), truncated: z.boolean().optional() }),
}).strict();
export type ActionResult = z.infer<typeof actionResultSchema>;
export const protocolJSONSchema = () => z.toJSONSchema(actionSchema);
