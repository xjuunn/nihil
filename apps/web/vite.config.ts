import { fileURLToPath, URL } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import {
  createMemoryRelayStore,
  createRelayHandler,
  createRelayMiddleware,
} from './server/relay.ts'

function relayPlugin(): Plugin {
  const handler = createRelayHandler(createMemoryRelayStore())

  return {
    name: 'nihil-relay',
    configureServer(server) {
      server.middlewares.use(createRelayMiddleware(handler))
    },
    configurePreviewServer(server) {
      server.middlewares.use(createRelayMiddleware(handler))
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
