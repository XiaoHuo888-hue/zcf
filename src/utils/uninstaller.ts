import type { SupportedLang } from '../constants'
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathExists } from 'fs-extra'
import { join } from 'pathe'
import { exec } from 'tinyexec'
import { MCP_SERVICE_CONFIGS } from '../config/mcp-services'
import { getAllWorkflowSkillNames } from '../config/workflows'
import { LEGACY_ZCF_CONFIG_FILES, SETTINGS_FILE, ZCF_CONFIG_FILE } from '../constants'
import { i18n } from '../i18n'
import { readJsonConfig, writeJsonConfig } from './json-config'
import { moveToTrash } from './trash'

export type UninstallItem
  = | 'output-styles'
    | 'skills'
    | 'agents'
    | 'claude-md'
    | 'permissions-envs'
    | 'mcps'
    | 'ccr'
    | 'ccline'
    | 'claude-code'
    | 'backups'
    | 'zcf-config'

export interface UninstallResult {
  success: boolean
  removed: string[] // Files/directories moved to trash
  removedConfigs: string[] // Configuration items deleted from config files
  errors: string[] // Error messages
  warnings: string[] // Warning messages
}

const ZCF_TEMPLATE_ENV_VALUES: Record<string, string> = {
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  MCP_TIMEOUT: '60000',
}

const ZCF_API_ENV_KEYS = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
])

const ZCF_MCP_SERVER_IDS = [
  'context7',
  'open-websearch',
  'spec-workflow',
  'mcp-deepwiki',
  'Playwright',
  'exa',
  'serena',
] as const

const ZCF_OUTPUT_STYLE_NAMES = [
  'engineer-professional',
  'laowang-engineer',
  'leibus-engineer',
  'nekomata-engineer',
  'ojousama-engineer',
  'rem-engineer',
] as const

const ZCF_PERMISSION_ALLOW = [
  'Bash',
  'Edit',
  'Glob',
  'Grep',
  'KillShell',
  'LS',
  'LSP',
  'MultiEdit',
  'NotebookEdit',
  'NotebookRead',
  'Read',
  'Skill',
  'Task',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskOutput',
  'TaskStop',
  'TaskUpdate',
  'TodoWrite',
  'ToolSearch',
  'WebFetch',
  'WebSearch',
  'Write',
  'mcp__ide',
  'mcp__exa',
  'mcp__context7',
  'mcp__mcp-deepwiki',
  'mcp__Playwright',
  'mcp__spec-workflow',
  'mcp__open-websearch',
  'mcp__serena',
] as const

const ZCF_LEGACY_WORKFLOW_FILES = [
  'init-project.md',
  'workflow.md',
  'feat.md',
  'git-commit.md',
  'git-rollback.md',
  'git-cleanBranches.md',
  'git-clean-branches.md',
  'git-worktree.md',
  'bmad-init.md',
] as const

const ZCF_LEGACY_AGENT_FILES = [
  'init-architect.md',
  'get-current-datetime.md',
  'planner.md',
  'ui-ux-designer.md',
] as const

function readTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, 'utf8')
  }
  catch {
    return null
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function hasFrontmatterValue(content: string, key: string, value: string): boolean {
  if (!content.startsWith('---\n'))
    return false
  const frontmatterEnd = content.indexOf('\n---', 4)
  if (frontmatterEnd < 0)
    return false
  const frontmatter = content.slice(4, frontmatterEnd)

  return new RegExp(`^[ \t]*${escapeRegExp(key)}:[ \t]*['"]?${escapeRegExp(value)}['"]?[ \t]*$`, 'im').test(frontmatter)
}

function isZcfOutputStyleContent(styleName: string, content: string): boolean {
  if (!hasFrontmatterValue(content, 'name', styleName))
    return false

  return /^#[ \t][^\r\n]*(?:Output Style|输出样式)[ \t]*$/im.test(content)
    && /^##[ \t]+(?:Style Overview|样式概述|Identity Definition|身份定义|Core Behavioral Standards|核心行为规范|Core Behavior Protocols|核心行为协议)[ \t]*$/im.test(content)
}

function isZcfSkillContent(skillName: string, content: string): boolean {
  return hasFrontmatterValue(content, 'name', skillName)
    && /^disable-model-invocation:[ \t]*true[ \t]*$/im.test(content)
}

function isZcfMcpServerConfig(serverId: string, server: unknown): boolean {
  const service = MCP_SERVICE_CONFIGS.find(config => config.id.toLowerCase() === serverId.toLowerCase())
  if (!service || !server || typeof server !== 'object')
    return false

  const candidate = server as Record<string, any>
  const expected = service.config

  if (expected.url)
    return candidate.url === expected.url

  if (!expected.command || typeof candidate.command !== 'string')
    return false

  const candidateArgs = Array.isArray(candidate.args) ? candidate.args.map(String) : []
  const commandMatches = candidate.command === expected.command
    || (candidate.command === 'cmd' && candidateArgs.includes(expected.command))
  if (!commandMatches)
    return false

  const expectedArgs = expected.args || []
  if (!expectedArgs.every(arg => candidateArgs.includes(arg)))
    return false

  const expectedEnv = expected.env || {}
  const candidateEnv = candidate.env && typeof candidate.env === 'object' ? candidate.env : {}
  return Object.entries(expectedEnv).every(([key, value]) => {
    if (serverId.toLowerCase() === 'exa' && key === 'EXA_API_KEY')
      return Object.prototype.hasOwnProperty.call(candidateEnv, key)
    return candidateEnv[key] === value
  })
}

function isZcfLegacyCommand(filePath: string, content: string): boolean {
  const fileName = filePath.split('/').pop()?.toLowerCase()
  if (!fileName)
    return false

  if (/zcf:workflow/i.test(content) || /#\s+Claude Command:/i.test(content))
    return true
  if (fileName === 'workflow.md')
    return /structured six[- ]phase workflow/i.test(content)
  if (fileName === 'feat.md')
    return /\$ARGUMENTS/.test(content) && /##\s+Core Workflow/i.test(content)
  if (fileName === 'init-project.md')
    return /get-current-datetime|init-architect|module-level.*CLAUDE\.md/i.test(content)
  if (fileName === 'bmad-init.md')
    return /#\s+\/bmad-init Command/i.test(content)

  return false
}

function isZcfLegacyAgent(filePath: string, content: string): boolean {
  const fileName = filePath.split('/').pop()?.replace(/\.md$/i, '')
  if (!fileName || !ZCF_LEGACY_AGENT_FILES.some(name => name.replace(/\.md$/, '') === fileName))
    return false

  if (!hasFrontmatterValue(content, 'name', fileName))
    return false

  return /^color:[ \t]*\S+/im.test(content)
    && /CLAUDE\.md|project planning|UI\/UX|date command|当前时间/i.test(content)
}

function isZcfLanguageOnlyClaudeMd(content: string): boolean {
  return /^Always respond in [^\r\n]+$/i.test(content.trim())
}

function stripZcfLanguageDirective(content: string): string | null {
  const directive = content.match(/^Always respond in [^\r\n]+(?:\r?\n|\r)/i)
  if (!directive)
    return null

  return content.slice(directive[0].length).replace(/^(?:\r?\n|\r)/, '')
}

function getZcfTrashWarning(resource: string, error: string): string {
  return i18n.t('uninstall:zcfResourceTrashFailed', { resource, error })
}

function createEmptyUninstallResult(): UninstallResult {
  return {
    success: false,
    removed: [],
    removedConfigs: [],
    errors: [],
    warnings: [],
  }
}

function mergeUninstallResults(results: UninstallResult[]): UninstallResult {
  return {
    success: results.every(result => result.success),
    removed: results.flatMap(result => result.removed),
    removedConfigs: results.flatMap(result => result.removedConfigs),
    errors: results.flatMap(result => result.errors),
    warnings: results.flatMap(result => result.warnings),
  }
}

/**
 * ZCF Uninstaller - Handles removal of ZCF configurations and tools
 */
export class ZcfUninstaller {
  private _lang: SupportedLang // Reserved for future i18n support
  private conflictResolution = new Map<UninstallItem, UninstallItem[]>()

  constructor(lang: SupportedLang = 'en') {
    this._lang = lang

    // Set up conflict resolution rules
    this.conflictResolution.set('claude-code', ['mcps']) // Claude Code uninstall includes MCP removal

    // Ensure lang parameter is used (future i18n support)
    void this._lang
  }

  /**
   * 1. Remove outputStyle field from settings.json and output-styles directory
   */
  async removeOutputStyles(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const settingsPath = join(homedir(), '.claude', 'settings.json')
      const outputStylesPath = join(homedir(), '.claude', 'output-styles')

      // Remove outputStyle field from settings.json
      if (await pathExists(settingsPath)) {
        const settings = readJsonConfig<any>(settingsPath) || {}

        if (settings.outputStyle) {
          delete settings.outputStyle
          writeJsonConfig(settingsPath, settings)
          result.removedConfigs.push('outputStyle field from settings.json')
        }
      }
      else {
        result.warnings.push(i18n.t('uninstall:settingsJsonNotFound'))
      }

      // Remove output-styles directory
      if (await pathExists(outputStylesPath)) {
        const trashResult = await moveToTrash(outputStylesPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('~/.claude/output-styles/')
      }
      else {
        result.warnings.push(i18n.t('uninstall:outputStylesDirectoryNotFound'))
      }

      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove output styles: ${error.message}`)
    }

    return result
  }

  /**
   * 2. Remove ZCF workflow skills and legacy commands directory (commands/zcf/)
   */
  async removeWorkflowSkills(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const { getAllWorkflowSkillNames } = await import('../config/workflows')
      const skillsDir = join(homedir(), '.claude', 'skills')
      const legacyCommandsPath = join(homedir(), '.claude', 'commands', 'zcf')

      if (await pathExists(legacyCommandsPath)) {
        const trashResult = await moveToTrash(legacyCommandsPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('commands/zcf/')
      }

      let removedAnySkill = false
      for (const skillName of getAllWorkflowSkillNames()) {
        const skillPath = join(skillsDir, skillName)
        if (await pathExists(skillPath)) {
          const trashResult = await moveToTrash(skillPath)
          if (!trashResult[0]?.success) {
            result.warnings.push(trashResult[0]?.error || `Failed to move skill ${skillName} to trash`)
          }
          else {
            result.removed.push(`skills/${skillName}/`)
            removedAnySkill = true
          }
        }
      }

      if (!removedAnySkill && !(await pathExists(legacyCommandsPath))) {
        result.warnings.push(i18n.t('uninstall:skillsNotFound'))
      }

      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove custom skills: ${error.message}`)
    }

    return result
  }

  /**
   * 3. Remove custom agents directory (agents/zcf/)
   */
  async removeCustomAgents(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const agentsPath = join(homedir(), '.claude', 'agents', 'zcf')

      if (await pathExists(agentsPath)) {
        const trashResult = await moveToTrash(agentsPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('agents/zcf/')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:agentsNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove custom agents: ${error.message}`)
    }

    return result
  }

  /**
   * 4. Remove global memory file (CLAUDE.md)
   */
  async removeClaudeMd(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const claudeMdPath = join(homedir(), '.claude', 'CLAUDE.md')

      if (await pathExists(claudeMdPath)) {
        const trashResult = await moveToTrash(claudeMdPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('CLAUDE.md')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:claudeMdNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove CLAUDE.md: ${error.message}`)
    }

    return result
  }

  /**
   * 5. Remove permissions and environment variables
   */
  async removePermissionsAndEnvs(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const settingsPath = join(homedir(), '.claude', 'settings.json')

      if (await pathExists(settingsPath)) {
        const settings = readJsonConfig<any>(settingsPath) || {}
        let modified = false

        // Remove permissions
        if (settings.permissions) {
          delete settings.permissions
          result.removedConfigs.push('permissions configuration')
          modified = true
        }

        // Remove environment variables
        if (settings.env) {
          delete settings.env
          result.removedConfigs.push('environment variables')
          modified = true
        }

        if (modified) {
          writeJsonConfig(settingsPath, settings)
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:settingsJsonNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove permissions and envs: ${error.message}`)
    }

    return result
  }

  /**
   * 6. Remove MCP servers from .claude.json (mcpServers field only)
   */
  async removeMcps(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const claudeJsonPath = join(homedir(), '.claude.json')

      if (await pathExists(claudeJsonPath)) {
        const config = readJsonConfig<any>(claudeJsonPath) || {}

        if (config.mcpServers) {
          delete config.mcpServers
          writeJsonConfig(claudeJsonPath, config)
          result.removedConfigs.push('mcpServers from .claude.json')
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:claudeJsonNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove MCP servers: ${error.message}`)
    }

    return result
  }

  /**
   * 7. Uninstall Claude Code Router and remove configuration
   */
  async uninstallCcr(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      // Remove CCR directory
      const ccrPath = join(homedir(), '.claude-code-router')

      if (await pathExists(ccrPath)) {
        const trashResult = await moveToTrash(ccrPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('.claude-code-router/')
      }

      // Uninstall npm package
      try {
        await exec('npm', ['uninstall', '-g', '@musistudio/claude-code-router'])
        result.removed.push('@musistudio/claude-code-router package')
        result.success = true
      }
      catch (npmError: any) {
        if (npmError.message.includes('not found') || npmError.message.includes('not installed')) {
          result.warnings.push(i18n.t('uninstall:ccrPackageNotFound'))
          result.success = true
        }
        else {
          result.errors.push(`Failed to uninstall CCR package: ${npmError.message}`)
        }
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to uninstall CCR: ${error.message}`)
    }

    return result
  }

  /**
   * 8. Uninstall CCometixLine
   */
  async uninstallCcline(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      await exec('npm', ['uninstall', '-g', '@cometix/ccline'])
      result.removed.push('@cometix/ccline package')
      result.success = true
    }
    catch (error: any) {
      if (error.message.includes('not found') || error.message.includes('not installed')) {
        result.warnings.push(i18n.t('uninstall:cclinePackageNotFound'))
        result.success = true
      }
      else {
        result.errors.push(`Failed to uninstall CCometixLine: ${error.message}`)
      }
    }

    return result
  }

  /**
   * 9. Uninstall Claude Code and remove entire .claude.json
   */
  async uninstallClaudeCode(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      // Remove entire .claude.json file (includes MCP removal)
      const claudeJsonPath = join(homedir(), '.claude.json')

      if (await pathExists(claudeJsonPath)) {
        const trashResult = await moveToTrash(claudeJsonPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('.claude.json (includes MCP configuration)')
      }

      // Use the unified uninstallCodeTool function which handles different install methods
      try {
        const { uninstallCodeTool } = await import('./installer')
        const success = await uninstallCodeTool('claude-code')

        if (success) {
          result.removed.push('@anthropic-ai/claude-code')
          result.success = true
        }
        else {
          result.errors.push(i18n.t('uninstall:uninstallFailed', { codeType: i18n.t('common:claudeCode'), message: '' }))
        }
      }
      catch (npmError: any) {
        if (npmError.message.includes('not found') || npmError.message.includes('not installed')) {
          result.warnings.push(i18n.t('uninstall:claudeCodePackageNotFound'))
          result.success = true
        }
        else {
          result.errors.push(i18n.t('uninstall:uninstallFailed', { codeType: i18n.t('common:claudeCode'), message: `: ${npmError.message}` }))
        }
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:uninstallFailed', { codeType: i18n.t('common:claudeCode'), message: `: ${error.message}` }))
    }

    return result
  }

  /**
   * 10. Remove backup files
   */
  async removeBackups(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const backupPath = join(homedir(), '.claude', 'backup')

      if (await pathExists(backupPath)) {
        const trashResult = await moveToTrash(backupPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push('backup/')
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:backupsNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove backups: ${error.message}`)
    }

    return result
  }

  /**
   * 11. Remove ZCF preference configuration
   */
  async removeZcfConfig(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: false,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      const zcfConfigPath = ZCF_CONFIG_FILE
      const relativeName = zcfConfigPath.replace(homedir(), '~')

      if (await pathExists(zcfConfigPath)) {
        const trashResult = await moveToTrash(zcfConfigPath)
        if (!trashResult[0]?.success) {
          result.warnings.push(getZcfTrashWarning(relativeName, trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
        }
        else {
          result.removed.push(relativeName)
        }
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:zcfConfigNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfConfigRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove ZCF-managed fields from Claude Code settings while preserving
   * unrelated user settings.
   */
  async removeZcfSettings(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const settingsPath = SETTINGS_FILE || join(homedir(), '.claude', 'settings.json')

    try {
      if (!(await pathExists(settingsPath))) {
        result.warnings.push(i18n.t('uninstall:settingsJsonNotFound'))
        result.success = true
        return result
      }

      const settings = readJsonConfig<Record<string, any>>(settingsPath) || {}
      let modified = false
      const claudeVscConfigPath = join(homedir(), '.claude', 'config.json')
      const hasZcfApiMarker = await pathExists(claudeVscConfigPath)
        && readJsonConfig<Record<string, any>>(claudeVscConfigPath)?.primaryApiKey === 'zcf'
      const hasCompleteTemplateEnv = settings.env && typeof settings.env === 'object'
        && Object.entries(ZCF_TEMPLATE_ENV_VALUES).every(([key, value]) => settings.env[key] === value)

      if (settings.env && typeof settings.env === 'object') {
        for (const key of Object.keys(settings.env)) {
          const isTemplateValue = (hasZcfApiMarker || hasCompleteTemplateEnv)
            && Object.prototype.hasOwnProperty.call(ZCF_TEMPLATE_ENV_VALUES, key)
            && settings.env[key] === ZCF_TEMPLATE_ENV_VALUES[key]
          const isMarkedApiValue = hasZcfApiMarker && ZCF_API_ENV_KEYS.has(key)
          if (isTemplateValue || isMarkedApiValue) {
            delete settings.env[key]
            result.removedConfigs.push(`settings.json env.${key}`)
            modified = true
          }
        }
        if (Object.keys(settings.env).length === 0) {
          delete settings.env
          modified = true
        }
      }

      if (typeof settings.outputStyle === 'string'
        && (ZCF_OUTPUT_STYLE_NAMES as readonly string[]).includes(settings.outputStyle)) {
        const stylePath = join(homedir(), '.claude', 'output-styles', `${settings.outputStyle}.md`)
        const styleContent = await pathExists(stylePath) ? readTextFile(stylePath) : null
        if (styleContent && isZcfOutputStyleContent(settings.outputStyle, styleContent)) {
          delete settings.outputStyle
          result.removedConfigs.push('ZCF outputStyle from settings.json')
          modified = true
        }
      }

      if (settings.statusLine?.command === '~/.claude/ccline/ccline') {
        delete settings.statusLine
        result.removedConfigs.push('CCometixLine statusLine from settings.json')
        modified = true
      }

      if (settings.permissions?.allow && Array.isArray(settings.permissions.allow)) {
        const zcfPermissions = new Set<string>(ZCF_PERMISSION_ALLOW)
        const hasCompleteTemplatePermissions = ZCF_PERMISSION_ALLOW.every(permission => settings.permissions.allow.includes(permission))
        if (hasZcfApiMarker || hasCompleteTemplatePermissions) {
          const filteredAllow = settings.permissions.allow.filter((permission: unknown) => {
            return typeof permission !== 'string' || !zcfPermissions.has(permission)
          })
          if (filteredAllow.length !== settings.permissions.allow.length) {
            if (filteredAllow.length > 0)
              settings.permissions.allow = filteredAllow
            else
              delete settings.permissions.allow
            result.removedConfigs.push('ZCF permissions from settings.json')
            modified = true
          }
        }
        if ((hasZcfApiMarker || hasCompleteTemplatePermissions)
          && settings.permissions
          && Object.keys(settings.permissions).length === 0) {
          delete settings.permissions
          modified = true
        }
      }

      if (hasZcfApiMarker && settings.includeCoAuthoredBy === false) {
        delete settings.includeCoAuthoredBy
        result.removedConfigs.push('includeCoAuthoredBy from settings.json')
        modified = true
      }

      if (hasZcfApiMarker && settings.hooks && typeof settings.hooks === 'object' && Object.keys(settings.hooks).length === 0) {
        delete settings.hooks
        result.removedConfigs.push('hooks from settings.json')
        modified = true
      }

      if (modified)
        writeJsonConfig(settingsPath, settings)

      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfSettingsRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove only MCP and onboarding metadata created by ZCF from .claude.json.
   */
  async removeZcfClaudeConfig(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const claudeJsonPath = join(homedir(), '.claude.json')

    try {
      if (!(await pathExists(claudeJsonPath))) {
        result.warnings.push(i18n.t('uninstall:claudeJsonNotFound'))
        result.success = true
        return result
      }

      const config = readJsonConfig<Record<string, any>>(claudeJsonPath) || {}
      let modified = false
      const mcpServers = config.mcpServers

      if (mcpServers && typeof mcpServers === 'object') {
        const zcfMcpIds = new Set(ZCF_MCP_SERVER_IDS.map(id => id.toLowerCase()))
        for (const key of Object.keys(mcpServers)) {
          if (zcfMcpIds.has(key.toLowerCase()) && isZcfMcpServerConfig(key, mcpServers[key])) {
            delete mcpServers[key]
            result.removedConfigs.push(`ZCF MCP server ${key} from .claude.json`)
            modified = true
          }
        }
        if (modified && Object.keys(mcpServers).length === 0) {
          delete config.mcpServers
        }
      }

      if (modified)
        writeJsonConfig(claudeJsonPath, config)

      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfClaudeConfigRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove ZCF's Claude Code 2.0 marker from ~/.claude/config.json.
   */
  async removeZcfClaudeVscConfig(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const vscConfigPath = join(homedir(), '.claude', 'config.json')

    try {
      if (!(await pathExists(vscConfigPath))) {
        result.success = true
        return result
      }

      const config = readJsonConfig<Record<string, any>>(vscConfigPath) || {}
      if (config.primaryApiKey === 'zcf') {
        delete config.primaryApiKey
        writeJsonConfig(vscConfigPath, config)
        result.removedConfigs.push('primaryApiKey from ~/.claude/config.json')
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfClaudeMarkerRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove the language-only CLAUDE.md written by ZCF, leaving user-authored
   * memory files untouched.
   */
  async removeZcfClaudeMd(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const claudeMdPath = join(homedir(), '.claude', 'CLAUDE.md')

    try {
      if (!(await pathExists(claudeMdPath))) {
        result.success = true
        return result
      }

      const content = String(readFileSync(claudeMdPath, 'utf8'))
      if (isZcfLanguageOnlyClaudeMd(content)) {
        const trashResult = await moveToTrash(claudeMdPath)
        if (!trashResult[0]?.success)
          result.warnings.push(getZcfTrashWarning('CLAUDE.md', trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
        else
          result.removed.push('CLAUDE.md')
      }
      else {
        const cleanedContent = stripZcfLanguageDirective(content)
        if (cleanedContent !== null) {
          writeFileSync(claudeMdPath, cleanedContent)
          result.removedConfigs.push(i18n.t('uninstall:zcfLanguageDirectiveRemoved'))
        }
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfClaudeMdRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove known ZCF output style files without deleting unrelated styles.
   */
  async removeZcfOutputStyles(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const outputStylesDir = join(homedir(), '.claude', 'output-styles')

    try {
      for (const styleName of ZCF_OUTPUT_STYLE_NAMES) {
        const stylePath = join(outputStylesDir, `${styleName}.md`)
        if (!(await pathExists(stylePath)))
          continue

        const styleContent = readTextFile(stylePath)
        if (!styleContent || !isZcfOutputStyleContent(styleName, styleContent))
          continue

        const trashResult = await moveToTrash(stylePath)
        if (!trashResult[0]?.success)
          result.warnings.push(getZcfTrashWarning(`output-styles/${styleName}.md`, trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
        else
          result.removed.push(`output-styles/${styleName}.md`)
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfOutputStylesRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove legacy workflow files only when their contents match ZCF templates.
   * The old layout used shared command and agent locations, so path names alone
   * are not sufficient ownership evidence.
   */
  async removeZcfWorkflowArtifacts(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const claudeDir = join(homedir(), '.claude')
    const candidateFiles = new Set<string>()

    for (const fileName of ['workflow.md', 'feat.md'])
      candidateFiles.add(join(claudeDir, 'commands', fileName))

    for (const fileName of ZCF_LEGACY_WORKFLOW_FILES)
      candidateFiles.add(join(claudeDir, 'commands', 'zcf', fileName))

    for (const fileName of ZCF_LEGACY_AGENT_FILES) {
      candidateFiles.add(join(claudeDir, 'agents', fileName))
      candidateFiles.add(join(claudeDir, 'agents', 'zcf', fileName))
      candidateFiles.add(join(claudeDir, 'agents', 'zcf', 'common', fileName))
      candidateFiles.add(join(claudeDir, 'agents', 'zcf', 'plan', fileName))
    }

    try {
      for (const filePath of candidateFiles) {
        if (!(await pathExists(filePath)))
          continue

        const content = readTextFile(filePath)
        const isAgent = filePath.includes('/agents/')
        const isOwned = content !== null && (isAgent
          ? isZcfLegacyAgent(filePath, content)
          : isZcfLegacyCommand(filePath, content))
        if (!isOwned)
          continue

        const trashResult = await moveToTrash(filePath)
        const displayPath = filePath.replace(claudeDir, '~/.claude')
        if (!trashResult[0]?.success) {
          result.warnings.push(getZcfTrashWarning(displayPath, trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
          continue
        }

        result.removed.push(displayPath)
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfWorkflowRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove canonical global skill installations created for Claude Code.
   */
  async removeZcfGlobalSkills(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const skillRoots = [
      join(homedir(), '.agents', 'skills'),
      join(homedir(), '.claude', 'skills'),
    ]

    try {
      for (const skillRoot of skillRoots) {
        for (const skillName of getAllWorkflowSkillNames()) {
          const skillPath = join(skillRoot, skillName)
          if (!(await pathExists(skillPath)))
            continue

          const skillFile = join(skillPath, 'SKILL.md')
          if (!(await pathExists(skillFile)))
            continue

          const skillContent = readTextFile(skillFile)
          if (!skillContent || !isZcfSkillContent(skillName, skillContent))
            continue

          const trashResult = await moveToTrash(skillPath)
          const displayPath = skillPath.replace(homedir(), '~')
          if (!trashResult[0]?.success) {
            result.warnings.push(getZcfTrashWarning(displayPath, trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
            continue
          }
          result.removed.push(`${displayPath}/`)
        }
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfSkillsRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove legacy ZCF preference files left by older releases.
   */
  async removeLegacyZcfConfigs(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()

    try {
      const legacyPaths = Array.isArray(LEGACY_ZCF_CONFIG_FILES) ? LEGACY_ZCF_CONFIG_FILES : []
      for (const legacyPath of legacyPaths) {
        if (!(await pathExists(legacyPath)))
          continue

        const trashResult = await moveToTrash(legacyPath)
        if (!trashResult[0]?.success)
          result.warnings.push(getZcfTrashWarning(legacyPath.replace(homedir(), '~'), trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError')))
        else
          result.removed.push(legacyPath.replace(homedir(), '~'))
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(i18n.t('uninstall:zcfLegacyConfigRemovalFailed', { error: error.message }))
    }

    return result
  }

  /**
   * Remove ZCF-managed Claude Code configuration only.
   * The Claude Code CLI, user settings, and backups are intentionally kept.
   */
  async uninstallZcfConfig(): Promise<UninstallResult> {
    const results = []
    results.push(await this.removeZcfSettings())
    results.push(await this.removeZcfClaudeConfig())
    results.push(await this.removeZcfClaudeVscConfig())
    results.push(await this.removeZcfClaudeMd())
    results.push(await this.removeZcfOutputStyles())
    results.push(await this.removeZcfWorkflowArtifacts())
    results.push(await this.removeZcfGlobalSkills())
    results.push(await this.removeZcfConfig())
    results.push(await this.removeLegacyZcfConfigs())

    return mergeUninstallResults(results)
  }

  /** Alias kept for callers that use the mode name as a method name. */
  async uninstallZcfOnly(): Promise<UninstallResult> {
    return await this.uninstallZcfConfig()
  }

  /**
   * Complete uninstall - remove all directories and packages
   */
  async completeUninstall(): Promise<UninstallResult> {
    const result: UninstallResult = {
      success: true,
      removed: [],
      removedConfigs: [],
      errors: [],
      warnings: [],
    }

    try {
      // Remove all directories
      const directoriesToRemove = [
        { path: join(homedir(), '.claude'), name: '~/.claude/' },
        { path: join(homedir(), '.claude.json'), name: '~/.claude.json' },
        { path: join(homedir(), '.claude-code-router'), name: '~/.claude-code-router/' },
      ]

      for (const dir of directoriesToRemove) {
        try {
          if (await pathExists(dir.path)) {
            const trashResult = await moveToTrash(dir.path)
            if (!trashResult[0]?.success) {
              result.warnings.push(`Failed to move ${dir.name} to trash: ${trashResult[0]?.error || 'Unknown error'}`)
            }
            result.removed.push(dir.name)
          }
        }
        catch (error: any) {
          result.warnings.push(`Failed to remove ${dir.name}: ${error.message}`)
        }
      }

      // Uninstall npm packages
      const packagesToUninstall = [
        '@musistudio/claude-code-router',
        '@cometix/ccline',
        '@anthropic-ai/claude-code',
      ]

      for (const pkg of packagesToUninstall) {
        try {
          await exec('npm', ['uninstall', '-g', pkg])
          result.removed.push(`${pkg} package`)
        }
        catch (error: any) {
          if (error.message.includes('not found') || error.message.includes('not installed')) {
            if (pkg.includes('claude-code-router')) {
              result.warnings.push(i18n.t('uninstall:ccrPackageNotFound'))
            }
            else if (pkg.includes('ccline')) {
              result.warnings.push(i18n.t('uninstall:cclinePackageNotFound'))
            }
            else {
              result.warnings.push(i18n.t('uninstall:claudeCodePackageNotFound'))
            }
          }
          else {
            result.warnings.push(`Failed to uninstall ${pkg}: ${error.message}`)
          }
        }
      }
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
  async customUninstall(selectedItems: UninstallItem[]): Promise<UninstallResult[]> {
    // Resolve conflicts
    const resolvedItems = this.resolveConflicts(selectedItems)

    const results: UninstallResult[] = []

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
  private resolveConflicts(items: UninstallItem[]): UninstallItem[] {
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
  private async executeUninstallItem(item: UninstallItem): Promise<UninstallResult> {
    switch (item) {
      case 'output-styles':
        return await this.removeOutputStyles()
      case 'skills':
        return await this.removeWorkflowSkills()
      case 'agents':
        return await this.removeCustomAgents()
      case 'claude-md':
        return await this.removeClaudeMd()
      case 'permissions-envs':
        return await this.removePermissionsAndEnvs()
      case 'mcps':
        return await this.removeMcps()
      case 'ccr':
        return await this.uninstallCcr()
      case 'ccline':
        return await this.uninstallCcline()
      case 'claude-code':
        return await this.uninstallClaudeCode()
      case 'backups':
        return await this.removeBackups()
      case 'zcf-config':
        return await this.removeZcfConfig()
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
