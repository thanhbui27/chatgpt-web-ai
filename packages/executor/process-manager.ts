import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { boundedText, checkAbort, RuntimeError } from '../shared/util';

export interface ProcessOutput { processId: string; status: 'running' | 'exited'; exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
interface RecordEntry {
  child: ChildProcess; stdout: string; stderr: string; truncated: boolean; timedOut: boolean;
  exitCode: number | null; exited: boolean; done: Promise<void>; cleanup: () => void;
  outputTimer?: ReturnType<typeof setTimeout>;
}
export class ProcessManager {
  private records = new Map<string, RecordEntry>();
  constructor(private onEvent: (type: string, data: unknown) => void = () => {}) {}
  start(command: string, cwd: string, timeoutMs = 600_000, signal?: AbortSignal): string {
    checkAbort(signal);
    if ([...this.records.values()].filter(r => !r.exited).length >= 8) throw new RuntimeError('PROCESS_LIMIT', 'Maximum 8 task processes');
    const id = `proc_${randomUUID()}`;
    const windows = process.platform === 'win32';
    const child = spawn(windows ? 'cmd.exe' : '/bin/sh', windows ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command], {
      cwd, windowsHide: true, windowsVerbatimArguments: windows, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/TOKEN|SECRET|PASSWORD|API_KEY|ELECTRON_RUN_AS_NODE/i.test(key))),
    });
    let finish!: () => void;
    const record: RecordEntry = { child, stdout: '', stderr: '', truncated: false, timedOut: false, exitCode: null, exited: false, done: new Promise(resolve => { finish = resolve; }), cleanup: () => {} };
    this.records.set(id, record);
    const append = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const combined = record[stream] + chunk.toString('utf8');
      record.truncated ||= combined.length > 24_000;
      record[stream] = combined.slice(0, 24_000);
      if (!record.outputTimer) record.outputTimer = setTimeout(() => {
        record.outputTimer = undefined; this.onEvent('PROCESS_OUTPUT', this.output(id));
      }, 200);
    };
    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    const abort = () => { void this.stop(id); };
    const timer = setTimeout(() => { record.timedOut = true; void this.stop(id); }, timeoutMs);
    record.cleanup = () => { clearTimeout(timer); clearTimeout(record.outputTimer); signal?.removeEventListener('abort', abort); };
    const complete = (code: number | null) => {
      if (record.exited) return;
      record.exited = true; record.exitCode = code; record.cleanup(); finish();
      this.onEvent('PROCESS_STOPPED', this.output(id));
    };
    child.once('error', error => { record.stderr += error.message; complete(-1); });
    child.once('close', complete);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    this.onEvent('PROCESS_STARTED', { processId: id, command, cwd });
    return id;
  }
  private get(id: string) {
    const record = this.records.get(id);
    if (!record) throw new RuntimeError('UNKNOWN_PROCESS', 'Only processes created by this task may be managed');
    return record;
  }
  output(id: string): ProcessOutput {
    const record = this.get(id);
    return { processId: id, status: record.exited ? 'exited' : 'running', exitCode: record.exitCode, stdout: boundedText(record.stdout).text, stderr: boundedText(record.stderr).text, timedOut: record.timedOut, truncated: record.truncated };
  }
  async wait(id: string) { await this.get(id).done; return this.output(id); }
  async stop(id: string) {
    const record = this.get(id);
    if (!record.exited && record.child.pid) {
      if (process.platform === 'win32') {
        await new Promise<void>(resolve => {
          const killer = spawn('taskkill.exe', ['/pid', String(record.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => { record.child.kill(); resolve(); });
          killer.once('close', () => resolve());
        });
      } else { try { process.kill(-record.child.pid, 'SIGKILL'); } catch { record.child.kill('SIGKILL'); } }
      await record.done;
    }
    return this.output(id);
  }
  async stopAll() { await Promise.all([...this.records.keys()].map(id => this.stop(id))); }
  snapshot() { return [...this.records.keys()].map(id => this.output(id)); }
}
