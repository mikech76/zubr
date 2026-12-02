import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: '/zubr/',
  build: {
    outDir: 'dist',
    assetsInlineLimit: 4096,
    sourcemap: false,
  },
  test: {
    environment: 'node',
  },
});
