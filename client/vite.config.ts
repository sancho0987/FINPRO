import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // OAuth uses APP_URL as its callback origin. Failing explicitly is safer
    // than silently switching to 5174 and making the redirect URL invalid.
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        // Conserva Host/Origin del navegador para que el guard CSRF del backend
        // pueda comprobarlos como misma procedencia durante el desarrollo.
        changeOrigin: false,
      },
    },
  },
  build: { outDir: 'dist', emptyOutDir: true },
});
