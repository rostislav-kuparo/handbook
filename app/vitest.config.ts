import { defineConfig } from 'vitest/config';

// Tests run apart from the app's Vite config (no React plugin needed): a DOM
// stand-in (happy-dom) for the modules that touch window/document at load.
export default defineConfig({
  test: {
    environment: 'happy-dom',
    include: ['tests/**/*.test.ts'],
  },
});
