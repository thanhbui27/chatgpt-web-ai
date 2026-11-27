export class RuntimeError extends Error {
  constructor(public code: string, message: string) { super(message); this.name = 'RuntimeError'; }
}
export function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
export function checkAbort(signal?: AbortSignal): void { if (signal?.aborted) throw new RuntimeError('CANCELLED', 'Task cancelled'); }
export function delay(ms: number, signal?: AbortSignal): Promise<void> {
  checkAbort(signal);
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new RuntimeError('CANCELLED', 'Task cancelled')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
}
export function redact(value: string): string {
  return value
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|github_pat_[a-zA-Z0-9_]{12,}|AKIA[A-Z0-9]{16})\b/g, '[REDACTED]')
    .replace(/((?:api[_-]?key|secret|password|access[_-]?token|authorization|cookie)\s*[=:]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;\r\n]+)/gi, '$1[REDACTED]')
    .replace(/\bBearer\s+[a-zA-Z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}
export function boundedText(value: string, max = 24_000): { text: string; truncated: boolean } {
  const safe = redact(value);
  return { text: safe.slice(0, max), truncated: safe.length > max };
}
/** Keep JSON valid when imposing an aggregate budget; never cut serialized JSON. */
export function sanitizeValue(value: unknown, max = 36_000): { value: unknown; truncated: boolean } {
  let remaining = max, truncated = false;
  function visit(v: unknown, key = ''): unknown {
    if (/^(?:cookie|authorization|password|secret|apiKey|accessToken)$/i.test(key)) return '[REDACTED]';
    if (typeof v === 'string') { const safe = redact(v); const part = safe.slice(0, Math.max(0, remaining)); remaining -= part.length; truncated ||= part.length < safe.length; return part; }
    if (Array.isArray(v)) return v.map(item => visit(item));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, visit(item, k)]));
    return v;
  }
  return { value: visit(value), truncated };
}
