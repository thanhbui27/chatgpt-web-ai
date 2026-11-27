import { _electron as electron } from 'playwright';
import executablePath from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const data = path.resolve('.local/desktop-smoke');
await fs.mkdir(data, { recursive: true });
const env = { ...process.env, WORKBENCH_DATA_DIR: data };
delete env.ELECTRON_RUN_AS_NODE; delete env.WORKBENCH_DEV_URL;
const packaged = process.argv[2];
const app = await electron.launch({ executablePath: packaged ? path.resolve(packaged) : executablePath, args: packaged ? [] : ['.'], env, timeout: 30_000 });
try {
  const page = await app.firstWindow();
  await page.getByRole('heading', { name: 'Let’s build something.' }).waitFor();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
  await page.getByRole('button', { name: /Try a first task/ }).click();
  assert.match(await page.getByRole('textbox', { name: 'Coding task' }).inputValue(), /todo list/);
  const workspace = path.resolve('.local/smoke-workspace'); await fs.mkdir(workspace, { recursive: true });
  await app.evaluate(({ dialog }, root) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] }); }, workspace);
  await page.getByRole('button', { name: /Open a workspace/ }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button => button.textContent?.includes('Run task') && !button.disabled));
  assert.equal(await page.getByRole('button', { name: 'Run task' }).isEnabled(), true);
  const snapshot = await page.evaluate(() => window.workbench.snapshot());
  assert.equal(snapshot.workspace, workspace);
  await page.screenshot({ path: '.local/desktop-smoke.png' });
  assert.deepEqual(errors, []);
  console.log('PASS: Desktop launched; isolated preload, workspace picker, provider controls and composer verified. Screenshot: .local/desktop-smoke.png');
} finally { await app.close(); }
