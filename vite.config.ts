/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { join } from 'path';

/**
 * Inject the real precache list (built JS/CSS assets + shell) and a
 * content-hash cache version into dist/sw.js, so the first visit
 * already caches everything the offline shell needs and every
 * deploy invalidates the old cache automatically.
 */
function pwaPrecachePlugin() {
  return {
    name: 'luke-pwa-precache',
    apply: 'build' as const,
    closeBundle() {
      const dist = join(process.cwd(), 'dist');
      const swPath = join(dist, 'sw.js');
      if (!existsSync(swPath)) return;
      const assetsDir = join(dist, 'assets');
      const assets = existsSync(assetsDir)
        ? readdirSync(assetsDir).map((f) => `/assets/${f}`)
        : [];
      const precache = [
        '/', '/index.html', '/offline.html', '/offline.js',
        '/manifest.webmanifest', '/theme-init.js', '/favicon.ico', '/favicon.svg',
        '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png',
        '/icons/apple-touch-icon.png',
        ...assets,
      ];
      const hash = createHash('sha256');
      for (const entry of precache) {
        const file = join(dist, entry === '/' ? 'index.html' : entry.slice(1));
        if (existsSync(file)) hash.update(readFileSync(file));
        hash.update(entry);
      }
      const version = hash.digest('hex').slice(0, 12);
      const sw = readFileSync(swPath, 'utf8')
        .replace('__LUKE_VERSION__', version)
        .replace("'__LUKE_PRECACHE__'", JSON.stringify(JSON.stringify(precache)));
      writeFileSync(swPath, sw);
    },
  };
}

// Telegram/GramJS runs server-side only (api/storage/*). The browser bundle
// contains no bot tokens and no MTProto client.
export default defineConfig({
  plugins: [react(), tailwindcss(), pwaPrecachePlugin()],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react-vendor';
          if (id.includes('@supabase')) return 'supabase-vendor';
          if (id.includes('@radix-ui')) return 'radix-vendor';
          if (id.includes('pdfjs-dist')) return 'pdf-vendor';
          return undefined;
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html'],
      include: ['src/lib/**', 'src/components/**'],
      exclude: ['src/test/**'],
    },
  },
} as any);
