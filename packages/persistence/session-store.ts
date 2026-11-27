import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AgentSession } from '../agent-core/session';
import { sanitizeValue } from '../shared/util';
export class SessionStore {
  private queue: Promise<void> = Promise.resolve();
  constructor(private directory: string) {}
  private file(id: string) { if (!/^[\w-]{1,100}$/.test(id)) throw new Error('Invalid session id'); return path.join(this.directory, `${id}.json`); }
  save(session: AgentSession): Promise<void> {
    const file = this.file(session.id);
    const snapshot = JSON.stringify(sanitizeValue(session, 8_000_000).value, null, 2);
    const work = this.queue.catch(() => {}).then(async () => {
      await fs.mkdir(this.directory, { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      try { await fs.writeFile(temp, snapshot, { mode: 0o600 }); await fs.rename(temp, file); }
      finally { await fs.rm(temp, { force: true }); }
    });
    this.queue = work;
    return work;
  }
  async load(id: string): Promise<AgentSession> {
    const data = JSON.parse(await fs.readFile(this.file(id), 'utf8')) as AgentSession;
    if (data.version !== 1 || data.id !== id || !Array.isArray(data.actions) || !Array.isArray(data.results) || !Array.isArray(data.events)) throw new Error('Invalid session file');
    if (!['completed', 'failed', 'cancelled'].includes(data.status)) {
      data.status = 'failed'; data.error = 'Application was interrupted. History is preserved; start a new task after reviewing previous side effects.';
    }
    return data;
  }
  async list() {
    await fs.mkdir(this.directory, { recursive: true });
    const names = (await fs.readdir(this.directory)).filter(f => f.endsWith('.json'));
    const result: AgentSession[] = [];
    for (const name of names) { try { result.push(await this.load(name.slice(0, -5))); } catch { /* An unreadable history file does not prevent opening other sessions. */ } }
    return result.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100);
  }
}
