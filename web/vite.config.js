import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const API = 'http://localhost:5179';

export default defineConfig({
  root,
  plugins: [react(), tailwindcss()],
  build: { outDir: path.join(root, 'dist'), emptyOutDir: true },
  server: {
    port: 5173,
    // Windows-side edits under /mnt/c never raise inotify events inside WSL.
    watch: { usePolling: true, interval: 300 },
    proxy: {
      '/api': {
        target: API,
        changeOrigin: true,
        // The API only accepts writes whose Origin is its own.
        configure: (proxy) => proxy.on('proxyReq', (req) => req.getHeader('origin') && req.setHeader('origin', API)),
      },
    },
  },
});
