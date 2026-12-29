import type { HttpServer } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import { createRelayRuntime, RELAY_PATH } from './server/relay.ts'

function relayPlugin(): Plugin {
  const runtime = createRelayRuntime()

  const attach = (httpServer: HttpServer | null) => {
    if (!httpServer) return
    httpServer.on('upgrade', (request, socket, head) => {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
      if (pathname !== RELAY_PATH) return
      runtime.handleUpgrade(request, socket, head)
    })
  }

  const attachHttp = (middlewares: { use: (handler: (request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse, next: () => void) => void) => void }) => {
    middlewares.use((request, response, next) => {
      const pathname = new URL(request.url ?? '/', 'http://localhost').pathname
      if (pathname !== RELAY_PATH) {
        next()
        return
      }
      runtime.handleHttp(request, response)
    })
  }

  return {
    name: 'nihil-relay',
    configureServer(server) {
      attachHttp(server.middlewares)
      attach(server.httpServer)
    },
    configurePreviewServer(server) {
      attachHttp(server.middlewares)
      attach(server.httpServer)
    },
    closeBundle() {
      runtime.close()
    },
  }
}

export default defineConfig({
  plugins: [vue(), tailwindcss(), relayPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    port: 3003,
    strictPort: true,
  },
  preview: {
    port: 3003,
    strictPort: true,
  },
})
