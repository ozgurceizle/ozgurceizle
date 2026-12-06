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
        // React ve avatarlar kendi parçalarında. Astryx ve ikonlar zorla tek parçaya
        // toplanmaz: her ekran yalnızca kullandığı bileşenleri indirir (web sürümünde
        // ilk açılış ~550 KB → ~380 KB gzip).
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@dicebear')) return 'avatars';
          if (id.includes('/react-dom/') || id.includes('/react/') || id.includes('/scheduler/')) return 'react';
          return undefined;
        },
      },
    },
  },
});
