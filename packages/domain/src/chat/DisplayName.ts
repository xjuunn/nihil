export const MAX_DISPLAY_NAME_LENGTH = 64

const DEFAULT_NAME_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const DEFAULT_NAME_LENGTH = 4

export function normalizeDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null

  const displayName = value.trim()
  if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) return null
  return displayName
}

export function createDefaultDisplayName(seed: string): string {
  let hash = 0x811c9dc5

  for (let index = 0; index < seed.length; index += 1) {
    hash ^= seed.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }

  let value = hash >>> 0
  let name = ''

  for (let index = 0; index < DEFAULT_NAME_LENGTH; index += 1) {
    name += DEFAULT_NAME_ALPHABET[value % DEFAULT_NAME_ALPHABET.length]
    value = Math.floor(value / DEFAULT_NAME_ALPHABET.length)
  }

  return name
}
