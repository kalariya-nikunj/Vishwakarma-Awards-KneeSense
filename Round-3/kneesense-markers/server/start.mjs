import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMarkerRouter } from './router.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const app = express();
app.disable('x-powered-by');
app.get('/healthz', (_req, res) => res.json({ status: 'ok', module: 'kneesense-markers' }));
app.use('/api/markers', createMarkerRouter());
const port = Number(process.env.PORT || 3100);
const host = process.env.HOST || '127.0.0.1';
if (process.argv.includes('--dev')) {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  app.use(express.static(path.join(root, 'dist')));
  app.get('*', (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
}
app.listen(port, host, () => console.log(`KneeSense Marker Analysis: http://${host}:${port}`));
