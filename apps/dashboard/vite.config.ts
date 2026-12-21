import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** The merchant API and sign-in come from the API through this server, so cookies stay first-party. */
const api = process.env.DASHBOARD_API_URL ?? 'http://127.0.0.1:8787';
const port = Number(process.env.DASHBOARD_PORT ?? 5174);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: { '/api/auth': api, '/v1/merchant': api },
  },
  preview: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    proxy: { '/api/auth': api, '/v1/merchant': api },
  },
});
