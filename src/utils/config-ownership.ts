import { createHash } from 'node:crypto'

export const ZCF_API_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
])

export function hashConfigValue(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function createConfigValueHashes(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key, value]) => ZCF_API_ENV_KEYS.has(key) && typeof value === 'string')
      .map(([key, value]) => [key, hashConfigValue(value as string)]),
  )
}
