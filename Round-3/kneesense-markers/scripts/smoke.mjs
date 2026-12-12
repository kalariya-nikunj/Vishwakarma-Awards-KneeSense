import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const child = spawn(process.execPath, ['server/start.mjs'], { stdio: 'inherit', windowsHide: true });
try {
  let response;
  for (let i = 0; i < 30; i++) {
    try { response = await fetch('http://127.0.0.1:3100/healthz'); break; }
    catch { await delay(300); }
  }
  if (!response) throw new Error('Marker server did not start.');
  const health = await response.json();
  if (response.status !== 200 || health.module !== 'kneesense-markers') throw new Error('Unexpected health response.');
  console.log('HTTP smoke check passed: standalone marker server started and returned healthy status.');
} finally {
  child.kill();
}
