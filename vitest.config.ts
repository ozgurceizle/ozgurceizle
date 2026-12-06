import {defineConfig} from 'vitest/config';

// Arayüzün mantık dosyaları için birim testleri: `npm test`.
export default defineConfig({
  root: 'web',
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts'],
    setupFiles: ['src/testSetup.ts'],
    restoreMocks: true,
  },
});
