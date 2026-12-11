import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const videoPath = process.argv[2];
if (!videoPath) throw new Error('Pass a local consented walking video: npm run test:video -- path/to/walk.mp4');
const child = spawn(process.execPath, ['server/start.mjs'], { stdio: 'inherit', windowsHide: true });
const base = 'http://127.0.0.1:3100/api/markers';
try {
  for (let i = 0; i < 40; i++) {
    try { if ((await fetch('http://127.0.0.1:3100/healthz')).ok) break; } catch {}
    await delay(250);
  }
  const video = await readFile(videoPath);
  const response = await fetch(`${base}/video`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: video });
  if (!response.ok || !response.body) throw new Error(`Upload/analysis failed (${response.status}): ${await response.text()}`);
  let id = '';
  let frames = 0;
  let metadata = null;
  let pending = '';
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    const lines = (pending + (value || '')).split('\n');
    pending = done ? '' : lines.pop();
    for (const line of lines) if (line.trim()) {
      const row = JSON.parse(line);
      if (row.error) throw new Error(row.error);
      if (row.width) metadata = row;
      else if (row.id) id = row.id;
      else if (Number.isInteger(row.frame_index) && row.points) frames++;
    }
    if (done) break;
  }
  if (!metadata?.width || !frames || !id) throw new Error(`Incomplete result: ${frames} frames; preview ${Boolean(id)}.`);
  const preview = await fetch(`${base}/video/${id}`);
  if (!preview.ok || !(Number(preview.headers.get('content-length')) > 0)) throw new Error('Preview video was not served.');
  const tracked = await fetch(`${base}/video/${id}/track`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index: Math.min(24, frames - 1), x: 0.5, y: 0.65 }),
  });
  if (!tracked.ok || !tracked.body) throw new Error(`Manual marker tracking failed (${tracked.status}).`);
  const trackText = await tracked.text();
  const trackRows = trackText.trim().split(/\r?\n/).filter(Boolean).map((row) => JSON.parse(row));
  if (!trackRows.length || !trackRows.every((row) => Array.isArray(row) && row.length === 3)) throw new Error('Manual tracking returned no valid point sequence.');
  await fetch(`${base}/video/${id}`, { method: 'DELETE' });
  console.log(`End-to-end pass: ${frames} pose frames; ${metadata.width}x${metadata.height}; preview served; ${trackRows.length} tracked point samples; clip removed.`);
} finally {
  child.kill();
}
