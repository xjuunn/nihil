export const BURN_AFTER_READ_OPTIONS_MS = [5_000, 10_000, 15_000, 20_000, 100_000] as const
export const MAX_MESSAGES_OPTIONS = [3, 5, 10, 20, 100] as const

export type BurnAfterReadMs = (typeof BURN_AFTER_READ_OPTIONS_MS)[number]
export type MaxMessages = (typeof MAX_MESSAGES_OPTIONS)[number]

export interface RoomSettings {
  readonly burnAfterReadMs?: BurnAfterReadMs
  readonly maxMessages?: MaxMessages
}

export interface RoomSettingsUpdate {
  readonly settings: RoomSettings
  readonly version: number
  readonly updatedBy?: string
  readonly silent?: boolean
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {}

export function parseRoomSettings(value: unknown): RoomSettings | null {
  if (!isRecord(value)) return null

  const burnAfterReadMs = parseOptionalOption(value.burnAfterReadMs, BURN_AFTER_READ_OPTIONS_MS)
  if (burnAfterReadMs === null) return null

  const maxMessages = parseOptionalOption(value.maxMessages, MAX_MESSAGES_OPTIONS)
  if (maxMessages === null) return null

  return {
    ...(burnAfterReadMs !== undefined ? { burnAfterReadMs } : {}),
    ...(maxMessages !== undefined ? { maxMessages } : {}),
  }
}

export function parseRoomSettingsUpdate(value: unknown): RoomSettingsUpdate | null {
  if (!isRecord(value)) return null

  const settings = parseRoomSettings(value.settings)
  if (!settings) return null

  const version = value.version
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 0) return null

  const updatedBy = parseUpdatedBy(value.updatedBy)
  const silent = value.silent === true

  return {
    settings,
    version,
    ...(updatedBy !== undefined ? { updatedBy } : {}),
    ...(silent ? { silent: true } : {}),
  }
}

function parseOptionalOption<T extends number>(
  value: unknown,
  options: readonly T[],
): T | undefined | null {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return options.includes(value as T) ? (value as T) : null
}

function parseUpdatedBy(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 128) return undefined
  return trimmed
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
