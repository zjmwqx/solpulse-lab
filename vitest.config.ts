import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      include: ['shared/quant/**/*.ts'],
      reporter: ['text', 'html'],
    },
  },
});
