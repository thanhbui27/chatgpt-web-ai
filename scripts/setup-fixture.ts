import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
export async function setupFixture() {
  const root = path.resolve('.local', `acceptance-${Date.now()}`);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'workbench-acceptance', version: '1.0.0', private: true, type: 'module', scripts: { build: 'tsc --noEmit && vite build', typecheck: 'tsc --noEmit', dev: 'vite --host 127.0.0.1' }, dependencies: { react: '*', 'react-dom': '*' }, devDependencies: { typescript: '*', vite: '*' } }, null, 2),
    'tsconfig.json': JSON.stringify({ compilerOptions: { target: 'ES2022', lib: ['ES2022', 'DOM'], module: 'ESNext', moduleResolution: 'Bundler', jsx: 'react-jsx', strict: true, skipLibCheck: true, noEmit: true }, include: ['src'] }, null, 2),
    'index.html': '<!doctype html><html><head><title>Acceptance workspace</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    'src/main.tsx': "import { createRoot } from 'react-dom/client';\nimport App from './App';\ncreateRoot(document.getElementById('root')!).render(<App/>);\n",
    'src/App.tsx': "export default function App() {\n  return <main><h1>Hello, Workbench</h1><p>Ready for a todo list.</p></main>;\n}\n",
    '.gitignore': 'node_modules/\ndist/\n',
  };
  for (const [file, content] of Object.entries(files)) await fs.writeFile(path.join(root, file), content);
  execFileSync('git', ['init', '-q'], { cwd: root, windowsHide: true });
  execFileSync('git', ['add', '.'], { cwd: root, windowsHide: true });
  // Nested fixture resolves installed build dependencies from this repository; no global installs or commit needed.
  return root;
}
if (process.argv[1]?.endsWith('setup-fixture.ts')) console.log(await setupFixture());
