import { defineConfig } from 'vite';

// Dev: Vite serves the frontend with HMR on :5173 and proxies room sockets (/ws/<ROOM>)
// and /health to the Node game server (`npm run dev:server`) on :8787.
// Prod: `vite build` → dist/, served by that same Node server (server/index.ts).
export default defineConfig({
  server: {
    host: true,
    proxy: {
      '/ws': { target: 'http://localhost:8787', ws: true },
      '/health': { target: 'http://localhost:8787' },
    },
  },
  build: { chunkSizeWarningLimit: 800 },
});
