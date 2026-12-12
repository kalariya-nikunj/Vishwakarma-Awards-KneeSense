import { copyFile, readdir } from 'node:fs/promises';
const files = await readdir('dist/assets');
const css = files.find((file) => file.endsWith('.css'));
if (!css) throw new Error('Vite did not produce the marker UI stylesheet.');
await copyFile(`dist/assets/${css}`, 'dist/kneesense-markers.css');
console.log(`Published UI stylesheet: dist/kneesense-markers.css`);
