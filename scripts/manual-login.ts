import path from 'node:path';
import { openManualLogin } from '../packages/providers/chatgpt-web/manual-login';
const profile = path.resolve(process.env.WORKBENCH_DATA_DIR ?? '.local/app-data', 'browser-profiles/chatgpt');
const child = await openManualLogin(profile);
console.log('Normal Edge is open for manual ChatGPT login. Sign in, then close this dedicated window. The profile will be reused by Workbench.');
await new Promise<void>(resolve => { child.once('exit', () => resolve()); if (child.exitCode !== null) resolve(); });
console.log('Edge sign-in window closed. You can now connect Workbench or run npm run test:chatgpt.');
