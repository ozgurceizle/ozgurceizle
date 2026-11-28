import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// Tauri expects a fixed dev port and serves the built `dist/` in release.
export default defineConfig({
  root: 'web',
  plugins: [react()],
  clearScreen: false,
  server: {port: 1420, strictPort: true, host: '127.0.0.1'},
  build: {outDir: '../dist', emptyOutDir: true, target: 'es2022'},
});
