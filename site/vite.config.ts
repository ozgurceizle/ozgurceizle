import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import {fileURLToPath} from 'node:url';

// The landing page, published to GitHub Pages at /ozgurceizle/.
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  base: '/ozgurceizle/',
  plugins: [react()],
  server: {port: 1430, strictPort: true, host: '127.0.0.1'},
  build: {outDir: 'dist', emptyOutDir: true, target: 'es2022', rollupOptions: {input: ['index.html', 'yasal.html'].map(f => fileURLToPath(new URL(f, import.meta.url)))}},
});
