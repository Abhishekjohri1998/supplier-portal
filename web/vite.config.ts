import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:4000', ws: true } } },
  preview: { port: 8080, proxy: { '/api': { target: process.env.API_URL ?? 'http://127.0.0.1:4000', ws: true } } },
  build: { chunkSizeWarningLimit: 1200 }, // the 3D code is one large file, loaded only on pages that show a model
});
