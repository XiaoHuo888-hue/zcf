import type { SupportedLang } from '../constants'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathExists } from 'fs-extra'
import { join } from 'pathe'
import { exec } from 'tinyexec'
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

const ZCF_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'DISABLE_TELEMETRY',
  'DISABLE_ERROR_REPORTING',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'MCP_TIMEOUT',
] as const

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
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        }
        result.removed.push(relativeName)
        result.success = true
      }
      else {
        result.warnings.push(i18n.t('uninstall:zcfConfigNotFound'))
        result.success = true
      }
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF config: ${error.message}`)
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

      if (settings.env && typeof settings.env === 'object') {
        for (const key of ZCF_ENV_KEYS) {
          if (Object.prototype.hasOwnProperty.call(settings.env, key)) {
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

      if (Object.prototype.hasOwnProperty.call(settings, 'outputStyle')) {
        delete settings.outputStyle
        result.removedConfigs.push('outputStyle from settings.json')
        modified = true
      }

      if (settings.statusLine?.command?.includes('ccline')) {
        delete settings.statusLine
        result.removedConfigs.push('CCometixLine statusLine from settings.json')
        modified = true
      }

      if (settings.permissions?.allow && Array.isArray(settings.permissions.allow)) {
        const zcfPermissions = new Set<string>(ZCF_PERMISSION_ALLOW)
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
        if (settings.permissions && Object.keys(settings.permissions).length === 0) {
          delete settings.permissions
          modified = true
        }
      }

      if (settings.includeCoAuthoredBy === false) {
        delete settings.includeCoAuthoredBy
        result.removedConfigs.push('includeCoAuthoredBy from settings.json')
        modified = true
      }

      if (settings.hooks && typeof settings.hooks === 'object' && Object.keys(settings.hooks).length === 0) {
        delete settings.hooks
        result.removedConfigs.push('hooks from settings.json')
        modified = true
      }

      if (modified)
        writeJsonConfig(settingsPath, settings)

      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF settings: ${error.message}`)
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
          if (zcfMcpIds.has(key.toLowerCase())) {
            delete mcpServers[key]
            result.removedConfigs.push(`ZCF MCP server ${key} from .claude.json`)
            modified = true
          }
        }
        if (Object.keys(mcpServers).length === 0) {
          delete config.mcpServers
          modified = true
        }
      }

      if (config.hasCompletedOnboarding === true) {
        delete config.hasCompletedOnboarding
        result.removedConfigs.push('hasCompletedOnboarding from .claude.json')
        modified = true
      }

      if (config.customApiKeyResponses) {
        delete config.customApiKeyResponses
        result.removedConfigs.push('customApiKeyResponses from .claude.json')
        modified = true
      }

      if (modified)
        writeJsonConfig(claudeJsonPath, config)

      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF Claude configuration: ${error.message}`)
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
      result.errors.push(`Failed to remove ZCF Claude marker: ${error.message}`)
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

      const content = String(readFileSync(claudeMdPath, 'utf8')).trim()
      if (/^Always respond in .+$/i.test(content)) {
        const trashResult = await moveToTrash(claudeMdPath)
        if (!trashResult[0]?.success)
          result.warnings.push(trashResult[0]?.error || 'Failed to move to trash')
        result.removed.push('CLAUDE.md')
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF CLAUDE.md: ${error.message}`)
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

        const trashResult = await moveToTrash(stylePath)
        if (!trashResult[0]?.success)
          result.warnings.push(trashResult[0]?.error || `Failed to move ${styleName} to trash`)
        result.removed.push(`output-styles/${styleName}.md`)
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF output styles: ${error.message}`)
    }

    return result
  }

  /**
   * Remove canonical global skill installations created for Claude Code.
   */
  async removeZcfGlobalSkills(): Promise<UninstallResult> {
    const result = createEmptyUninstallResult()
    const globalSkillsDir = join(homedir(), '.agents', 'skills')

    try {
      for (const skillName of getAllWorkflowSkillNames()) {
        const skillPath = join(globalSkillsDir, skillName)
        if (!(await pathExists(skillPath)))
          continue

        const trashResult = await moveToTrash(skillPath)
        if (!trashResult[0]?.success)
          result.warnings.push(trashResult[0]?.error || `Failed to move ${skillName} to trash`)
        result.removed.push(`~/.agents/skills/${skillName}/`)
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove ZCF global skills: ${error.message}`)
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
          result.warnings.push(trashResult[0]?.error || 'Failed to move legacy ZCF config to trash')
        result.removed.push(legacyPath.replace(homedir(), '~'))
      }
      result.success = true
    }
    catch (error: any) {
      result.errors.push(`Failed to remove legacy ZCF configs: ${error.message}`)
    }

    return result
  }

  /**
   * Remove ZCF-managed Claude Code configuration only.
   * The Claude Code CLI, user settings, and backups are intentionally kept.
   */
  async uninstallZcfConfig(): Promise<UninstallResult> {
    const results = await Promise.all([
      this.removeZcfSettings(),
      this.removeZcfClaudeConfig(),
      this.removeZcfClaudeVscConfig(),
      this.removeZcfClaudeMd(),
      this.removeZcfOutputStyles(),
      this.removeWorkflowSkills(),
      this.removeCustomAgents(),
      this.removeZcfGlobalSkills(),
      this.removeZcfConfig(),
      this.removeLegacyZcfConfigs(),
    ])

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
