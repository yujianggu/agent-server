import { fileURLToPath } from 'node:url'
import { conversationIdFromPath } from '@agent-server/protocol'
import { createInstrumenter } from 'istanbul-lib-instrument'
import { defineConfig, normalizePath, type Plugin } from 'vite'

function browserCoverage(): Plugin {
  const src = normalizePath(fileURLToPath(new URL('./src/', import.meta.url)))
  const instrument = createInstrumenter({
    esModules: true,
    produceSourceMap: true,
    coverageGlobalScope: 'globalThis',
    coverageGlobalScopeFunc: false,
  })
  return {
    name: 'agent-browser-coverage',
    apply: 'build',
    enforce: 'post',
    transform(code, id) {
      if (!normalizePath(id).startsWith(src) || !/\.tsx?$/.test(id)) return
      // The Instrumenter declarations still type source-map version as a string.
      const sourceMap = this.getCombinedSourcemap() as unknown as Parameters<typeof instrument.instrumentSync>[2]
      const instrumented = instrument.instrumentSync(code, id, sourceMap)
      return { code: instrumented, map: JSON.stringify(instrument.lastSourceMap()) }
    },
  }
}

export default defineConfig({
  plugins: [
    {
      name: 'conversation-page-routes',
      configureServer({ middlewares }) {
        middlewares.use('/c', (request, response, next) => {
          if (conversationIdFromPath('/c' + request.url)) return next()
          response.writeHead(404).end('Not Found')
        })
      },
    },
    ...(process.env.AGENT_E2E_COVERAGE_DIR ? [browserCoverage()] : []),
  ],
  build: { outDir: process.env.AGENT_WEB_ROOT, emptyOutDir: process.env.AGENT_WEB_ROOT ? false : undefined },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    headers: { 'X-Frame-Options': 'DENY' },
    proxy: {
      '/api': { target: process.env.AGENT_API_TARGET ?? 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
})
