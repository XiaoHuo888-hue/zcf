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
const { hashConfigValue, markZcfSystemPrompt } = await import('../../src/utils/config-ownership')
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
      mockReadJsonConfig.mockImplementation((filePath: string) => {
        if (filePath.endsWith('/config.json')) {
          return {
            primaryApiKey: 'zcf',
            zcfManagedEnvHashes: {
              ANTHROPIC_API_KEY: hashConfigValue('zcf-key'),
              ANTHROPIC_BASE_URL: hashConfigValue('https://example.com'),
            },
          }
        }
        return {
          env: {
            ANTHROPIC_API_KEY: 'zcf-key',
            ANTHROPIC_BASE_URL: 'https://example.com',
            USER_ENV: 'keep',
          },
          outputStyle: 'engineer-professional',
          permissions: { allow: ['Bash', 'UserTool'] },
          customSetting: true,
        }
      })
      mockReadFileSync.mockReturnValue(`---
name: engineer-professional
description: ZCF style
---

# Engineer Professional Output Style

## Style Overview

ZCF style content.
`)

      const result = await new ZcfUninstaller().removeZcfSettings()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude/settings.json', {
        env: {
          USER_ENV: 'keep',
        },
        permissions: { allow: ['UserTool'] },
        customSetting: true,
      })
      expect(result.removedConfigs).toEqual(expect.arrayContaining([
        'uninstall:zcfSettingsEnvRemoved',
        'uninstall:zcfOutputStyleRemoved',
        'uninstall:zcfPermissionsRemoved',
      ]))
    })

    it('removes known ZCF MCP servers but preserves custom servers', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        mcpServers: {
          context7: {
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp@latest'],
            env: {},
          },
          personal: { command: 'custom' },
        },
        hasCompletedOnboarding: true,
        customApiKeyResponses: { approved: ['keep-me'], rejected: [] },
        zcfManagedMcpServers: { context7: 'managed' },
      })

      const result = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude.json', {
        mcpServers: { personal: { command: 'custom' } },
        hasCompletedOnboarding: true,
        customApiKeyResponses: { approved: ['keep-me'], rejected: [] },
      })
      expect(result.removedConfigs).toEqual(expect.arrayContaining([
        'uninstall:zcfMcpServerRemoved',
      ]))
    })

    it('preserves a ZCF MCP server after user adds custom fields', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        mcpServers: {
          context7: {
            command: 'npx',
            args: ['-y', '@upstash/context7-mcp@latest'],
            env: {},
            customField: 'keep',
          },
        },
      })

      const result = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('preserves a same-name custom MCP server and built-in output styles', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        env: { DISABLE_TELEMETRY: '1', USER_ENV: 'keep' },
        mcpServers: {
          context7: { command: 'node', args: ['custom-context7.js'] },
        },
        outputStyle: 'learning',
      })

      const settingsResult = await new ZcfUninstaller().removeZcfSettings()
      const mcpResult = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(settingsResult.success).toBe(true)
      expect(mcpResult.success).toBe(true)
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('preserves an unmarked Exa MCP server even when its shape matches ZCF', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        mcpServers: {
          exa: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', 'exa-mcp-server@latest'],
            env: { EXA_API_KEY: 'user-owned-key' },
          },
        },
      })

      const result = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('removes an Exa MCP server only with its ownership fingerprint', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockReturnValue({
        mcpServers: {
          exa: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', 'exa-mcp-server@latest'],
            env: { EXA_API_KEY: 'zcf-owned-key' },
          },
        },
        zcfManagedMcpServers: { exa: hashConfigValue('zcf-owned-key') },
      })

      const result = await new ZcfUninstaller().removeZcfClaudeConfig()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude.json', {})
    })

    it('removes ZCF template fields after official login preserves their ownership marker', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockImplementation((filePath: string) => {
        if (filePath.endsWith('/config.json'))
          return { zcfManagedSettingsFields: ['includeCoAuthoredBy', 'hooks'] }
        return { includeCoAuthoredBy: false, hooks: {}, customSetting: 'keep' }
      })

      const result = await new ZcfUninstaller().removeZcfSettings()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.claude/settings.json', {
        customSetting: 'keep',
      })
    })

    it('removes the symlink before its canonical global skill directory', async () => {
      mockPathExists.mockImplementation(async (filePath: string) => {
        return filePath.endsWith('/init-project') || filePath.endsWith('/init-project/SKILL.md')
      })
      mockReadFileSync.mockReturnValue(`---
name: init-project
description: ZCF skill
disable-model-invocation: true
---
`)

      const result = await new ZcfUninstaller().removeZcfGlobalSkills()

      expect(result.success).toBe(true)
      expect(mockMoveToTrash.mock.calls.slice(0, 2)).toEqual([
        ['/home/user/.claude/skills/init-project'],
        ['/home/user/.agents/skills/init-project'],
      ])
    })

    it('preserves API environment values changed after ZCF setup', async () => {
      mockPathExists.mockResolvedValue(true as any)
      mockReadJsonConfig.mockImplementation((filePath: string) => {
        if (filePath.endsWith('/config.json')) {
          return {
            primaryApiKey: 'zcf',
            zcfManagedEnvHashes: {
              ANTHROPIC_API_KEY: hashConfigValue('original-key'),
              ANTHROPIC_BASE_URL: hashConfigValue('https://original.example.com'),
            },
          }
        }
        return {
          env: {
            ANTHROPIC_API_KEY: 'user-key',
            ANTHROPIC_BASE_URL: 'https://user.example.com',
          },
        }
      })

      const result = await new ZcfUninstaller().removeZcfSettings()

      expect(result.success).toBe(true)
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('strips the ZCF language directive while preserving appended user content', async () => {
      mockPathExists.mockImplementation(async (filePath: string) => filePath === '/home/user/.claude/CLAUDE.md')
      mockReadFileSync.mockReturnValue('Always respond in English\n\n# User instructions\nKeep this content.\n')

      const result = await new ZcfUninstaller().removeZcfClaudeMd()

      expect(result.success).toBe(true)
      expect(mockMoveToTrash).not.toHaveBeenCalled()
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.claude/CLAUDE.md',
        '# User instructions\nKeep this content.\n',
      )
      expect(result.removedConfigs).toContain('uninstall:zcfLanguageDirectiveRemoved')
    })

    it('recognizes ZCF output styles with CRLF line endings', async () => {
      mockPathExists.mockImplementation(async (filePath: string) => filePath === '/home/user/.claude/output-styles/engineer-professional.md')
      mockReadFileSync.mockReturnValue(`---\r
name: engineer-professional\r
description: ZCF style\r
---\r
\r
# Engineer Professional Output Style\r
\r
## Style Overview\r
\r
ZCF style content.\r
`)

      const result = await new ZcfUninstaller().removeZcfOutputStyles()

      expect(result.success).toBe(true)
      expect(mockMoveToTrash).toHaveBeenCalledWith('/home/user/.claude/output-styles/engineer-professional.md')
    })
  })

  describe('codex', () => {
    it('removes marked ZCF API and MCP sections while preserving user sections', async () => {
      const configContent = `# --- model provider added by ZCF ---
model = "gpt-5.2"
model_provider = "zcf-provider"

[model_providers.zcf-provider]
# ZCF managed provider: zcf-provider ${hashConfigValue('zcf-secret')}
name = "ZCF Provider"
temp_env_key = "ZCF_PROVIDER_API_KEY"

[model_providers.personal-provider]
name = "Personal Provider"
temp_env_key = "PERSONAL_API_KEY"

# --- MCP servers added by ZCF ---
[mcp_servers.context7]
# ZCF managed MCP: context7
command = "npx"
args = ["-y", "@upstash/context7-mcp@latest"]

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
        'zcf-provider': 'zcf-secret',
        'OPENAI_API_KEY': 'zcf-secret',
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
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[model_providers.personal-provider]'),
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

    it('preserves user MCP sections appended after the ZCF marker', async () => {
      const configContent = `# --- MCP servers added by ZCF ---
[mcp_servers.context7]
# ZCF managed MCP: context7
command = "npx"
args = ["-y", "@upstash/context7-mcp@latest"]

[mcp_servers.personal]
command = "my-mcp"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[mcp_servers.personal]\ncommand = "my-mcp"'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[mcp_servers.context7]'),
      )
    })

    it('preserves a ZCF MCP section after user adds custom fields', async () => {
      const configContent = `# --- MCP servers added by ZCF ---
[mcp_servers.context7]
# ZCF managed MCP: context7
command = "npx"
args = ["-y", "@upstash/context7-mcp@latest"]
custom = "keep"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[mcp_servers.context7]\n# ZCF managed MCP: context7\ncommand = "npx"'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('custom = "keep"'),
      )
    })

    it('recognizes the Codex-specific Serena context while cleaning ZCF MCP config', async () => {
      const configContent = `[mcp_servers.serena]
# ZCF managed MCP: serena
command = "uvx"
args = ["--from", "git+https://github.com/oraios/serena", "serena", "start-mcp-server", "--context", "codex", "--enable-web-dashboard", "false"]
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[mcp_servers.serena]'),
      )
    })

    it('recognizes the canonical DeepWiki command form while cleaning ZCF MCP config', async () => {
      const configContent = `[mcp_servers.mcp-deepwiki]
# ZCF managed MCP: mcp-deepwiki
command = "mcp-deepwiki"
startup_timeout_sec = 30
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[mcp_servers.mcp-deepwiki]'),
      )
    })

    it('recognizes case-sensitive MCP IDs such as Playwright', async () => {
      const configContent = `[mcp_servers.Playwright]
# ZCF managed MCP: Playwright
command = "npx"
args = ["-y", "@playwright/mcp@latest"]
env = {}
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[mcp_servers.Playwright]'),
      )
    })

    it('preserves an unmarked Exa MCP section even when its shape matches ZCF', async () => {
      const configContent = `[mcp_servers.exa]
command = "npx"
args = ["-y", "exa-mcp-server@latest"]
env = {EXA_API_KEY = "user-owned-key"}
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).not.toHaveBeenCalled()
    })

    it('removes an Exa MCP section only with its ownership fingerprint', async () => {
      const configContent = `# --- MCP servers added by ZCF ---
[mcp_servers.exa]
# ZCF managed MCP: exa ${hashConfigValue('zcf-owned-key')}
command = "npx"
args = ["-y", "exa-mcp-server@latest"]
env = {EXA_API_KEY = "zcf-owned-key"}
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[mcp_servers.exa]'),
      )
    })

    it('preserves an unmarked provider with ZCF legacy fixed id', async () => {
      const configContent = `model_provider = "official-auth-token"

[model_providers.official-auth-token]
name = "Personal Provider"
temp_env_key = "PERSONAL_API_KEY"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).not.toHaveBeenCalled()
    })

    it('preserves a same-name custom MCP service after the ZCF marker', async () => {
      const configContent = `# --- MCP servers added by ZCF ---
[mcp_servers.serena]
command = "custom-serena"
args = ["custom"]
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[mcp_servers.serena]\ncommand = "custom-serena"'),
      )
    })

    it('removes arbitrary providers carrying a ZCF ownership marker', async () => {
      const configContent = `model = "gpt-5.2"
model_provider = "custom-provider"

[model_providers.custom-provider]
# ZCF managed provider: custom-provider ${hashConfigValue('zcf-secret')}
name = "Custom Provider"
temp_env_key = "CUSTOM_PROVIDER_API_KEY"

[model_providers.personal-provider]
name = "Personal Provider"
temp_env_key = "PERSONAL_API_KEY"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml') || filePath.endsWith('/auth.json'))
      mockReadFileSync.mockReturnValue(configContent)
      mockReadJsonConfig.mockReturnValue({
        CUSTOM_PROVIDER_API_KEY: 'zcf-secret',
        OPENAI_API_KEY: 'zcf-secret',
        PERSONAL_API_KEY: 'personal-secret',
      })

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[model_providers.custom-provider]'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[model_providers.personal-provider]'),
      )
      expect(mockWriteJsonConfig).toHaveBeenCalledWith('/home/user/.codex/auth.json', {
        PERSONAL_API_KEY: 'personal-secret',
      })
    })

    it('preserves a provider credential changed after ZCF wrote its fingerprint', async () => {
      const configContent = `model_provider = "custom-provider"

[model_providers.custom-provider]
# ZCF managed provider: custom-provider ${hashConfigValue('old-secret')}
name = "Custom Provider"
temp_env_key = "CUSTOM_PROVIDER_API_KEY"
`
      mockPathExists.mockImplementation((filePath: string) => Promise.resolve(
        filePath.endsWith('/config.toml') || filePath.endsWith('/auth.json'),
      ))
      mockReadFileSync.mockReturnValue(configContent)
      mockReadJsonConfig.mockReturnValue({
        CUSTOM_PROVIDER_API_KEY: 'new-user-secret',
        OPENAI_API_KEY: 'new-user-secret',
      })

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[model_providers.custom-provider]'),
      )
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('preserves unmarked providers and unrelated OPENAI_API_KEY credentials', async () => {
      const configContent = `model = "gpt-5.2"
model_provider = "personal-provider"

[model_providers.personal-provider]
name = "Personal Provider"
temp_env_key = "PERSONAL_API_KEY"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml') || filePath.endsWith('/auth.json'))
      mockReadFileSync.mockReturnValue(configContent)
      mockReadJsonConfig.mockReturnValue({
        PERSONAL_API_KEY: 'personal-secret',
        OPENAI_API_KEY: 'personal-openai-secret',
      })

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).not.toHaveBeenCalled()
      expect(mockWriteJsonConfig).not.toHaveBeenCalled()
    })

    it('preserves the selected user model when another provider is ZCF-managed', async () => {
      const configContent = `model = "user-model"
model_provider = "personal-provider"

[model_providers.personal-provider]
name = "Personal Provider"
temp_env_key = "PERSONAL_API_KEY"

[model_providers.zcf-provider]
# ZCF managed provider: zcf-provider
name = "ZCF Provider"
temp_env_key = "ZCF_PROVIDER_API_KEY"
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath.endsWith('/config.toml'))
      mockReadFileSync.mockReturnValue(configContent)

      const result = await new CodexUninstaller().removeZcfManagedConfig()

      expect(result.success).toBe(true)
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('model = "user-model"\nmodel_provider = "personal-provider"'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.not.stringContaining('[model_providers.zcf-provider]'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/config.toml',
        expect.stringContaining('[model_providers.personal-provider]'),
      )
    })

    it('keeps user AGENTS.md and prompts while removing only ZCF-owned legacy files', async () => {
      mockPathExists.mockImplementation(async (filePath: string) => {
        return filePath === '/home/user/.codex/AGENTS.md'
          || filePath === '/home/user/.codex/prompts'
          || filePath.endsWith('/workflow.md')
          || filePath.endsWith('/personal.md')
      })
      mockReadFileSync.mockImplementation((filePath: any) => {
        if (filePath.endsWith('/AGENTS.md'))
          return '# My instructions\n\nKeep this file.\n'
        if (filePath.endsWith('/workflow.md'))
          return '# Workflow\n\n/zcf:workflow <TASK_DESCRIPTION>\n'
        return '# Personal prompt\n'
      })

      const uninstaller = new CodexUninstaller()
      const promptResult = await uninstaller.removeZcfSystemPrompt()
      const workflowResult = await uninstaller.removeZcfWorkflow()

      expect(promptResult.success).toBe(true)
      expect(promptResult.removed).toEqual([])
      expect(workflowResult.success).toBe(true)
      expect(workflowResult.removed).toEqual(['prompts/workflow.md'])
      expect(mockMoveToTrash).toHaveBeenCalledWith('/home/user/.codex/prompts/workflow.md')
      expect(mockMoveToTrash).not.toHaveBeenCalledWith('/home/user/.codex/AGENTS.md')
    })

    it('removes an exactly fingerprinted ZCF AGENTS.md', async () => {
      const prompt = markZcfSystemPrompt('# ZCF system prompt\n')
      mockPathExists.mockImplementation(async (filePath: string) => filePath === '/home/user/.codex/AGENTS.md')
      mockReadFileSync.mockReturnValue(prompt)

      const result = await new CodexUninstaller().removeZcfSystemPrompt()

      expect(result.success).toBe(true)
      expect(mockMoveToTrash).toHaveBeenCalledWith('/home/user/.codex/AGENTS.md')
    })

    it('preserves an AGENTS.md after user content is appended to a ZCF prompt', async () => {
      const prompt = `${markZcfSystemPrompt('# ZCF system prompt\n\n**Most Important:Always respond in English**\n')}
# User instructions
Keep this content.
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath === '/home/user/.codex/AGENTS.md')
      mockReadFileSync.mockReturnValue(prompt)

      const result = await new CodexUninstaller().removeZcfSystemPrompt()

      expect(result.success).toBe(true)
      expect(mockMoveToTrash).not.toHaveBeenCalled()
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/AGENTS.md',
        expect.stringContaining('# User instructions\nKeep this content.'),
      )
      expect(mockWriteFileSync).toHaveBeenCalledWith(
        '/home/user/.codex/AGENTS.md',
        expect.not.stringContaining('ZCF managed system prompt'),
      )
    })

    it('preserves a markerless output-style-shaped AGENTS.md', async () => {
      const prompt = `---
name: engineer-professional
---

# Engineer Professional Output Style

## Style Overview

User-owned content.
`
      mockPathExists.mockImplementation(async (filePath: string) => filePath === '/home/user/.codex/AGENTS.md')
      mockReadFileSync.mockReturnValue(prompt)

      const result = await new CodexUninstaller().removeZcfSystemPrompt()

      expect(result.success).toBe(true)
      expect(result.removed).toEqual([])
      expect(mockMoveToTrash).not.toHaveBeenCalled()
      expect(mockWriteFileSync).not.toHaveBeenCalled()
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
      vi.spyOn(uninstaller, 'removeZcfSystemPrompt').mockResolvedValue({
        success: true,
        removed: [],
        removedConfigs: [],
        errors: [],
        warnings: [],
      })
      vi.spyOn(uninstaller, 'removeZcfWorkflow').mockResolvedValue({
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
