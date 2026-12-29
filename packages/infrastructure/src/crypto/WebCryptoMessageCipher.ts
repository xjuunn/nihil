import {
  parseChatControlMessage,
  parseChatPayload,
  type ChatControlMessage,
  type ChatPayload,
  type CipherContext,
  type MessageCipher,
} from '@nihil/domain'
import { fromBase64Url, toBase64Url } from './base64url'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const IV_LENGTH = 12
const KEY_INFO = encoder.encode('nihil/chat/aes-gcm/v1')
const CONTROL_AAD_SUFFIX = '\0control'
const KEY_CACHE_LIMIT = 32

export class WebCryptoMessageCipher implements MessageCipher {
  private readonly keys = new Map<string, Promise<CryptoKey>>()

  encrypt(payload: ChatPayload, context: CipherContext): Promise<string> {
    return this.encryptValue(payload, context, context.roomId)
  }

  async decrypt(serialized: string, context: CipherContext): Promise<ChatPayload | null> {
    const value = await this.decryptValue(serialized, context, context.roomId)
    return value === null ? null : parseChatPayload(value)
  }

  encryptControl(message: ChatControlMessage, context: CipherContext): Promise<string> {
    return this.encryptValue(message, context, controlAad(context))
  }

  async decryptControl(
    serialized: string,
    context: CipherContext,
  ): Promise<ChatControlMessage | null> {
    const value = await this.decryptValue(serialized, context, controlAad(context))
    return value === null ? null : parseChatControlMessage(value)
  }

  private async encryptValue(
    value: unknown,
    context: CipherContext,
    additionalData: string,
  ): Promise<string> {
    const key = await this.getKey(context)
    const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH))
    const plaintext = encoder.encode(JSON.stringify(value))
    const ciphertext = await crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: encoder.encode(additionalData),
      },
      key,
      plaintext,
    )

    return `${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ciphertext))}`
  }

  private async decryptValue(
    serialized: string,
    context: CipherContext,
    additionalData: string,
  ): Promise<unknown> {
    const separator = serialized.indexOf('.')
    if (separator <= 0 || separator === serialized.length - 1) return null

    const iv = fromBase64Url(serialized.slice(0, separator))
    const ciphertext = fromBase64Url(serialized.slice(separator + 1))
    if (!iv || !ciphertext || iv.length !== IV_LENGTH) return null

    try {
      const key = await this.getKey(context)
      const plaintext = await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: encoder.encode(additionalData),
        },
        key,
        ciphertext,
      )
      return JSON.parse(decoder.decode(plaintext)) as unknown
    } catch {
      return null
    }
  }

  private getKey(context: CipherContext): Promise<CryptoKey> {
    const cacheKey = `${context.roomId}\0${context.password ?? ''}`
    const cached = this.keys.get(cacheKey)
    if (cached) return cached

    const derived = this.deriveKey(context)
    this.keys.set(cacheKey, derived)
    derived.catch(() => {
      if (this.keys.get(cacheKey) === derived) this.keys.delete(cacheKey)
    })

    if (this.keys.size > KEY_CACHE_LIMIT) {
      const oldest = this.keys.keys().next().value
      if (oldest !== undefined) this.keys.delete(oldest)
    }

    return derived
  }

  private async deriveKey(context: CipherContext): Promise<CryptoKey> {
    const material = encoder.encode(`${context.roomId}\0${context.password ?? ''}`)
    const baseKey = await crypto.subtle.importKey('raw', material, 'HKDF', false, ['deriveKey'])

    return crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: encoder.encode('nihil/chat/v1'),
        info: KEY_INFO,
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
  }
}

function controlAad(context: CipherContext): string {
  return `${context.roomId}${CONTROL_AAD_SUFFIX}`
}
