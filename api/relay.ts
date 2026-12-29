import { createRelayHandler } from '../apps/web/server/relay.js'

const handler = createRelayHandler()

export default {
  fetch(request: Request): Promise<Response> {
    return handler.fetch(request)
  },
}
