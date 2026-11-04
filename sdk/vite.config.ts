import { fileURLToPath } from 'node:url'
import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url))
const pkg = JSON.parse(readFileSync(here('./package.json'), 'utf8'))

// One IIFE file, dist/sdk.js, global `RemoteWebviewDebugger`. The agent engine
// lives in the chobitsu fork (packages/chobitsu/src/wdmcp/rwd) and is bundled
// from source; its third-party imports resolve to this package's node_modules
// so `npm ci` here is all a build needs.
export default defineConfig({
  define: {
    __RWD_VERSION__: JSON.stringify(pkg.version),
  },
  resolve: {
    alias: [
      { find: '@chobitsu', replacement: here('../packages/chobitsu/src') },
      { find: 'licia', replacement: here('./node_modules/licia') },
      { find: 'modern-screenshot', replacement: here('./node_modules/modern-screenshot') },
      { find: 'axios', replacement: here('./src/stubs/axios.ts') },
      // The full chobitsu (DevTools sessions, docs/protocol.md §13): no
      // polyfills, and screencast frames drawn with modern-screenshot.
      { find: /^core-js\/.*/, replacement: here('./src/stubs/empty.ts') },
      { find: 'html2canvas', replacement: here('./src/stubs/html2canvas.ts') },
      { find: /^luna-dom-highlighter$/, replacement: here('./src/stubs/domHighlighter.ts') },
    ],
  },
  plugins: [
    {
      // Overlay.ts does require('luna-dom-highlighter/luna-dom-highlighter.css')
      // and expects CSS text; the stand-in highlighter styles itself.
      name: 'rwd-highlighter-css',
      enforce: 'pre',
      resolveId(source) {
        return source.endsWith('luna-dom-highlighter.css') ? '\0rwd-highlighter-css' : null
      },
      load(id) {
        return id === '\0rwd-highlighter-css' ? 'module.exports = ""' : null
      },
    },
  ],
  build: {
    target: 'es2017',
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    reportCompressedSize: true,
    lib: {
      entry: here('./src/index.ts'),
      name: 'RemoteWebviewDebugger',
      formats: ['iife'],
      fileName: () => 'sdk.js',
    },
    rolldownOptions: {
      // licia is CommonJS, one function per file; unused helpers pulled in by
      // chobitsu's DevTools-only code can go.
      treeshake: {
        moduleSideEffects: (id: string) => !/[\\/]licia[\\/]/.test(id) || /[\\/]licia[\\/]uncaught\.js$/.test(id),
      },
      output: {
        banner: `/*! remote-webview-debugger sdk v${pkg.version} | includes chobitsu (MIT), Playwright (Apache-2.0), licia (MIT), modern-screenshot (MIT) */`,
        // Loaded twice (two script tags)? Keep the first instance: hooks and UI
        // must not be installed again.
        intro:
          'if (typeof window !== "undefined" && window.RemoteWebviewDebugger && window.RemoteWebviewDebugger.version) return window.RemoteWebviewDebugger;',
      },
    },
  },
})
