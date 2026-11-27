import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { RuntimeError } from '../../shared/util';

/** Open the normal installed browser for user-driven authentication. No automation,
 * debugging, security overrides, credential access, or daily-profile reuse. */
export async function openManualLogin(profileDirectory: string): Promise<ChildProcess> {
  if (process.platform !== 'win32') throw new RuntimeError('MANUAL_LOGIN_UNSUPPORTED', 'Use Connect to sign in through the provider browser on this platform.');
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Microsoft/Edge/Application/msedge.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft/Edge/Application/msedge.exe'),
  ];
  let executable: string | undefined;
  for (const candidate of candidates) { try { await fs.access(candidate); executable = candidate; break; } catch { /* try the next installed location */ } }
  if (!executable) throw new RuntimeError('EDGE_NOT_INSTALLED', 'Microsoft Edge is not installed');
  await fs.mkdir(profileDirectory, { recursive: true });
  const child = spawn(executable, [`--user-data-dir=${path.resolve(profileDirectory)}`, '--disable-background-mode', '--new-window', 'https://chatgpt.com/'], { stdio: 'ignore', windowsHide: false });
  await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  return child;
}
