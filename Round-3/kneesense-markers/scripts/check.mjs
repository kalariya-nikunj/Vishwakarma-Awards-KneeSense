import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { access } from 'node:fs/promises';

const required = [
  'python/video.py', 'python/pose.py', 'python/stabilize.py',
  'python/halpe26.onnx', 'python/pose_landmarker_full.task',
  'schemas/video-markers.schema.json', 'schemas/variables.schema.json',
  'src/pages/MarkerPage.tsx', 'src/engine/video.ts', 'src/engine/motion.ts',
];
for (const file of required) await access(file);
for (const file of ['schemas/video-markers.schema.json', 'schemas/variables.schema.json']) JSON.parse(await readFile(file, 'utf8'));
const model = await readFile('python/halpe26.onnx');
const task = await readFile('python/pose_landmarker_full.task');
if (model.length < 1_000_000 || task.length < 1_000_000) throw new Error('Pose model files appear incomplete.');
console.log(JSON.stringify({ status: 'ok', files: required.length, models: {
  halpe26_sha256: createHash('sha256').update(model).digest('hex'),
  mediapipe_sha256: createHash('sha256').update(task).digest('hex'),
}}, null, 2));
