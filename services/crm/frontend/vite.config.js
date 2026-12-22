import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Writes name.br and name.gz next to every script / style in assets/: the dashboard API serves those to
// browsers that accept them (apps/api/src/routes/crm.ts), so the screens travel ~4x smaller. Compressed
// once here at build time, at the highest settings, instead of on every request.
function precompress() {
  let outDir = 'dist'
  return {
    name: 'crm-precompress',
    apply: 'build',
    configResolved(config) { outDir = path.resolve(config.root, config.build.outDir) },
    closeBundle() {
      const dir = path.join(outDir, 'assets')
      if (!fs.existsSync(dir)) return
      for (const name of fs.readdirSync(dir)) {
        if (!/\.(js|css|svg)$/.test(name)) continue
        const file = path.join(dir, name)
        const buf = fs.readFileSync(file)
        if (buf.length < 1024) continue
        fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(buf, {
          params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length },
        }))
        fs.writeFileSync(`${file}.gz`, zlib.gzipSync(buf, { level: 9 }))
      }
    },
  }
}

// Libraries in a few long-lived files of their own: a CRM update then re-downloads only the CRM's code,
// and the chart library (the largest part) loads only when a chart is on screen.
const CHUNKS = [
  ['charts', /[\\/]node_modules[\\/](recharts|victory-vendor|d3-[^\\/]+|internmap|decimal\.js-light|eventemitter3|@reduxjs|redux|redux-thunk|immer|reselect|react-redux|es-toolkit|tiny-invariant)[\\/]/],
  ['react', /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom|use-sync-external-store|cookie|set-cookie-parser)[\\/]/],
  ['ui', /[\\/]node_modules[\\/](@radix-ui|@floating-ui|@dnd-kit|lucide-react|react-remove-scroll[^\\/]*|aria-hidden|react-style-singleton|use-callback-ref|use-sidecar|detect-node-es|get-nonce|tslib)[\\/]/],
  ['vendor', /[\\/]node_modules[\\/]/],
]

// Built for the Niveshaay dashboard: served at /crm-app/ by its API (apps/api/src/routes/crm.ts),
// which also forwards /crm-app/api/* to the CRM backend after its own login and CRM section check.
export default defineConfig({
  base: '/crm-app/',
  plugins: [react(), precompress()],
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        manualChunks(id) {
          for (const [name, re] of CHUNKS) if (re.test(id)) return name
          return undefined
        },
      },
    },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': {
        target: 'http://localhost:5003',
        changeOrigin: true,
      },
    },
  },
})
