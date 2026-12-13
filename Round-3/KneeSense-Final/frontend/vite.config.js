import { defineConfig } from 'vite';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': { target: process.env.KNEESENSE_API || 'http://127.0.0.1:8765' } },
  },
});
