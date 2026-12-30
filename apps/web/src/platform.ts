const DEFAULT_TAURI_RELAY_ENDPOINT = 'https://nihil.vercel.app/api/relay'

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false
  const candidate = window as unknown as Record<string, unknown>
  return '__TAURI_INTERNALS__' in candidate || '__TAURI__' in candidate
}

export function resolveRelayEndpoint(): string {
  const configured = import.meta.env.VITE_RELAY_ENDPOINT
  if (typeof configured === 'string' && configured.trim()) return configured.trim()
  if (!isTauriRuntime()) return '/api/relay'
  return import.meta.env.DEV ? '/api/relay' : DEFAULT_TAURI_RELAY_ENDPOINT
}
