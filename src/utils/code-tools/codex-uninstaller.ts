import type { SupportedLang } from '../../constants'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathExists } from 'fs-extra'
import { join } from 'pathe'
import { MCP_SERVICE_CONFIGS } from '../../config/mcp-services'
import { CODEX_AGENTS_FILE, CODEX_AUTH_FILE, CODEX_CONFIG_FILE, CODEX_DIR, CODEX_PROMPTS_DIR, LEGACY_ZCF_CONFIG_FILES, ZCF_CONFIG_FILE } from '../../constants'
import { i18n } from '../../i18n'
import { readJsonConfig, writeJsonConfig } from '../json-config'
import { moveToTrash } from '../trash'

export type CodexUninstallItem
  = 'config'
    | 'auth'
    | 'system-prompt'
    | 'workflow'
    | 'cli-package'
    | 'api-config'
    | 'mcp-config'
    | 'backups'

export interface CodexUninstallResult {
  success: boolean
  removed: string[] // Files/directories moved to trash
  removedConfigs: string[] // Configuration items deleted from config files
  errors: string[] // Error messages
  warnings: string[] // Warning messages
}

const ZCF_MCP_SERVER_IDS = new Set([
  'context7',
  'open-websearch',
  'spec-workflow',
  'mcp-deepwiki',
  'playwright',
  'exa',
  'serena',
])

const ZCF_PROVIDER_IDS = new Set([
  'official-auth-token',
  'custom-api-key',
])

const ZCF_SKILL_NAMES = [
  'init-project',
  'workflow',
  'feat',
  'git-commit',
  'git-rollback',
  'git-clean-branches',
  'git-worktree',
  'bmad-init',
] as const

const ZCF_SYSTEM_PROMPT_NAMES = [
  'engineer-professional',
  'laowang-engineer',
  'nekomata-engineer',
  'ojousama-engineer',
  'rem-engineer',
  'leibus-engineer',
] as const

const ZCF_LEGACY_PROMPT_FILES = [
  'workflow.md',
  'feat.md',
  'init-project.md',
  'git-commit.md',
  'git-rollback.md',
  'git-cleanBranches.md',
  'git-clean-branches.md',
  'git-worktree.md',
  'bmad-init.md',
] as const

const ZCF_PROVIDER_HEADER = /^#\s*---\s*model provider added by ZCF\s*---\s*$/i
const ZCF_MCP_HEADER = /^#\s*---\s*MCP servers added by ZCF\s*---\s*$/i
const ZCF_PROVIDER_MARKER_PREFIX = '# ZCF managed provider:'

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isZcfProviderMarker(line: string, providerId: string): boolean {
  return new RegExp(`^${escapeRegex(ZCF_PROVIDER_MARKER_PREFIX)}\\s*${escapeRegex(providerId)}\\s*$`, 'i').test(line.trim())
}

function createEmptyCodexUninstallResult(): CodexUninstallResult {
  return {
    success: false,
    removed: [],
    removedConfigs: [],
    errors: [],
    warnings: [],
  }
}

function mergeCodexUninstallResults(results: CodexUninstallResult[]): CodexUninstallResult {
  return {
    success: results.every(result => result.success),
    removed: results.flatMap(result => result.removed),
    removedConfigs: results.flatMap(result => result.removedConfigs),
    errors: results.flatMap(result => result.errors),
    warnings: results.flatMap(result => result.warnings),
  }
}

interface ZcfCodexConfigCleanup {
  content: string
  providerIds: string[]
  authKeys: string[]
  removedApiConfig: boolean
  removedMcpConfig: boolean
}

function getSectionBodies(lines: string[]): Map<string, string[]> {
  const sections = new Map<string, string[]>()
  let currentSection: string | null = null

  for (const line of lines) {
    const sectionMatch = line.trim().match(/^\[([^\]]+)\]/)
    if (sectionMatch) {
      currentSection = sectionMatch[1]
      sections.set(currentSection, [])
      continue
    }

    if (currentSection)
      sections.get(currentSection)!.push(line)
  }

  return sections
}

