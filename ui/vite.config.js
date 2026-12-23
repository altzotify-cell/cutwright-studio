import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// Served by server.js at /studio/ . The built files in dist/ ship in the zip, so the user never runs npm for the UI.
export default defineConfig({
  base: '/studio/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3333', '/media': 'http://localhost:3333' } },
});
