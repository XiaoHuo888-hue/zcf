import { readFileSync } from 'node:fs'

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

export function readTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8')
  }
  catch {
    return null
  }
}

export function hasFrontmatterValue(content: string, key: string, value: string): boolean {
  if (!content.startsWith('---\n'))
    return false
  const frontmatterEnd = content.indexOf('\n---', 4)
  if (frontmatterEnd < 0)
    return false
  const frontmatter = content.slice(4, frontmatterEnd)

  return new RegExp(`^[ \t]*${escapeRegExp(key)}:[ \t]*['"]?${escapeRegExp(value)}['"]?[ \t]*$`, 'im').test(frontmatter)
}

export function isZcfOutputStyleContent(styleName: string, content: string): boolean {
  const outputStyleSectionPattern = new RegExp(
    '^##[ \t]+(?:'
    + 'Style Overview|样式概述|Identity Definition|身份定义|'
    + 'Core Behavioral Standards|核心行为规范|Core Behavior Protocols|核心行为协议'
    + ')[ \t]*$',
    'im',
  )

  return hasFrontmatterValue(content, 'name', styleName)
    && /^#[ \t][^\r\n]*(?:Output Style|输出样式)[ \t]*$/im.test(content)
    && outputStyleSectionPattern.test(content)
}

export function isZcfSkillContent(skillName: string, content: string): boolean {
  return hasFrontmatterValue(content, 'name', skillName)
    && /^disable-model-invocation:[ \t]*true[ \t]*$/im.test(content)
}
