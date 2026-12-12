import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const win = process.platform === 'win32';
const venv = path.join(root, '.venv');
const py = process.env.MARKER_PYTHON || path.join(venv, win ? 'Scripts/python.exe' : 'bin/python');
const run = (cmd, args) => new Promise((resolve, reject) => {
  const child = spawn(cmd, args, { cwd: root, stdio: 'inherit', shell: false });
  child.on('error', reject);
  child.on('close', (code) => code === 0 ? resolve() : reject(Error(`${cmd} exited with ${code}`)));
});
if (!existsSync(py)) await run(process.env.PYTHON || (win ? 'py' : 'python3'), win ? ['-3', '-m', 'venv', venv] : ['-m', 'venv', venv]);
await run(py, ['-m', 'pip', 'install', '--upgrade', 'pip']);
await run(py, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
console.log('Python environment ready. Run npm run dev to start the module.');
