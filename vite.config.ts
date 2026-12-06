import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

// Tauri expects a fixed dev port and serves the built `dist/` in release.
export default defineConfig({
  root: 'web',
  base: process.env.VITE_BASE || '/',
  plugins: [react()],
  clearScreen: false,
  server: {port: 1420, strictPort: true, host: '127.0.0.1'},
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        // Seyrek değişen büyük kütüphaneler kendi parçalarında: ana paket küçülür,
        // güncellemede yalnızca değişen parça yeniden indirilir.
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@dicebear')) return 'avatars';
          if (id.includes('@phosphor-icons')) return 'icons';
          if (id.includes('/react-dom/') || id.includes('/react/') || id.includes('/scheduler/')) return 'react';
          // Seçmeli görünümler (looks.ts) yalnızca seçilince insin: ortak parçaya girmezler.
          if (id.includes('@astryxdesign/theme-') && !id.includes('theme-neutral')) return undefined;
          if (id.includes('@astryxdesign') || id.includes('@stylexjs')) return 'astryx';
          return undefined;
        },
      },
    },
  },
});
