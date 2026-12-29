import { createDefaultDisplayName, MAX_DISPLAY_NAME_LENGTH } from '@nihil/domain'

export interface SessionIdentity {
  readonly clientId: string
  readonly displayName: string
}

const STORAGE_KEY = 'nihil:session-identity:v1'
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/

export function loadOrCreateSessionIdentity(storage?: Storage | null): SessionIdentity {
  const target = storage === undefined ? getSessionStorage() : storage
  const existing = readSessionIdentity(target)
  if (existing) return existing

  const clientId = crypto.randomUUID()
  const identity: SessionIdentity = {
    clientId,
    displayName: createDefaultDisplayName(clientId),
  }
  writeSessionIdentity(target, identity)
  return identity
}

function getSessionStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function readSessionIdentity(storage: Storage | null): SessionIdentity | null {
  if (!storage) return null

  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return null

    const value: unknown = JSON.parse(raw)
    if (!isRecord(value)) return null

    const clientId = typeof value.clientId === 'string' ? value.clientId : ''
    const displayName = typeof value.displayName === 'string' ? value.displayName.trim() : ''
    if (!CLIENT_ID_PATTERN.test(clientId)) return null
    if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) return null

    return { clientId, displayName }
  } catch {
    return null
  }
}

function writeSessionIdentity(storage: Storage | null, identity: SessionIdentity): void {
  if (!storage) return

  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(identity))
  } catch {
    // Storage can be unavailable in private or restricted browsing contexts.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
