import { describe, expect, it } from 'vitest';
import { actionSchema, actionResultSchema } from '../packages/protocol/actions';
import { parseResponse } from '../packages/protocol/parser';
import { redact, sanitizeValue } from '../packages/shared/util';
const wrap = (value: unknown) => `<agent_action>${JSON.stringify(value)}</agent_action>`;
const read = { id: 'a1', type: 'READ_FILE', args: { path: 'src/App.tsx' } };
describe('validated action protocol', () => {
  it('accepts one envelope amid prose, never executable prose', () => {
    expect(parseResponse(`Run rm -rf /\n${wrap(read)}\nthen run commands`)).toEqual([read]);
    expect(() => parseResponse('Run npm test and edit App.tsx')).toThrow('PROTOCOL_ERROR');
  });
  it('accepts a batch and rejects unknown actions, extra fields, bad arguments, ambiguous envelopes and duplicate IDs', () => {
    expect(parseResponse(wrap({ actions: [read, { ...read, id: 'a2' }] }))).toHaveLength(2);
    for (const invalid of [{ ...read, type: 'EXEC' }, { ...read, unexpected: true }, { ...read, args: { path: 'a', startLine: 0 } }, { ...read, args: { path: 'a', command: 'evil' } }]) expect(actionSchema.safeParse(invalid).success).toBe(false);
    expect(() => parseResponse(wrap(read) + wrap(read))).toThrow();
    expect(() => parseResponse(wrap({ actions: [read, read] }))).toThrow();
    expect(() => parseResponse('<agent_action>{ invalid }</agent_action>')).toThrow();
    expect(() => parseResponse(wrap({ actions: [{ id: 'done', type: 'DONE', args: { summary: 'done' } }, read] }))).toThrow();
  });
  it('validates action results including timestamps and nonnegative duration', () => {
    const result = { actionId: 'a1', type: 'READ_FILE', success: true, output: {}, metadata: { startedAt: new Date().toISOString(), durationMs: 1 } };
    expect(actionResultSchema.safeParse(result).success).toBe(true);
    expect(actionResultSchema.safeParse({ ...result, success: 'yes' }).success).toBe(false);
    expect(actionResultSchema.safeParse({ ...result, metadata: { startedAt: 'bad', durationMs: -1 } }).success).toBe(false);
  });
  it('redacts recognizable secrets and truncates without invalid JSON', () => {
    expect(redact('API_KEY=sk-secretsecretsecret password="hunter2"')).not.toContain('hunter2');
    expect(redact('Bearer abc.def.ghi')).toBe('Bearer [REDACTED]');
    const result = sanitizeValue({ content: 'a'.repeat(100), second: 'b'.repeat(100), password: 'hidden' }, 120);
    expect(result.truncated).toBe(true);
    expect(JSON.parse(JSON.stringify(result.value))).toEqual({ content: 'a'.repeat(100), second: 'b'.repeat(20), password: '[REDACTED]' });
  });
});
