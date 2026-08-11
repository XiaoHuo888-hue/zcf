import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
}))

vi.mock('fs-extra', () => ({
  pathExists: vi.fn(),
}))

vi.mock('tinyexec', () => ({
  exec: vi.fn(),
}))

vi.mock('pathe', () => ({
  join: (...parts: string[]) => parts.join('/'),
}))

vi.mock('node:os', () => ({
  homedir: () => '/home/user',
}))

vi.mock('../../src/config/workflows', () => ({
  getAllWorkflowSkillNames: () => ['init-project', 'workflow'],
}))

vi.mock('../../src/constants', () => ({
  LEGACY_ZCF_CONFIG_FILES: ['/home/user/.claude/.zcf-config.json'],
  SETTINGS_FILE: '/home/user/.claude/settings.json',
  ZCF_CONFIG_FILE: '/home/user/.ufomiao/zcf/config.toml',
  CODEX_AGENTS_FILE: '/home/user/.codex/AGENTS.md',
  CODEX_AUTH_FILE: '/home/user/.codex/auth.json',
  CODEX_CONFIG_FILE: '/home/user/.codex/config.toml',
  CODEX_DIR: '/home/user/.codex',
  CODEX_PROMPTS_DIR: '/home/user/.codex/prompts',
}))

vi.mock('../../src/i18n', () => ({
  i18n: {
    t: vi.fn((key: string) => key),
  },
}))

vi.mock('../../src/utils/json-config', () => ({
  readJsonConfig: vi.fn(),
  writeJsonConfig: vi.fn(),
}))

vi.mock('../../src/utils/trash', () => ({
  moveToTrash: vi.fn().mockResolvedValue([{ success: true }]),
}))

const { pathExists } = await import('fs-extra')
const { readFileSync, writeFileSync } = await import('node:fs')
const { readJsonConfig, writeJsonConfig } = await import('../../src/utils/json-config')
const { moveToTrash } = await import('../../src/utils/trash')
const { ZcfUninstaller } = await import('../../src/utils/uninstaller')
const { CodexUninstaller } = await import('../../src/utils/code-tools/codex-uninstaller')

const mockPathExists = vi.mocked(pathExists)
const mockReadFileSync = vi.mocked(readFileSync)
const mockWriteFileSync = vi.mocked(writeFileSync)
const mockReadJsonConfig = vi.mocked(readJsonConfig)
const mockWriteJsonConfig = vi.mocked(writeJsonConfig)
const mockMoveToTrash = vi.mocked(moveToTrash)

describe('zcf-only uninstall', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPathExists.mockResolvedValue(false as any)
    mockMoveToTrash.mockResolvedValue([{ success: true, path: 'test' }])
  })

  describe('claude code', () => {
    it('removes ZCF-managed settings while preserving user settings', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        env: {
          ANTHROPIC_API_KEY: 'zcf-key',
          ANTHROPIC_BASE_URL: 'https://example.com',
          USER_ENV: 'keep',
        },
        outputStyle: 'engineer-professional',
        permissions: { allow: ['Bash', 'UserTool'] },
        customSetting: true,
      })

      const result = await new ZcfUninstaller().removeZcfSettings()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude/settings.json', {
        env: { USER_ENV: 'keep' },
        permissions: { allow: ['UserTool'] },
        customSetting: true,
      })
      expect(result.removedConfigs).toEqual(expect.arrayContaining([
        'settings.json env.ANTHROPIC_API_KEY',
        'settings.json env.ANTHROPIC_BASE_URL',
        'outputStyle from settings.json',
        'ZCF permissions from settings.json',
      ]))
    })

    it('removes known ZCF MCP servers but preserves custom servers', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        mcpServers: {
          context7: { command: 'npx' },
          personal: { command: 'custom' },
        },
        hasCompletedOnboarding: true,
      })

      const result = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude.json', {
        mcpServers: { personal: { command: 'custom' } },
      })
      expect(result.removedConfigs).toEqual(expect.arrayContaining([
        'ZCF MCP server context7 from .claude.json',
        'hasCompletedOnboarding from .claude.json',
      ]))
    })
  })

  describe('codex', () => {
    it('removes marked ZCF API and MCP sections while preserving user sections', async () => {
      const configContent = `# --- model provider added by ZCF ---
model = "gpt-5.2"
model_provider = "zcf-provider"

[model_providers.zcf-provider]
name = "ZCF Provider"
temp_env_key = "ZCF_PROVIDER_API_KEY"

# --- MCP servers added by ZCF ---
[mcp_servers.context7]
command = "npx"

# --- User custom configuration ---
[custom]
value = "keep"

[mcp_servers.personal]
command = "custom"
`
      mockPathExists.mockImplementation(async (path: string) => {
        return path.endsWith('/config.toml') || path.endsWith('/auth.json')
      })
      mockReadFileSync.mockReturnValue(configContent)
      mockReadJsonConfig.mockReturnValue({
        'ZCF_PROVIDER_API_KEY': 'zcf-secret',
        'zcf-provider': 'zcf-secret-2',
        'OPENAI_API_KEY': 'zcf-openai-secret',
        'USER_API_KEY': 'keep',
      })

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[custom]\nvalue = "keep"'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('model_providers.zcf-provider'),
      )
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.codex/auth.json', {
        USER_API_KEY: 'keep',
      })
      expect(result.removedConfigs).toEqual(expect.arrayContaining([
        'codex:zcfApiConfigRemoved',
        'codex:zcfMcpConfigRemoved',
        'codex:zcfAuthConfigRemoved',
      ]))
    })

    it('keeps the Codex CLI and backups in ZCF-only mode', async () => {
      const uninstaller = new CodexUninstaller()
      const uninstallCliPackage = vi.spyOn(uninstaller, 'uninstallCliPackage')
      const removeBackups = vi.spyOn(uninstaller, 'removeBackups')
      vi.spyOn(uninstaller, 'removeZcfManagedConfig').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })
      vi.spyOn(uninstaller, 'removeSystemPrompt').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })
      vi.spyOn(uninstaller, 'removeWorkflow').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })
      vi.spyOn(uninstaller, 'removeZcfGlobalSkills').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })
      vi.spyOn(uninstaller, 'removeZcfGlobalConfig').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })

      const result = await uninstaller.uninstallZcfConfig()

      expect(result.success).toBe(true)
      expect(uninstallCliPackage).not.toHaveBeenCalled()
      expect(removeBackups).not.toHaveBeenCalled()
    })
  })
})
