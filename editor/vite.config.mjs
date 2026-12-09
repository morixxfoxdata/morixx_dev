import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 99999,
    rollupOptions: { input: { main: 'index.html', preview: 'preview.html' } },
  },
  worker: { format: 'es' },
  resolve: {
    // プレビューの変換パイプラインはブログと同じ node_modules（同じ package-lock）から読む。Worker には document がないので DOM 非依存の入口を使う
    alias: { 'decode-named-character-reference': fileURLToPath(new URL('../node_modules/decode-named-character-reference/index.js', import.meta.url)) },
  },
  server: { port: 5173, strictPort: true, fs: { allow: ['..'] } },
});
