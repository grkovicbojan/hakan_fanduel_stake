import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// The portal enforces permissions for APIs, the push worker and private downloads.
const gateway = 'http://127.0.0.1:' + (process.env.PORT || 4100);
const proxy = { '^/(api|fanduel-api|fanduel/extension-pack|fanduel/tipico/phase-2-push[.]js)([/?]|$)': gateway };
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1', port: 5173, proxy,
    fs: { allow: ['.', fileURLToPath(new URL('../shared/', import.meta.url)),
      fileURLToPath(new URL('../extensions/fanduel/player-finder.js', import.meta.url))] }
  },
  preview: { proxy },
});
