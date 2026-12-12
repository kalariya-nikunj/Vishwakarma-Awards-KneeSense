import express from 'express';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const maxBytes = Number(process.env.MARKER_MAX_BYTES || 536870912);
const ttlMs = Number(process.env.MARKER_TTL_MINUTES || 360) * 60000;
const clipDirs = new Map();
const pythonScript = path.join(packageRoot, 'python', 'video.py');

function markerPython() {
  return process.env.MARKER_PYTHON || path.join(
    packageRoot,
    '.venv',
    process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python',
  );
}

function localOnly(req, res, next) {
  const host = req.hostname.replace(/^\[|\]$/g, '');
  if (!localAddresses.has(req.socket.remoteAddress || '') || !['localhost', '127.0.0.1', '::1'].includes(host)) return res.sendStatus(403);
  if (req.headers.origin && req.headers.origin !== `${req.protocol}://${req.headers.host}`) return res.sendStatus(403);
  res.setHeader('Cache-Control', 'no-store');
  next();
}
function asyncRoute(fn) {
  return (req, res) =>
    Promise.resolve(fn(req, res)).catch((error) => {
      const message = error instanceof Error ? error.message : 'Video processing failed.';
      if (res.headersSent) {
        if (!res.writableEnded) res.end(JSON.stringify({ error: message }) + '\n');
      } else {
        res.status(500).json({ error: message });
      }
    });
}
async function removeClip(id) {
  const dir = clipDirs.get(id);
  clipDirs.delete(id);
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
function runWorker(args, res) {
  return new Promise((resolve, reject) => {
    const child = spawn(markerPython(), [pythonScript, ...args], { windowsHide: true });
    let stderr = '';
    const cancel = () => { if (!child.killed) child.kill(); };
    res.once('close', cancel);
    child.on('error', () => reject(Error('Python could not start. Run `npm run setup` and check MARKER_PYTHON.')));
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => { if (!res.destroyed) res.write(line + '\n'); });
    child.on('close', (code) => {
      res.off('close', cancel);
      if (code === 0) resolve(); else reject(Error(stderr.trim().split('\n').at(-1) || 'Video processing failed.'));
    });
  });
}

/** Mount with app.use('/api/markers', createMarkerRouter()). */
export function createMarkerRouter() {
  const router = express.Router();
  router.use(localOnly);
  router.post('/video', asyncRoute(async (req, res) => {
    const length = Number(req.headers['content-length']);
    if (!req.is('application/octet-stream') || !Number.isFinite(length) || length < 16 || length > maxBytes)
      return res.status(413).json({ error: `Send a video as application/octet-stream (maximum ${Math.round(maxBytes / 1048576)} MB).` });
    const id = randomUUID();
    const folder = await mkdtemp(path.join(tmpdir(), 'kneesense-markers-'));
    clipDirs.set(id, folder);
    let bytes = 0;
    const limit = new Transform({ transform(chunk, enc, cb) { bytes += chunk.length; cb(bytes > maxBytes ? Error('Video exceeds configured size limit.') : null, chunk); } });
    try {
      await pipeline(req, limit, createWriteStream(path.join(folder, 'input'), { flags: 'wx' }));
      res.status(200).type('application/x-ndjson');
      await runWorker([folder], res);
      if (res.destroyed) throw Error('Client disconnected');
      await rm(path.join(folder, 'input'), { force: true });
      const expiry = setTimeout(() => void removeClip(id), ttlMs);
      expiry.unref();
      res.end(JSON.stringify({ id }) + '\n');
    } catch (err) {
      await removeClip(id);
      if (!res.headersSent) throw err;
      if (!res.destroyed) res.end(JSON.stringify({ error: String(err.message || err) }) + '\n');
    }
  }));
  router.get('/video/:id', (req, res) => {
    const dir = clipDirs.get(req.params.id);
    if (!dir) return res.sendStatus(404);
    return res.sendFile(path.join(dir, 'preview.mp4'));
  });
  router.delete('/video/:id', asyncRoute(async (req, res) => { await removeClip(req.params.id); res.sendStatus(204); }));
  router.post('/video/:id/track', express.json({ limit: '2kb' }), asyncRoute(async (req, res) => {
    const dir = clipDirs.get(req.params.id);
    const { index, x, y } = req.body || {};
    if (!dir || !Number.isInteger(index) || index < 0 || ![x, y].every((v) => Number.isFinite(v) && v >= 0 && v < 1))
      return res.status(400).json({ error: 'Select a visible point and provide normalized x/y and frame index.' });
    res.type('application/x-ndjson');
    await runWorker([dir, JSON.stringify({ index, x, y })], res);
    if (!res.destroyed) res.end();
  }));
  return router;
}
