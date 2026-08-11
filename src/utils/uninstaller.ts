import type { SupportedLang } from '../constants'
// Usage: Read and update uninstall settings and memory files while preserving user data.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathExists } from 'fs-extra'
import { join } from 'pathe'
import { exec } from 'tinyexec'
// Usage: Match Claude MCP sections against the canonical ZCF service templates.
import { MCP_SERVICE_CONFIGS } from '../config/mcp-services'
// Usage: Identify the legacy ZCF workflow skills eligible for selective cleanup.
import { getAllWorkflowSkillNames } from '../config/workflows'
// Usage: Resolve the configuration and legacy resource paths used by uninstall flows.
import { LEGACY_ZCF_CONFIG_FILES, SETTINGS_FILE, ZCF_CONFIG_FILE } from '../constants'
import { i18n } from '../i18n'
// Usage: Match sensitive values to ZCF ownership fingerprints during cleanup.
import {
  hashConfigValue,
  isZcfLanguageDirectiveContent,
  isZcfResourceContent,
  stripZcfLanguageDirective,
  ZCF_API_ENV_KEYS,
} from './config-ownership'
import { readJsonConfig, writeJsonConfig } from './json-config'
import { moveToTrash } from './trash'
// Usage: Preserve user content while identifying ZCF-owned uninstall artifacts.
import {
  asRecord,
  formatHomePath,
  getErrorMessage,
  hasFrontmatterValue,
  isZcfOutputStyleContent,
  isZcfSkillContent,
  readTextFile,
} from './uninstall-helpers'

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

