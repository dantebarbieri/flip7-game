/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

/** Where the app lives on its host, everywhere: the game's ID. */
const BASE = '/flip7/';

/** The game server, which never sees that part of the address. */
const proxy = { [`${BASE}api`]: { target: 'http://127.0.0.1:3102', ws: true, rewrite: (path: string) => path.slice(BASE.length - 1) } };

export default defineConfig({
  base: BASE,
  plugins: [
    react(),
    tailwindcss(),
    {
      // Sites that show a preview want the picture's whole address.
      name: 'public-url',
      transformIndexHtml: (html) => html.replaceAll('%PUBLIC_URL%', (process.env.PUBLIC_URL || BASE).replace(/\/$/, '')),
    },
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Flip 7',
        short_name: 'Flip 7',
        description: 'An unofficial, fan-made way to play Flip 7 in your browser, with bots and a simulator.',
        id: BASE,
        lang: 'en',
        categories: ['games'],
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        theme_color: '#1b1730',
        background_color: '#f3ead9',
        icons: [
          { src: `${BASE}icon-192.png`, sizes: '192x192', type: 'image/png' },
          { src: `${BASE}icon-512.png`, sizes: '512x512', type: 'image/png' },
          { src: `${BASE}icon-maskable-512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: `${BASE}favicon.svg`, sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,wasm,png,svg,woff2}'],
        globIgnores: ['social.png'],
        // The other games on this host have caches too.
        cacheId: 'flip7',
        navigateFallback: `${BASE}index.html`,
        // A party link has to work on the day it is sent, so it always gets the latest app.
        // So does a shared replay, which is not to be kept on the device either.
        navigateFallbackDenylist: [new RegExp(`^${BASE}(api|party|shared)/`)],
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 5184,
    strictPort: true,
    proxy,
  },
  preview: {
    port: 5184,
    strictPort: true,
    proxy,
  },
  build: {
    target: 'esnext',
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/setup-tests.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    css: false,
    // Vitest does not take it from `base`.
    env: { BASE_URL: BASE },
  },
});