function isKnownZcfMcpSection(sectionName: string, body: string[]): boolean {
  const serverId = sectionName.slice('mcp_servers.'.length).toLowerCase()
  if (!ZCF_MCP_SERVER_IDS.has(serverId))
    return false

  const service = MCP_SERVICE_CONFIGS.find(config => config.id.toLowerCase() === serverId)
  if (!service)
    return false

  const content = body.join('\n').toLowerCase()
  if (service.config.url)
    return content.includes(service.config.url.toLowerCase())

  if (service.config.command && !content.includes(`command = "${service.config.command.toLowerCase()}"`)) {
    // Windows configs can wrap the command in `cmd /c`; the package signature
    // below still provides positive ownership evidence.
    if (!content.includes(`"${service.config.command.toLowerCase()}"`))
      return false
  }

  const expectedArgs = (service.config.args || []).map(arg => String(arg))
  if (serverId === 'serena') {
    const contextIndex = expectedArgs.indexOf('--context')
    if (contextIndex >= 0 && contextIndex + 1 < expectedArgs.length)
      expectedArgs[contextIndex + 1] = 'codex'
  }

  return expectedArgs.every(arg => content.includes(arg.toLowerCase()))
}

function isZcfOutputStyleContent(styleName: string, content: string): boolean {
  if (!content.startsWith('---\n'))
    return false
  const frontmatterEnd = content.indexOf('\n---', 4)
  if (frontmatterEnd < 0)
    return false
  const frontmatter = content.slice(4, frontmatterEnd)

  const namePattern = new RegExp(`^[ \t]*name:[ \t]*['"]?${styleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?[ \t]*$`, 'im')
  return namePattern.test(frontmatter)
    && /^#[ \t][^\r\n]*(?:Output Style|输出样式)[ \t]*$/im.test(content)
    && /^##[ \t]+(?:Style Overview|样式概述|Identity Definition|身份定义|Core Behavioral Standards|核心行为规范|Core Behavior Protocols|核心行为协议)[ \t]*$/im.test(content)
}

function isZcfSkillContent(skillName: string, content: string): boolean {
  if (!content.startsWith('---\n'))
    return false
  const frontmatterEnd = content.indexOf('\n---', 4)
  if (frontmatterEnd < 0)
    return false
  const frontmatter = content.slice(4, frontmatterEnd)

  const namePattern = new RegExp(`^[ \t]*name:[ \t]*['"]?${skillName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]?[ \t]*$`, 'im')
  return namePattern.test(frontmatter)
    && /^disable-model-invocation:[ \t]*true[ \t]*$/im.test(frontmatter)
}

function readTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8')
  }
  catch {
    return null
  }
}

function isZcfLanguageDirective(content: string): boolean {
  return /^\*\*Most Important:\s*Always respond in [^*]+\*\*$/i.test(content.trim())
    || /^Always respond in [^\r\n]+$/i.test(content.trim())
}

