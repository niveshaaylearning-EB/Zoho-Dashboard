import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Writes name.br and name.gz next to every script / style in assets/: the dashboard API serves those to
// browsers that accept them (apps/api/src/routes/business.ts), so the screens travel ~4x smaller.
// Compressed once here at build time, at the highest settings, instead of on every request.
function precompress() {
  let outDir = 'dist'
  return {
    name: 'business-precompress',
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

// Libraries in a few long-lived files of their own: an update to the screens then re-downloads only
// their own code, and the chart library (the largest part) is fetched in parallel with it.
const CHUNKS = [
  ['charts', /[\\/]node_modules[\\/](recharts|recharts-scale|victory-vendor|d3-[^\\/]+|internmap|decimal\.js-light|eventemitter3|lodash|react-smooth|fast-equals|tiny-invariant|clsx|prop-types|react-is)[\\/]/],
  ['react', /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/],
  ['ui', /[\\/]node_modules[\\/](@dnd-kit|lucide-react|react-window|memoize-one|date-fns|tslib)[\\/]/],
  ['vendor', /[\\/]node_modules[\\/]/],
]

// Built for the Niveshaay dashboard: served at /business-app/ by its API (apps/api/src/routes/business.ts),
// which also forwards /business-app/api/* to the Business analysis engine after its own login and
// section check. The dataset and all calculations run in a module worker (src/engine/worker.js).
export default defineConfig({
  base: '/business-app/',
  plugins: [react(), precompress()],
  worker: { format: 'es' },
  build: {
    target: 'es2020',
    chunkSizeWarningLimit: 2000,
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
    host: true,
    port: 5190,
    strictPort: true,
  },
})
