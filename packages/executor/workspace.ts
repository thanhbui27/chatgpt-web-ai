import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import picomatch from 'picomatch';
import { createTwoFilesPatch } from 'diff';
import { randomUUID } from 'node:crypto';
import { RuntimeError, boundedText, checkAbort } from '../shared/util';

const exec = promisify(execFile);
const ignored = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', 'target', '.local', '.venv', '__pycache__']);
const sensitive = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|id_rsa|id_ed25519|credentials|.*\.(?:pem|p12|pfx))$/i;
async function canonicalPath(input: string): Promise<string> {
  const absolute = path.resolve(input);
  try { return await fs.realpath(absolute); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    const parent = path.dirname(absolute);
    return parent === absolute ? absolute : path.join(await canonicalPath(parent), path.basename(absolute));
  }
}
export class Workspace {
  private constructor(public readonly root: string, private protectedRoots: string[] = []) {}
  static async open(root: string, protectedRoots: string[] = []) {
    const resolved = await fs.realpath(root);
    if (!(await fs.stat(resolved)).isDirectory()) throw new RuntimeError('INVALID_WORKSPACE', 'Select a directory');
    const workspace = new Workspace(resolved, await Promise.all(protectedRoots.map(canonicalPath)));
    if (workspace.isProtected(resolved)) throw new RuntimeError('PROTECTED_PATH', 'Application data cannot be used as an agent workspace');
    return workspace;
  }
  private isProtected(target: string) { return this.protectedRoots.some(root => { const rel = path.relative(root, target); return !rel || !rel.startsWith('..') && !path.isAbsolute(rel); }); }
  async resolve(input = '.', write = false): Promise<string> {
    if (!input || input.includes('\0') || input.includes(':') || input.startsWith('\\') || path.isAbsolute(input) || path.win32.isAbsolute(input))
      throw new RuntimeError('PATH_OUTSIDE_WORKSPACE', 'Use a relative workspace path');
    const portable = input.replace(/\\/g, '/');
    const parts = portable.split('/');
    if (parts.some(p => p === '..' || /[. ]$/.test(p) && p !== '.' || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)))
      throw new RuntimeError('INVALID_PATH', 'Traversal and ambiguous/device paths are forbidden');
    if (parts.some(p => sensitive.test(p))) throw new RuntimeError('SENSITIVE_FILE', 'Credential files are excluded from agent access');
    if (parts.some(p => p.toLowerCase() === '.git')) throw new RuntimeError('PROTECTED_PATH', 'Use Git actions to inspect Git metadata');
    const target = path.resolve(this.root, portable);
    if (this.isProtected(target)) throw new RuntimeError('PROTECTED_PATH', 'Application profiles and session data are excluded from workspace access');
    const relative = path.relative(this.root, target);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new RuntimeError('PATH_OUTSIDE_WORKSPACE', 'Path escapes workspace');
    if (write && !relative) throw new RuntimeError('PROTECTED_PATH', 'Cannot modify workspace root');
    let current = this.root;
    for (const part of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, part);
      try {
        const stat = await fs.lstat(current);
        if (stat.isSymbolicLink()) throw new RuntimeError('SYMLINK_PATH', 'Symlink and junction traversal is disabled');
        if (write && stat.isFile() && stat.nlink > 1) throw new RuntimeError('HARDLINK_PATH', 'Writing hard-linked files is disabled');
      } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') break; throw error; }
    }
    return target;
  }
  async read(input: string, startLine = 1, endLine?: number, max = 24_000) {
    const target = await this.resolve(input);
    const stat = await fs.stat(target);
    if (!stat.isFile()) throw new RuntimeError('NOT_FILE', 'Path is not a regular file');
    if (stat.size > 1024 * 1024) throw new RuntimeError('FILE_TOO_LARGE', 'File exceeds 1 MiB');
    const bytes = await fs.readFile(target);
    if (bytes.includes(0)) throw new RuntimeError('BINARY_FILE', 'Binary file reads are disabled');
    const lines = bytes.toString('utf8').split('\n');
    if (endLine !== undefined && endLine < startLine) throw new RuntimeError('INVALID_RANGE', 'endLine must be >= startLine');
    const limited = boundedText(lines.slice(startLine - 1, endLine).join('\n'), max);
    return { path: input, content: limited.text, startLine, totalLines: lines.length, truncated: limited.truncated };
  }
  async list(input = '.', depth = 3, glob?: string, signal?: AbortSignal) {
    const base = await this.resolve(input), entries: { path: string; directory: boolean }[] = [];
    const matches = glob ? picomatch(glob, { dot: true }) : () => true;
    let visited = 0, truncated = false;
    const walk = async (dir: string, level: number): Promise<void> => {
      checkAbort(signal);
      const handle = await fs.opendir(dir);
      for await (const item of handle) {
        checkAbort(signal);
        if (++visited > 10_000 || entries.length >= 600) { truncated = true; break; }
        if (ignored.has(item.name) || sensitive.test(item.name) || item.isSymbolicLink()) continue;
        const full = path.join(dir, item.name), rel = path.relative(this.root, full).split(path.sep).join('/');
        if (this.isProtected(full)) continue;
        if (matches(rel) || matches(item.name)) entries.push({ path: rel, directory: item.isDirectory() });
        if (item.isDirectory() && level < depth) await walk(full, level + 1);
        if (truncated) break;
      }
    };
    await walk(base, 0);
    return { entries, truncated };
  }
  async searchFiles(pattern: string, input = '.', signal?: AbortSignal) {
    const glob = /[*?{\[]/.test(pattern) ? pattern : `*${pattern}*`;
    return this.list(input, 12, `**/${glob}`, signal);
  }
  async searchText(query: string, input = '.', glob?: string, caseSensitive = false, maxResults = 50, signal?: AbortSignal) {
    const target = await this.resolve(input);
    const listing = (await fs.stat(target)).isFile() ? { entries: [{ path: input, directory: false }], truncated: false } : await this.list(input, 12, glob, signal);
    const matches: { file: string; line: number; text: string; context: string }[] = [];
    let truncated = listing.truncated, scanned = 0, skipped = 0;
    const needle = caseSensitive ? query : query.toLowerCase();
    for (const entry of listing.entries) {
      checkAbort(signal);
      if (entry.directory) continue;
      try {
        const read = await this.read(entry.path, 1, undefined, 1_048_576);
        scanned++;
        const lines = read.content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if ((caseSensitive ? lines[i] : lines[i].toLowerCase()).includes(needle)) {
            matches.push({ file: entry.path, line: i + 1, text: lines[i].slice(0, 1000), context: lines.slice(Math.max(0, i - 1), i + 2).join('\n').slice(0, 2000) });
            if (matches.length >= maxResults) { truncated = true; break; }
          }
        }
      } catch { skipped++; }
      if (matches.length >= maxResults) break;
    }
    return { matches, scanned, skipped, truncated };
  }
  async create(input: string, content: string) {
    const target = await this.resolve(input, true);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await this.resolve(input, true);
    await fs.writeFile(target, content, { flag: 'wx' });
    return this.change(input, '', content);
  }
  async patch(input: string, edits: { search: string; replace: string }[]) {
    const target = await this.resolve(input, true);
    await this.read(input); // Enforce regular text/size policy, but patch exact unredacted bytes locally.
    const before = await fs.readFile(target, 'utf8');
    let after = before;
    for (const edit of edits) {
      const index = after.indexOf(edit.search);
      if (index < 0 || after.indexOf(edit.search, index + 1) >= 0)
        throw new RuntimeError('PATCH_CONFLICT', 'Each search string must match exactly once. Reread the file; include more context.');
      after = after.slice(0, index) + edit.replace + after.slice(index + edit.search.length);
    }
    if (Buffer.byteLength(after) > 1024 * 1024) throw new RuntimeError('FILE_TOO_LARGE', 'Patched file exceeds 1 MiB');
    const temp = path.join(path.dirname(target), `.agent-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temp, after, { flag: 'wx', mode: (await fs.stat(target)).mode });
      await this.resolve(input, true);
      if (await fs.readFile(target, 'utf8') !== before) throw new RuntimeError('PATCH_CONFLICT', 'File changed during patch');
      await fs.rename(temp, target);
    } finally { await fs.rm(temp, { force: true }); }
    return this.change(input, before, after);
  }
  async move(source: string, destination: string) {
    const from = await this.resolve(source, true), to = await this.resolve(destination, true);
    if (!(await fs.stat(from)).isFile()) throw new RuntimeError('NOT_FILE', 'Only regular files may be moved');
    await fs.mkdir(path.dirname(to), { recursive: true });
    await this.resolve(destination, true);
    // Exclusive copy prevents platform-dependent rename overwrite behavior.
    await fs.copyFile(from, to, 1);
    await fs.unlink(from);
    return { path: destination, source, moved: true };
  }
  async delete(input: string) {
    const target = await this.resolve(input, true);
    const before = await this.read(input, 1, undefined, 1_048_576);
    await fs.unlink(target);
    return this.change(input, before.content, '');
  }
  change(input: string, before: string, after: string) {
    const patch = createTwoFilesPatch(`a/${input}`, `b/${input}`, before, after);
    const lines = patch.split('\n');
    const limited = boundedText(patch);
    return { path: input, added: lines.filter(l => l.startsWith('+') && !l.startsWith('+++')).length, removed: lines.filter(l => l.startsWith('-') && !l.startsWith('---')).length, diff: limited.text, truncated: limited.truncated };
  }
  async exists(input: string) { try { await fs.access(await this.resolve(input)); return true; } catch { return false; } }
  async project() {
    if (await this.exists('package.json')) {
      const pkg = JSON.parse(await fs.readFile(await this.resolve('package.json'), 'utf8')) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const packageManager = await this.exists('pnpm-lock.yaml') ? 'pnpm' : await this.exists('yarn.lock') ? 'yarn' : 'npm';
      return { type: deps.vite ? 'vite' : deps.next ? 'next' : 'node', packageManager, scripts: pkg.scripts ?? {}, commands: Object.fromEntries(['build', 'test', 'lint', 'typecheck'].filter(k => pkg.scripts?.[k]).map(k => [k, `${packageManager} run ${k}`])) };
    }
    if (await this.exists('Cargo.toml')) return { type: 'rust', packageManager: 'cargo', commands: { build: 'cargo build', test: 'cargo test', lint: 'cargo clippy', typecheck: 'cargo check' } };
    if (await this.exists('go.mod')) return { type: 'go', packageManager: 'go', commands: { build: 'go build ./...', test: 'go test ./...', lint: 'go vet ./...' } };
    const files = await fs.readdir(this.root);
    if (files.some(f => /\.(sln|csproj|fsproj)$/.test(f))) return { type: 'dotnet', packageManager: 'dotnet', commands: { build: 'dotnet build', test: 'dotnet test', typecheck: 'dotnet build' } };
    if (await this.exists('pytest.ini')) return { type: 'python', packageManager: 'pip', commands: { test: 'python -m pytest' } };
    return { type: 'unknown', packageManager: 'unknown', commands: {} };
  }
  async info() {
    let git: { available: boolean; branch?: string; repository?: boolean } = { available: false };
    try { await exec('git', ['--version'], { windowsHide: true, timeout: 5000 }); git.available = true;
      try { const result = await exec('git', ['branch', '--show-current'], { cwd: this.root, windowsHide: true, timeout: 5000 }); git = { ...git, repository: true, branch: result.stdout.trim() }; } catch { git.repository = false; }
    } catch { /* Git is optional. */ }
    return { workspaceRoot: this.root, platform: os.platform(), shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', git, project: await this.project() };
  }
}
