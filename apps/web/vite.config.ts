import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

const appVersion = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string })
  .version;

export default defineConfig({
  define: { __AVYL_APP_VERSION__: JSON.stringify(appVersion) },
  build: { outDir: process.env.VITE_AVYL_E2E === 'true' ? 'dist-e2e' : 'dist' },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png'],
      manifest: {
        name: 'AVYL Remote Shop Control',
        short_name: 'Shop Control',
        description: 'Remote Shop Control System application shell',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f4f5f2',
        theme_color: '#173b35',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: '/icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        // webp: the LUNA background image must also be available on an offline cold start.
        globPatterns: ['**/*.{js,css,html,png,svg,webp,woff2}'],
        cacheId: 'avyl-shop-shell-v1',
        cleanupOutdatedCaches: false,
        clientsClaim: false,
        skipWaiting: false,
        runtimeCaching: [],
      },
      devOptions: { enabled: false },
    }),
  ],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
