/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'path';

/** The game server, as nginx passes it on in production. */
const proxy = { '/api': { target: 'http://127.0.0.1:3102', ws: true } };

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      // Sites that show a preview want the picture's whole address.
      name: 'public-url',
      transformIndexHtml: (html) => html.replaceAll('%PUBLIC_URL%', (process.env.PUBLIC_URL ?? '').replace(/\/$/, '')),
    },
    VitePWA({
      registerType: 'prompt',
      includeAssets: ['favicon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Flip 7',
        short_name: 'Flip 7',
        description: 'An unofficial, fan-made way to play Flip 7 in your browser, with bots and a simulator.',
        id: '/',
        lang: 'en',
        categories: ['games'],
        start_url: '/',
        display: 'standalone',
        theme_color: '#1b1730',
        background_color: '#f3ead9',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,wasm,png,svg,woff2}'],
        globIgnores: ['social.png', 'worker-upgrade.js'],
        importScripts: ['/worker-upgrade.js'],
        navigateFallback: '/index.html',
        // A party link has to work on the day it is sent, so it always gets the latest app.
        navigateFallbackDenylist: [/^\/api/, /^\/party\//],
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
  },
});