function isZcfLegacyPrompt(fileName: string, content: string): boolean {
  return /zcf:workflow/i.test(content)
    || /structured six[- ]phase workflow/i.test(content)
    || /#\s+Claude Command:/i.test(content)
    || (/\$ARGUMENTS/.test(content) && /##\s+Core Workflow/i.test(content))
    || (fileName === 'init-project.md' && /get-current-datetime|init-architect|module-level.*CLAUDE\.md/i.test(content))
    || (fileName === 'bmad-init.md' && /#\s+\/bmad-init Command|bmad-method/i.test(content))
}

/**
 * Remove ZCF-managed Codex TOML sections while preserving user sections.
 * Older files may not have the ZCF marker comments. In that case only the
 * fixed provider IDs and MCP sections whose contents match ZCF's templates
 * are considered owned; arbitrary user sections remain untouched.
 */
function cleanZcfCodexConfig(content: string): ZcfCodexConfigCleanup {
  const lines = content.split('\n')
  const hasProviderMarker = lines.some(line => ZCF_PROVIDER_HEADER.test(line.trim()))
  const hasMcpMarker = lines.some(line => ZCF_MCP_HEADER.test(line.trim()))
  const sections = getSectionBodies(lines)
  const knownProviderIds = new Set(
    [...sections.keys()]
      .filter(section => section.startsWith('model_providers.'))
      .map(section => section.slice('model_providers.'.length).toLowerCase())
      .filter(providerId => ZCF_PROVIDER_IDS.has(providerId)),
  )
  const markedProviderIds = new Set(
    [...sections.entries()]
      .filter(([section, body]) => {
        if (!section.startsWith('model_providers.'))
          return false
        const providerId = section.slice('model_providers.'.length)
        return body.some(line => isZcfProviderMarker(line, providerId))
      })
      .map(([section]) => section.slice('model_providers.'.length).toLowerCase()),
  )
  for (const providerId of markedProviderIds)
    knownProviderIds.add(providerId)
  const knownMcpSections = new Set(
    [...sections.entries()]
      .filter(([section, body]) => section.startsWith('mcp_servers.') && isKnownZcfMcpSection(section, body))
      .map(([section]) => section),
  )
  const hasModelProviderField = lines.some((line) => {
    const trimmed = line.trim()
    const candidate = trimmed.startsWith('#') ? trimmed.slice(1).trimStart() : trimmed
    return candidate.startsWith('model_provider') && candidate.slice('model_provider'.length).trimStart().startsWith('=')
  })
  const providerIds: string[] = []
  const authKeys: string[] = []
  const output: string[] = []

  let activeMarker: 'api' | 'mcp' | null = null
  let skippedSection: 'api' | 'mcp' | null = null
  let removedApiConfig = false
  let removedMcpConfig = false
  let currentSection: string | null = null

  for (const line of lines) {
    const trimmed = line.trim()

    if (ZCF_PROVIDER_HEADER.test(trimmed)) {
      activeMarker = 'api'
      skippedSection = null
      removedApiConfig = true
      continue
    }
    if (ZCF_MCP_HEADER.test(trimmed)) {
      activeMarker = 'mcp'
      skippedSection = null
      removedMcpConfig = true
      continue
    }
    const isSectionMarker = trimmed.startsWith('# ---') && trimmed.endsWith('---')
    if (isSectionMarker && !ZCF_PROVIDER_HEADER.test(trimmed) && !ZCF_MCP_HEADER.test(trimmed)) {
      activeMarker = null
    }

    const sectionMatch = trimmed.match(/^\[([^\]]+)\]/)
    if (sectionMatch) {
      currentSection = sectionMatch[1]
      skippedSection = null

      const isProviderSection = currentSection.startsWith('model_providers.')
      const isMcpSection = currentSection.startsWith('mcp_servers.')
      const providerId = isProviderSection ? currentSection.slice('model_providers.'.length) : ''
      const mcpServerId = isMcpSection ? currentSection.slice('mcp_servers.'.length).toLowerCase() : ''

      if ((activeMarker === 'api' && !isProviderSection) || (activeMarker === 'mcp' && !isMcpSection))
        activeMarker = null

      const removeProvider = (activeMarker === 'api' && isProviderSection)
        || (!hasProviderMarker && isProviderSection && knownProviderIds.has(providerId.toLowerCase()))
      const removeMcp = (activeMarker === 'mcp' && isMcpSection && ZCF_MCP_SERVER_IDS.has(mcpServerId))
        || (!hasMcpMarker && isMcpSection && knownMcpSections.has(currentSection))

      if (removeProvider) {
        skippedSection = 'api'
        providerIds.push(providerId)
        removedApiConfig = true
        continue
      }
      if (removeMcp) {
        skippedSection = 'mcp'
        removedMcpConfig = true
        continue
      }

      output.push(line)
      continue
    }

    if (skippedSection) {
      if (skippedSection === 'api') {
        const authKeyMatch = trimmed.match(/^(?:temp_env_key|env_key)\s*=\s*["']([^"']+)["']/)
        if (authKeyMatch)
          authKeys.push(authKeyMatch[1])
      }
      continue
    }

    if (currentSection === null && (hasProviderMarker || hasModelProviderField || knownProviderIds.size > 0)) {
      const modelProviderMatch = trimmed.match(/^#?\s*model_provider\s*=\s*["']([^"']+)["']/)
      if (modelProviderMatch) {
        const providerId = modelProviderMatch[1]
        if (hasProviderMarker || knownProviderIds.has(providerId.toLowerCase())) {
          providerIds.push(providerId)
          removedApiConfig = true
          continue
        }
      }
      if (/^#?\s*model\s*=/.test(trimmed) && (hasProviderMarker || knownProviderIds.size > 0)) {
        removedApiConfig = true
        continue
      }
    }

    output.push(line)
  }

  return {
    content: output.join('\n').replace(/\n{3,}/g, '\n\n'),
    providerIds: [...new Set(providerIds)],
    authKeys: [...new Set(authKeys)],
    removedApiConfig,
    removedMcpConfig,
  }
}

/**
 * Codex Uninstaller - Handles removal of Codex configurations and tools
 */
export class CodexUninstaller {
  private _lang: SupportedLang
  private conflictResolution = new Map<CodexUninstallItem, CodexUninstallItem[]>()

  private readonly CODEX_BACKUP_DIR = join(CODEX_DIR, 'backup')

  constructor(lang: SupportedLang = 'en') {
    this._lang = lang
    this.conflictResolution.set('cli-package', ['config', 'auth'])
    this.conflictResolution.set('config', ['api-config', 'mcp-config'])
    void this._lang
  }

  /**
   * Remove config file (config.toml)
   */
  async removeConfig(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      if (await pathExists(CODEX_CONFIG_FILE)) {
        const trashResult = await moveToTrash(CODEX_CONFIG_FILE)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('config.toml')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:configNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove config: ${error.message}`)
    }

    return result
  }

  /**
   * Remove auth file (auth.json)
   */
  async removeAuth(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      if (await pathExists(CODEX_AUTH_FILE)) {
        const trashResult = await moveToTrash(CODEX_AUTH_FILE)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('auth.json')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:authNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove auth: ${error.message}`)
    }

    return result
  }

  /**
   * Remove the complete system prompt selected by custom uninstall.
   */
  async removeSystemPrompt(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()

    try {
      if (await pathExists(CODEX_AGENTS_FILE)) {
        const trashResult = await moveToTrash(CODEX_AGENTS_FILE)
        if (!trashResult[0]?.success) {
          result.warnings.push(i18n.t('codex:resourceTrashFailed', {
            resource: 'AGENTS.md',
            error: trashResult[0]?.error || i18n.t('codex:unknownTrashError'),
          }))
        }
        else {
          result.removed.push('AGENTS.md')
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:systemPromptNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:systemPromptRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove only the ZCF system prompt from AGENTS.md.
   * User-authored AGENTS.md files are kept; an appended language directive is
   * removed in place so the rest of the file remains intact.
   */
  async removeZcfSystemPrompt(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()

    try {
      if (await pathExists(CODEX_AGENTS_FILE)) {
        const content = readTextFile(CODEX_AGENTS_FILE)
        const ownsWholeFile = content !== null
          && (isZcfLanguageDirective(content)
            || ZCF_SYSTEM_PROMPT_NAMES.some(styleName => isZcfOutputStyleContent(styleName, content)))

        if (ownsWholeFile) {
          const trashResult = await moveToTrash(CODEX_AGENTS_FILE)
          if (!trashResult[0]?.success) {
            result.warnings.push(i18n.t('codex:zcfResourceTrashFailed', {
              resource: 'AGENTS.md',
              error: trashResult[0]?.error || i18n.t('codex:zcfUnknownTrashError'),
            }))
          }
          else {
            result.removed.push('AGENTS.md')
          }
        }
        else if (content !== null) {
          const cleanedContent = content
            .replace(/\*\*Most Important:\s*Always respond in [^*]+\*\*\s*/gi, '')
            .trimEnd()
          if (cleanedContent !== content.trimEnd()) {
            writeFileSync(CODEX_AGENTS_FILE, `${cleanedContent}\n`)
            result.removedConfigs.push(i18n.t('codex:zcfLanguageDirectiveRemoved'))
          }
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:systemPromptNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:zcfSystemPromptRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove the complete workflow directory selected by custom uninstall.
   */
  async removeWorkflow(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()

    try {
      if (await pathExists(CODEX_PROMPTS_DIR)) {
        const trashResult = await moveToTrash(CODEX_PROMPTS_DIR)
        if (!trashResult[0]?.success) {
          result.warnings.push(i18n.t('codex:resourceTrashFailed', {
            resource: 'prompts/',
            error: trashResult[0]?.error || i18n.t('codex:unknownTrashError'),
          }))
        }
        else {
          result.removed.push('prompts/')
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:workflowNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:workflowRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove legacy ZCF prompt files while preserving user prompts in prompts/.
   */
  async removeZcfWorkflow(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()

    try {
      if (await pathExists(CODEX_PROMPTS_DIR)) {
        for (const fileName of ZCF_LEGACY_PROMPT_FILES) {
          const promptPath = join(CODEX_PROMPTS_DIR, fileName)
          if (!(await pathExists(promptPath)))
            continue

          const content = readTextFile(promptPath)
          if (!content || !isZcfLegacyPrompt(fileName, content))
            continue

          const trashResult = await moveToTrash(promptPath)
          if (!trashResult[0]?.success) {
            result.warnings.push(i18n.t('codex:zcfResourceTrashFailed', {
              resource: `prompts/${fileName}`,
              error: trashResult[0]?.error || i18n.t('codex:zcfUnknownTrashError'),
            }))
          }
          else {
            result.removed.push(`prompts/${fileName}`)
          }
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:workflowNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:zcfWorkflowRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Uninstall Codex CLI package
   */
  async uninstallCliPackage(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      // Use the unified uninstallCodeTool function which handles different install methods
      const { uninstallCodeTool } = await import('../installer')
      const success = await uninstallCodeTool('codex')

      if (success) {
        result.removed.push('@openai/codex')
        result.success = true
      }
      else {
        result.errors.push(i18n.t('uninstall:uninstallFailed', { codeType: i18n.t('common:codex'), message: '' }))
      }
    }
    catch (error: any) {
      if (error.message.includes('not found') || error.message.includes('not installed')) {
        result.warnings.push(i18n.t('codex:packageNotFound'))
        result.success = true
      }
      else {
        result.errors.push(i18n.t('uninstall:uninstallFailed', { codeType: i18n.t('common:codex'), message: `: ${error.message}` }))
      }
    }

    return result
  }

  /**
   * Remove API configuration from config.toml
   */
  async removeApiConfig(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      if (await pathExists(CODEX_CONFIG_FILE)) {
        // Read current config content
        const { readFileSync, writeFileSync } = await import('node:fs')
        const content = readFileSync(CODEX_CONFIG_FILE, 'utf-8')

        // Remove model_provider setting and all [model_providers.xxx] sections
        const lines = content.split('\n')
        const newLines: string[] = []
        let inProviderSection = false
        let configModified = false

        for (const line of lines) {
          // Check if entering a [model_providers.xxx] section
          if (line.trim().match(/^\[model_providers\./)) {
            inProviderSection = true
            configModified = true
            continue
          }

          // Check if leaving the provider section (next section starts)
          if (inProviderSection && line.trim().startsWith('[') && !line.trim().match(/^\[model_providers\./)) {
            inProviderSection = false
          }

          // Skip lines inside provider sections
          if (inProviderSection) {
            continue
          }

          // Skip model_provider line
          if (line.trim().startsWith('model_provider')) {
            configModified = true
            continue
          }

          newLines.push(line)
        }

        if (configModified) {
          writeFileSync(CODEX_CONFIG_FILE, newLines.join('\n'))
          result.removedConfigs.push(i18n.t('codex:apiConfigRemoved'))
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:configNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove API config: ${error.message}`)
    }

    return result
  }

  /**
   * Remove backup directory (~/.codex/backup/)
   */
  async removeBackups(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      if (await pathExists(this.CODEX_BACKUP_DIR)) {
        const trashResult = await moveToTrash(this.CODEX_BACKUP_DIR)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move backup directory to trash')
        }
        result.removed.push('backup/')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:backupNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove backups: ${error.message}`)
    }

    return result
  }

  /**
   * Remove MCP configuration from config.toml
   */
  async removeMcpConfig(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      if (await pathExists(CODEX_CONFIG_FILE)) {
        // Read current config content
        const { readFileSync, writeFileSync } = await import('node:fs')
        const content = readFileSync(CODEX_CONFIG_FILE, 'utf-8')

        // Remove MCP service sections: [mcp_servers.xxx] (env is inline now)
        const lines = content.split('\n')
        const newLines: string[] = []
        let inMcpSection = false
        let configModified = false

        for (const line of lines) {
          // Check if entering a MCP section
          if (line.trim().match(/^\[mcp_servers\./)) {
            inMcpSection = true
            configModified = true
            continue
          }

          // Check if leaving the MCP section (next section starts)
          if (inMcpSection && line.trim().startsWith('[') && !line.trim().match(/^\[mcp_servers\./)) {
            inMcpSection = false
          }

          // Skip lines inside MCP sections
          if (inMcpSection) {
            continue
          }

          newLines.push(line)
        }

        if (configModified) {
          writeFileSync(CODEX_CONFIG_FILE, newLines.join('\n'))
          result.removedConfigs.push(i18n.t('codex:mcpConfigRemoved'))
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('codex:configNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove MCP config: ${error.message}`)
    }

    return result
  }

  /**
   * Remove only ZCF-managed Codex TOML and auth entries.
   */
  async removeZcfManagedConfig(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()

    try {
      if (!(await pathExists(CODEX_CONFIG_FILE))) {
        result.warnings.push(i18n.t('codex:configNotFound'))
        result.success = true
        return result
      }

      const content = readFileSync(CODEX_CONFIG_FILE, 'utf8')
      const cleanup = cleanZcfCodexConfig(content)

      if (cleanup.content !== content)
        writeFileSync(CODEX_CONFIG_FILE, cleanup.content)

      if (cleanup.removedApiConfig)
        result.removedConfigs.push(i18n.t('codex:zcfApiConfigRemoved'))
      if (cleanup.removedMcpConfig)
        result.removedConfigs.push(i18n.t('codex:zcfMcpConfigRemoved'))

      if (cleanup.removedApiConfig && await pathExists(CODEX_AUTH_FILE)) {
        const auth = readJsonConfig<Record<string, unknown>>(CODEX_AUTH_FILE) || {}
        const authKeys = new Set([...cleanup.authKeys, ...cleanup.providerIds])
        const removedCredentialValues = new Set<string>()
        let authModified = false

        for (const key of authKeys) {
          if (!Object.prototype.hasOwnProperty.call(auth, key))
            continue
          const value = auth[key]
          if (typeof value === 'string')
            removedCredentialValues.add(value)
          delete auth[key]
          authModified = true
        }

        // OPENAI_API_KEY is also written as a compatibility alias by ZCF.
        // Remove it only when it points at a credential proven to belong to a
        // removed ZCF provider; unrelated user credentials must survive.
        if (!authKeys.has('OPENAI_API_KEY')
          && typeof auth.OPENAI_API_KEY === 'string'
          && removedCredentialValues.has(auth.OPENAI_API_KEY)) {
          delete auth.OPENAI_API_KEY
          authModified = true
        }

        if (authModified) {
          writeJsonConfig(CODEX_AUTH_FILE, auth)
          result.removedConfigs.push(i18n.t('codex:zcfAuthConfigRemoved'))
        }
      }

      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:zcfConfigRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove the canonical global skills installed for Codex by ZCF.
   */
  async removeZcfGlobalSkills(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()
    const globalSkillsDir = join(homedir(), '.agents', 'skills')

    try {
      for (const skillName of ZCF_SKILL_NAMES) {
        const skillPath = join(globalSkillsDir, skillName)
        if (!(await pathExists(skillPath)))
          continue

        const skillFile = join(skillPath, 'SKILL.md')
        if (!(await pathExists(skillFile)))
          continue
        const skillContent = readTextFile(skillFile)
        if (!skillContent || !isZcfSkillContent(skillName, skillContent))
          continue

        const trashResult = await moveToTrash(skillPath)
        if (!trashResult[0]?.success)
          result.warnings.push(i18n.t('codex:zcfResourceTrashFailed', { resource: `~/.agents/skills/${skillName}/`, error: trashResult[0]?.error || i18n.t('codex:zcfUnknownTrashError') }))
        else
          result.removed.push(`~/.agents/skills/${skillName}/`)
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:zcfSkillsRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove the shared ZCF preference file and legacy preference files.
   */
  async removeZcfGlobalConfig(): Promise<CodexUninstallResult> {
    const result = createEmptyCodexUninstallResult()
    const configPaths = [ZCF_CONFIG_FILE, ...(Array.isArray(LEGACY_ZCF_CONFIG_FILES) ? LEGACY_ZCF_CONFIG_FILES : [])]

    try {
      for (const configPath of [...new Set(configPaths)]) {
        if (!(await pathExists(configPath)))
          continue

        const trashResult = await moveToTrash(configPath)
        if (!trashResult[0]?.success)
          result.warnings.push(i18n.t('codex:zcfResourceTrashFailed', { resource: configPath.replace(homedir(), '~'), error: trashResult[0]?.error || i18n.t('codex:zcfUnknownTrashError') }))
        else
          result.removed.push(configPath.replace(homedir(), '~'))
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('codex:zcfGlobalConfigRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove ZCF-managed Codex configuration only.
   * The Codex CLI, user sections, and backups are intentionally kept.
   */
  async uninstallZcfConfig(): Promise<CodexUninstallResult> {
    const results = await Promise.all([
      this.removeZcfManagedConfig(),
      this.removeZcfSystemPrompt(),
      this.removeZcfWorkflow(),
      this.removeZcfGlobalSkills(),
      this.removeZcfGlobalConfig(),
    ])

    return mergeCodexUninstallResults(results)
  }

  /** Alias kept for callers that use the mode name as a method name. */
  async uninstallZcfOnly(): Promise<CodexUninstallResult> {
    return await this.uninstallZcfConfig()
  }

  /**
   * Complete uninstall - remove all directories and packages
   */
  async completeUninstall(): Promise<CodexUninstallResult> {
    const result: CodexUninstallResult = {
      success: true,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      // Remove entire .codex directory
      if (await pathExists(CODEX_DIR)) {
        const trashResult = await moveToTrash(CODEX_DIR)
        if (!trashResult[0]?.success) {
          result.warnings.push(`Failed to move ~/.codex/ to trash: ${trashResult[0]?.error || 'Unknown error'}`)
        }
        result.removed.push('~/.codex/')
      }

      // Use existing uninstallCliPackage method to avoid code duplication
      const cliUninstallResult = await this.uninstallCliPackage()

      // Merge results from CLI package uninstall
      result.removed.push(...cliUninstallResult.removed)
      result.removedConfigs.push(...cliUninstallResult.removedConfigs)
      result.errors.push(...cliUninstallResult.errors)
      result.warnings.push(...cliUninstallResult.warnings)

      // Overall success is true only if both operations succeeded
      result.success = result.success && cliUninstallResult.success
    }
    catch (error: any) {
      result.errors.push(`Complete uninstall failed: ${error.message}`)
      result.success = false
    }

    return result
  }

  /**
   * Custom uninstall with conflict resolution
   */
  async customUninstall(selectedItems: CodexUninstallItem[]): Promise<CodexUninstallResult[]> {
    // Resolve conflicts
    const resolvedItems = this.resolveConflicts(selectedItems)

    const results: CodexUninstallResult[] = []

    for (const item of resolvedItems) {
      try {
        const result = await this.executeUninstallItem(item)
        results.push(result)
      }
      catch (error: any) {
        results.push({
          success: false,
          removed: [],
          removedConfigs: [],
          errors: [`Failed to execute ${item}: ${error.message}`],
          warnings: [],
        })
      }
    }

    return results
  }

  /**
   * Resolve conflicts between uninstall items
   */
  private resolveConflicts(items: CodexUninstallItem[]): CodexUninstallItem[] {
    const resolved = [...items]

    for (const [primary, conflicts] of this.conflictResolution) {
      if (resolved.includes(primary)) {
        // Remove conflicting items
        conflicts.forEach((conflict) => {
          const index = resolved.indexOf(conflict)
          if (index > -1) {
            resolved.splice(index, 1)
          }
        })
      }
    }

    return resolved
  }

  /**
   * Execute uninstall for a specific item
   */
  private async executeUninstallItem(item: CodexUninstallItem): Promise<CodexUninstallResult> {
    switch (item) {
      case 'config':
        return await this.removeConfig()
      case 'auth':
        return await this.removeAuth()
      case 'system-prompt':
        return await this.removeSystemPrompt()
      case 'workflow':
        return await this.removeWorkflow()
      case 'cli-package':
        return await this.uninstallCliPackage()
      case 'api-config':
        return await this.removeApiConfig()
      case 'mcp-config':
        return await this.removeMcpConfig()
      case 'backups':
        return await this.removeBackups()
      default:
        return {
          success: false,
          removed: [],
          removedConfigs: [],
          errors: [`Unknown uninstall item: ${item}`],
          warnings: [],
        }
    }
  }
}