function isZcfMcpServerConfig(serverId: string, server: unknown): boolean {
  const service = MCP_SERVICE_CONFIGS.find(config => config.id.toLowerCase() === serverId.toLowerCase())
  if (!service || !server || typeof server !== 'object')
    return false

  const candidate = asRecord(server)
  if (!candidate)
    return false
  const expected = service.config

  if (expected.url) {
    if (candidate.type !== undefined && candidate.type !== expected.type)
      return false
    return candidate.url === expected.url
      && Object.keys(candidate).every(key => key === 'type' || key === 'url')
  }

  const allowedKeys = new Set(['type', 'command', 'args', 'env'])
  if (Object.keys(candidate).some(key => !allowedKeys.has(key)))
    return false

  if (candidate.type !== undefined && candidate.type !== expected.type)
    return false

  if (!expected.command || typeof candidate.command !== 'string')
    return false

  const candidateArgs = Array.isArray(candidate.args) ? candidate.args.map(String) : []
  const expectedArgs = expected.args || []
  const expectedCandidateArgs = candidate.command === expected.command
    ? expectedArgs
    : candidate.command === 'cmd'
      ? ['/c', expected.command, ...expectedArgs]
      : null
  if (!expectedCandidateArgs
    || candidateArgs.length !== expectedCandidateArgs.length
    || !expectedCandidateArgs.every((arg, index) => candidateArgs[index] === arg)) {
    return false
  }

  const expectedEnv = expected.env || {}
  const candidateEnv = asRecord(candidate.env) || {}
  if (Object.keys(candidateEnv).some(key => !Object.prototype.hasOwnProperty.call(expectedEnv, key)))
    return false
  if (Object.keys(expectedEnv).some(key => !Object.prototype.hasOwnProperty.call(candidateEnv, key)))
    return false
  return Object.entries(expectedEnv).every(([key, value]) => {
    if (serverId.toLowerCase() === 'exa' && key === 'EXA_API_KEY')
      return typeof candidateEnv[key] === 'string'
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove output styles: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove custom skills: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove custom agents: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove CLAUDE.md: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove permissions and envs: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove MCP servers: ${getErrorMessage(error)}`)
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
      catch (npmError: unknown) {
        if (getErrorMessage(npmError).includes('not found') || getErrorMessage(npmError).includes('not installed')) {
          result.warnings.push(i18n.t('uninstall:ccrPackageNotFound'))
          result.success = true
        }
        else {
          result.errors.push(`Failed to uninstall CCR package: ${getErrorMessage(npmError)}`)
        }
      }
    }
    catch (error: unknown) {
      result.errors.push(`Failed to uninstall CCR: ${getErrorMessage(error)}`)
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
    catch (error: unknown) {
      if (getErrorMessage(error).includes('not found') || getErrorMessage(error).includes('not installed')) {
        result.warnings.push(i18n.t('uninstall:cclinePackageNotFound'))
        result.success = true
      }
      else {
        result.errors.push(`Failed to uninstall CCometixLine: ${getErrorMessage(error)}`)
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
          result.errors.push(i18n.t('uninstall:uninstallFailed', {
            codeType: i18n.t('common:claudeCode'),
            message: '',
          }))
        }
      }
      catch (npmError: unknown) {
        if (getErrorMessage(npmError).includes('not found') || getErrorMessage(npmError).includes('not installed')) {
          result.warnings.push(i18n.t('uninstall:claudeCodePackageNotFound'))
          result.success = true
        }
        else {
          result.errors.push(i18n.t('uninstall:uninstallFailed', {
            codeType: i18n.t('common:claudeCode'),
            message: `: ${getErrorMessage(npmError)}`,
          }))
        }
      }
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:uninstallFailed', {
        codeType: i18n.t('common:claudeCode'),
        message: `: ${getErrorMessage(error)}`,
      }))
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
    catch (error: unknown) {
      result.errors.push(`Failed to remove backups: ${getErrorMessage(error)}`)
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
      const relativeName = formatHomePath(zcfConfigPath, homedir())
      let cleanupFailed = false

      if (await pathExists(zcfConfigPath)) {
        const trashResult = await moveToTrash(zcfConfigPath)
        if (!trashResult[0]?.success) {
          cleanupFailed = true
          result.warnings.push(getZcfTrashWarning(
            relativeName,
            trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
          ))
        }
        else {
          result.removed.push(relativeName)
        }
        result.success = !cleanupFailed
      }
      else {
        result.warnings.push(i18n.t('uninstall:zcfConfigNotFound'))
        result.success = true
      }
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfConfigRemovalFailed', { error: getErrorMessage(error) }))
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

      const settings = readJsonConfig<Record<string, unknown>>(settingsPath) || {}
      let modified = false
      const claudeVscConfigPath = join(homedir(), '.claude', 'config.json')
      const claudeVscConfig = await pathExists(claudeVscConfigPath)
        ? asRecord(readJsonConfig<Record<string, unknown>>(claudeVscConfigPath))
        : null
      const hasZcfApiMarker = claudeVscConfig?.primaryApiKey === 'zcf'
      const zcfManagedEnvHashes = asRecord(claudeVscConfig?.zcfManagedEnvHashes)
      const zcfManagedSettingsFields = new Set(
        Array.isArray(claudeVscConfig?.zcfManagedSettingsFields)
          ? claudeVscConfig.zcfManagedSettingsFields.filter((field): field is string => typeof field === 'string')
          : [],
      )
      const zcfManagedSettingsHashes = asRecord(claudeVscConfig?.zcfManagedSettingsHashes)
      const env = asRecord(settings.env)
      const hasCompleteTemplateEnv = env !== null
        && Object.entries(ZCF_TEMPLATE_ENV_VALUES).every(([key, value]) => env[key] === value)

      if (env) {
        for (const key of Object.keys(env)) {
          const isTemplateValue = hasCompleteTemplateEnv
            && Object.prototype.hasOwnProperty.call(ZCF_TEMPLATE_ENV_VALUES, key)
            && env[key] === ZCF_TEMPLATE_ENV_VALUES[key]
          const isMarkedApiValue = hasZcfApiMarker
            && ZCF_API_ENV_KEYS.has(key)
            && typeof env[key] === 'string'
            && zcfManagedEnvHashes?.[key] === hashConfigValue(env[key])
          if (isTemplateValue || isMarkedApiValue) {
            delete env[key]
            result.removedConfigs.push(i18n.t('uninstall:zcfSettingsEnvRemoved', { key }))
            modified = true
          }
        }
        if (Object.keys(env).length === 0) {
          delete settings.env
          modified = true
        }
      }

      const outputStyle = typeof settings.outputStyle === 'string' ? settings.outputStyle : null
      if (outputStyle && (ZCF_OUTPUT_STYLE_NAMES as readonly string[]).includes(outputStyle)) {
        const stylePath = join(homedir(), '.claude', 'output-styles', `${outputStyle}.md`)
        const styleContent = await pathExists(stylePath) ? readTextFile(stylePath) : null
        if (styleContent && isZcfOutputStyleContent(outputStyle, styleContent)) {
          delete settings.outputStyle
          result.removedConfigs.push(i18n.t('uninstall:zcfOutputStyleRemoved'))
          modified = true
        }
      }

      const statusLine = asRecord(settings.statusLine)
      const statusLineHash = typeof zcfManagedSettingsHashes?.statusLine === 'string'
        ? zcfManagedSettingsHashes.statusLine
        : null
      const statusLineFingerprintMatches = statusLineHash !== null
        && statusLine !== null
        && statusLineHash === hashConfigValue(JSON.stringify(statusLine))
      if (statusLine?.command === '~/.claude/ccline/ccline'
        && zcfManagedSettingsFields.has('statusLine')
        && (statusLineFingerprintMatches
          || (statusLineHash === null && Object.keys(statusLine).length === 1))) {
        delete settings.statusLine
        result.removedConfigs.push(i18n.t('uninstall:zcfStatusLineRemoved'))
        modified = true
      }

      const permissions = asRecord(settings.permissions)
      if (permissions) {
        const allow = Array.isArray(permissions.allow) ? permissions.allow as unknown[] : null
        if (allow) {
          const zcfPermissions = new Set<string>(ZCF_PERMISSION_ALLOW)
          if (zcfManagedSettingsFields.has('permissions')) {
            const filteredAllow = allow.filter((permission: unknown) => {
              return typeof permission !== 'string' || !zcfPermissions.has(permission)
            })
            if (filteredAllow.length !== allow.length) {
              if (filteredAllow.length > 0)
                permissions.allow = filteredAllow
              else
                delete permissions.allow
              result.removedConfigs.push(i18n.t('uninstall:zcfPermissionsRemoved'))
              modified = true
            }
          }
          if (zcfManagedSettingsFields.has('permissions')
            && Object.keys(permissions).length === 0) {
            delete settings.permissions
            modified = true
          }
        }
      }

      if (zcfManagedSettingsFields.has('includeCoAuthoredBy')
        && settings.includeCoAuthoredBy === false) {
        delete settings.includeCoAuthoredBy
        result.removedConfigs.push(i18n.t('uninstall:zcfIncludeCoAuthoredByRemoved'))
        modified = true
      }

      const hooks = asRecord(settings.hooks)
      if (zcfManagedSettingsFields.has('hooks')
        && hooks && Object.keys(hooks).length === 0) {
        delete settings.hooks
        result.removedConfigs.push(i18n.t('uninstall:zcfHooksRemoved'))
        modified = true
      }

      if (modified)
        writeJsonConfig(settingsPath, settings)

      result.success = true
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfSettingsRemovalFailed', { error: getErrorMessage(error) }))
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

      const config = readJsonConfig<Record<string, unknown>>(claudeJsonPath) || {}
      let modified = false
      const mcpServers = asRecord(config.mcpServers)
      const zcfManagedMcpServers = asRecord(config.zcfManagedMcpServers)

      if (mcpServers && typeof mcpServers === 'object') {
        const zcfMcpIds = new Set(ZCF_MCP_SERVER_IDS.map(id => id.toLowerCase()))
        for (const key of Object.keys(mcpServers)) {
          const ownershipMarker = typeof zcfManagedMcpServers?.[key.toLowerCase()] === 'string'
            ? zcfManagedMcpServers[key.toLowerCase()] as string
            : undefined
          const server = mcpServers[key]
          const serverRecord = asRecord(server)
          const serverEnv = asRecord(serverRecord?.env)
          const isExaOwned = key.toLowerCase() === 'exa'
            && ownershipMarker !== undefined
            && typeof serverEnv?.EXA_API_KEY === 'string'
            && ownershipMarker === hashConfigValue(serverEnv.EXA_API_KEY)
          const isMarkedOwned = key.toLowerCase() !== 'exa' && ownershipMarker !== undefined
          if (zcfMcpIds.has(key.toLowerCase())
            && (isMarkedOwned || isExaOwned)
            && isZcfMcpServerConfig(key, server)) {
            delete mcpServers[key]
            result.removedConfigs.push(i18n.t('uninstall:zcfMcpServerRemoved', { key }))
            modified = true
          }
        }
        if (modified && Object.keys(mcpServers).length === 0) {
          delete config.mcpServers
        }
      }

      if (zcfManagedMcpServers) {
        const zcfMcpIds = new Set(ZCF_MCP_SERVER_IDS.map(id => id.toLowerCase()))
        let markerRemoved = false
        for (const key of Object.keys(zcfManagedMcpServers)) {
          if (zcfMcpIds.has(key.toLowerCase())) {
            delete zcfManagedMcpServers[key]
            markerRemoved = true
          }
        }
        if (markerRemoved) {
          if (Object.keys(zcfManagedMcpServers).length === 0)
            delete config.zcfManagedMcpServers
          else
            config.zcfManagedMcpServers = zcfManagedMcpServers
          modified = true
        }
      }

      if (modified)
        writeJsonConfig(claudeJsonPath, config)

      result.success = true
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfClaudeConfigRemovalFailed', { error: getErrorMessage(error) }))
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

      const config = readJsonConfig<Record<string, unknown>>(vscConfigPath) || {}
      const hasPrimaryApiMarker = config.primaryApiKey === 'zcf'
      const hasOwnershipMetadata = Array.isArray(config.zcfManagedSettingsFields)
        || asRecord(config.zcfManagedSettingsHashes) !== null
        || asRecord(config.zcfManagedEnvHashes) !== null
      if (hasPrimaryApiMarker || hasOwnershipMetadata) {
        if (hasPrimaryApiMarker)
          delete config.primaryApiKey
        delete config.zcfManagedEnvHashes
        delete config.zcfManagedSettingsFields
        delete config.zcfManagedSettingsHashes
        writeJsonConfig(vscConfigPath, config)
        if (hasPrimaryApiMarker)
          result.removedConfigs.push(i18n.t('uninstall:zcfPrimaryApiKeyRemoved'))
      }
      result.success = true
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfClaudeMarkerRemovalFailed', { error: getErrorMessage(error) }))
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
      let cleanupFailed = false
      if (isZcfLanguageDirectiveContent(content)) {
        const trashResult = await moveToTrash(claudeMdPath)
        if (!trashResult[0]?.success) {
          cleanupFailed = true
          result.warnings.push(getZcfTrashWarning(
            'CLAUDE.md',
            trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
          ))
        }
        else {
          result.removed.push('CLAUDE.md')
        }
      }
      else {
        const cleanedContent = stripZcfLanguageDirective(content)
        if (cleanedContent !== null) {
          writeFileSync(claudeMdPath, cleanedContent)
          result.removedConfigs.push(i18n.t('uninstall:zcfLanguageDirectiveRemoved'))
        }
      }
      result.success = !cleanupFailed
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfClaudeMdRemovalFailed', { error: getErrorMessage(error) }))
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
      let cleanupFailed = false
      for (const styleName of ZCF_OUTPUT_STYLE_NAMES) {
        const stylePath = join(outputStylesDir, `${styleName}.md`)
        if (!(await pathExists(stylePath)))
          continue

        const styleContent = readTextFile(stylePath)
        if (!styleContent || !isZcfOutputStyleContent(styleName, styleContent))
          continue

        const trashResult = await moveToTrash(stylePath)
        if (!trashResult[0]?.success) {
          cleanupFailed = true
          result.warnings.push(getZcfTrashWarning(
            `output-styles/${styleName}.md`,
            trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
          ))
        }
        else {
          result.removed.push(`output-styles/${styleName}.md`)
        }
      }
      result.success = !cleanupFailed
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfOutputStylesRemovalFailed', { error: getErrorMessage(error) }))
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
      let cleanupFailed = false
      for (const filePath of candidateFiles) {
        if (!(await pathExists(filePath)))
          continue

        const content = readTextFile(filePath)
        const isAgent = filePath.includes('/agents/')
        const isOwned = content !== null
          && (isAgent
            ? isZcfLegacyAgent(filePath, content)
            : isZcfLegacyCommand(filePath, content))
          && isZcfResourceContent(content)
        if (!isOwned)
          continue

        const trashResult = await moveToTrash(filePath)
        const displayPath = formatHomePath(filePath, homedir())
        if (!trashResult[0]?.success) {
          cleanupFailed = true
          result.warnings.push(getZcfTrashWarning(
            displayPath,
            trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
          ))
          continue
        }

        result.removed.push(displayPath)
      }
      result.success = !cleanupFailed
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfWorkflowRemovalFailed', { error: getErrorMessage(error) }))
    }

    return result
  }

  /**
   * Remove canonical global skill installations created for Claude Code.
   */
  async removeZcfGlobalSkills(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const skillRoots = [
      join(homedir(), '.claude', 'skills'),
      join(homedir(), '.agents', 'skills'),
    ]

    try {
      let cleanupFailed = false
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

          const entries = readdirSync(skillPath)
          if (entries.some(entry => entry !== 'SKILL.md'))
            continue

          const trashResult = await moveToTrash(skillPath)
          const displayPath = formatHomePath(skillPath, homedir())
          if (!trashResult[0]?.success) {
            cleanupFailed = true
            result.warnings.push(getZcfTrashWarning(
              displayPath,
              trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
            ))
            continue
          }
          result.removed.push(`${displayPath}/`)
        }
      }
      result.success = !cleanupFailed
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfSkillsRemovalFailed', { error: getErrorMessage(error) }))
    }

    return result
  }

  /**
   * Remove legacy ZCF preference files left by older releases.
   */
  async removeLegacyZcfConfigs(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()

    try {
      let cleanupFailed = false
      const legacyPaths = Array.isArray(LEGACY_ZCF_CONFIG_FILES) ? LEGACY_ZCF_CONFIG_FILES : []
      for (const legacyPath of legacyPaths) {
        if (!(await pathExists(legacyPath)))
          continue

        const trashResult = await moveToTrash(legacyPath)
        if (!trashResult[0]?.success) {
          cleanupFailed = true
          result.warnings.push(getZcfTrashWarning(
            formatHomePath(legacyPath, homedir()),
            trashResult[0]?.error || i18n.t('uninstall:zcfUnknownTrashError'),
          ))
        }
        else {
          result.removed.push(formatHomePath(legacyPath, homedir()))
        }
      }
      result.success = !cleanupFailed
    }
    catch (error: unknown) {
      result.errors.push(i18n.t('uninstall:zcfLegacyConfigRemovalFailed', { error: getErrorMessage(error) }))
    }

    return result
  }

  /**
   * Remove ZCF-managed Claude Code configuration only.
   * The Claude Code CLI, user settings, and backups are intentionally kept.
   */
  async uninstallZcfConfig(): Promise<UninstallResult> {
    const results: UninstallResult[] = []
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
        catch (error: unknown) {
          result.warnings.push(`Failed to remove ${dir.name}: ${getErrorMessage(error)}`)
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
        catch (error: unknown) {
          if (getErrorMessage(error).includes('not found') || getErrorMessage(error).includes('not installed')) {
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
            result.warnings.push(`Failed to uninstall ${pkg}: ${getErrorMessage(error)}`)
          }
        }
      }
    }
    catch (error: unknown) {
      result.errors.push(`Complete uninstall failed: ${getErrorMessage(error)}`)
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
      catch (error: unknown) {
        results.push({
          success: false,
          removed: [],
          removedConfigs: [],
          errors: [`Failed to execute ${item}: ${getErrorMessage(error)}`],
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
