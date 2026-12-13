import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  // The Rust cores are shared with the old version: built once into crates/*/pkg.
  server: { fs: { allow: ['..'] } },
  worker: { format: 'es' },
  build: { target: 'chrome140', outDir: 'dist', emptyOutDir: true },
});
