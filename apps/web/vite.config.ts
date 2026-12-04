import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { sonnerStyles } from './build/sonner-styles.js';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  plugins: [sonnerStyles(), react()],
  envDir: false,
  build: {
    sourcemap: false,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL('index.html', import.meta.url)),
        sandbox: fileURLToPath(new URL('sandbox.html', import.meta.url)),
      },
    },
  },
});
