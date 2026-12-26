import {defineConfig} from 'vitest/config';

// Arayüzün mantık dosyaları için birim testleri: `npm test`.
export default defineConfig({
  root: 'web',
  esbuild: {jsx: 'automatic'},
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}', '../site/src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/testSetup.ts'],
    restoreMocks: true,
  },
});
