import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The remote collaboration pages are a separate build ("--mode remote") into the same folder.
// Sharing chunks would change the order in which the workbench loads its stylesheets.
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3888', '/uploads': 'http://127.0.0.1:3888', '/ws': { target: 'ws://127.0.0.1:3888', ws: true } } },
  build: mode === 'remote'
    ? { outDir: 'dist', emptyOutDir: false, copyPublicDir: false, assetsInlineLimit: 0, rollupOptions: { input: ['remote.html', 'remote-engine.html', 'remote-slot.html'] } }
    : { outDir: 'dist' },
}));
