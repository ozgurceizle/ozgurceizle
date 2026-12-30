import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';
import solid from 'vite-plugin-solid';
import {version} from './package.json';

// Keep a separate instance of shared stores for TV. Only the snapshot
// readers are needed there. Desktop imports retain the real React hooks.
const tvSource = /web\/src\/tvapp\//;

// Tauri expects a fixed dev port and serves the built `dist/` in release.
export default defineConfig({
  root: 'web',
  base: process.env.VITE_BASE || '/',
  define: {__TV_VERSION__: JSON.stringify(version)},
  plugins: [
    {
      name: 'tv-store-snapshots',
      enforce: 'pre',
      generateBundle(_, bundle) {
        const visited = new Set<string>();
        const visit = (file: string) => {
          if (visited.has(file)) return;
          visited.add(file);
          const chunk = bundle[file];
          if (chunk?.type !== 'chunk') return;
          for (const id of chunk.moduleIds) {
            if (/\/(?:react|react-dom|@astryxdesign|hls\.js)\/|\/web\/src\/App\.tsx/.test(id))
              this.error('TV statik bağımlılığı: ' + id);
          }
          chunk.imports.forEach(visit);
        };
        for (const chunk of Object.values(bundle)) {
          if (chunk.type === 'chunk' && (chunk.isEntry ||
            chunk.moduleIds.some(id => /\/tvapp\/(boot|App)\.tsx$/.test(id)))) visit(chunk.fileName);
        }
      },
      async resolveId(source, importer) {
        if (!importer || !(tvSource.test(importer) || importer.endsWith('?tvstore'))) return;
        if (source === 'react') return this.resolve('/src/tvapp/data/snapshot.ts', importer, {skipSelf: true});
        if (!source.startsWith('.')) return;
        const resolved = await this.resolve(source, importer, {skipSelf: true});
        if (resolved && /\/web\/src\/.*\.ts$/.test(resolved.id) && !tvSource.test(resolved.id))
          return resolved.id + '?tvstore';
      },
    },
    react({exclude: tvSource}),
    solid({include: tvSource}),
  ],
  clearScreen: false,
  server: {port: 1420, strictPort: true, host: '127.0.0.1'},
  build: {
    manifest: true,
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        // React ve avatarlar kendi parçalarında (`@phosphor-icons/react` React sayılmaz:
        // yoksa bütün pencerelerin ikonları açılışta iner). Astryx ve ikonlar zorla tek parçaya
        // toplanmaz: her ekran yalnızca kullandığı bileşenleri indirir (web sürümünde
        // ilk açılış ~550 KB → ~380 KB gzip).
        manualChunks(id: string) {
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('@dicebear')) return 'avatars';
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react';
          return undefined;
        },
      },
    },
  },
});
