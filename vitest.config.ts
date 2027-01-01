import solid from 'vite-plugin-solid';
import {defineConfig} from 'vitest/config';

// Arayüzün mantık dosyaları için birim testleri: `npm test`.
export default defineConfig({
  root: 'web',
  // TV ekranları Solid ile yazılmıştır; yalnız onlar çevrilir.
  plugins: [solid({include: /web\/src\/tvapp\/.*\.tsx$/})],
  esbuild: {jsx: 'automatic'},
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', '../site/src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/testSetup.ts'],
    restoreMocks: true,
  },
});
