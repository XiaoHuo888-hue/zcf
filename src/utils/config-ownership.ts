// Usage: Hash sensitive configuration values without storing plaintext.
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

const ZCF_SYSTEM_PROMPT_MARKER = /^<!--\s*ZCF managed system prompt:\s*([a-f0-9]{64})\s*-->\r?\n?/i

export function markZcfSystemPrompt(content: string): string {
  const normalizedContent = content.replace(/\r\n?/g, '\n').replace(ZCF_SYSTEM_PROMPT_MARKER, '')
  return `<!-- ZCF managed system prompt: ${hashConfigValue(normalizedContent)} -->\n${normalizedContent}`
}

export function getZcfSystemPromptContent(content: string): { body: string, hash: string } | null {
  const marker = ZCF_SYSTEM_PROMPT_MARKER.exec(content)
  if (!marker)
    return null

  return {
    body: content.slice(marker[0].length).replace(/\r\n?/g, '\n'),
    hash: marker[1].toLowerCase(),
  }
}

export function isZcfSystemPromptContent(content: string): boolean {
  const ownership = getZcfSystemPromptContent(content)
  return ownership !== null && ownership.hash === hashConfigValue(ownership.body)
}

export function createConfigValueHashes(values: Record<string, unknown>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([key, value]) => ZCF_API_ENV_KEYS.has(key) && typeof value === 'string')
      .map(([key, value]) => [key, hashConfigValue(value as string)]),
  )
}
