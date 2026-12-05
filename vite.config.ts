/**
 * @created 2026-11-03
 * @description 构建桌面设置页与自定义 API 聊天页面
 * @author yunhungo
 */
import { readFileSync } from 'node:fs';
import { fileCardStyles } from './scripts/file-card-styles.mjs';
import { sourceAlias } from './scripts/source-alias.mjs';
import { defineConfig } from 'vite';
// @ts-expect-error type error without @types/node package
import process from 'node:process';
const chatAssets = [
  ['icons.svg', 'extension/icons.svg'],
  ['icons/32.png', 'src-tauri/icons/32x32.png'],
];
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  resolve: { alias: sourceAlias },
  plugins: [{
    name: 'desktop-chat-assets',
    resolveId(id) { if (id === 'virtual:file-card.css') return '\0' + id; },
    load(id) { if (id === '\0virtual:file-card.css') return fileCardStyles; },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const asset = chatAssets.find(([name]) => request.url?.split('?')[0] === '/' + name);
        if (!asset) return next();
        response.setHeader('Content-Type', asset[0].endsWith('.svg') ? 'image/svg+xml' : 'image/png');
        response.end(readFileSync(asset[1]));
      });
    },
    generateBundle() {
      for (const [fileName, path] of chatAssets) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(path) });
      }
    },
  }],
  build: {
    rolldownOptions: { input: { settings: 'index.html', workspace: 'workspace.html', windowControls: 'window-controls.html' } },
  },
  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: 'ws',
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ['**/src-tauri/**'],
    },
  },
}));
