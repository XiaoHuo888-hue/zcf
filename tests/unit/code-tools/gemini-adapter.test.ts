import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createTimestampedBackup } from '../../../src/code-tools/backup'
import { geminiAdapter } from '../../../src/code-tools/gemini/adapter'
import { detectCodeTool, updateCodeToolPackage } from '../../../src/code-tools/package-manager'
import { installMissingCommonTemplates } from '../../../src/code-tools/template-installer'
import { executeInstallMethod, selectInstallMethod, uninstallCodeTool } from '../../../src/utils/installer'
import { selectAndInstallWorkflows } from '../../../src/utils/workflow-installer'
import { updateZcfConfig } from '../../../src/utils/zcf-config'

vi.mock('../../../src/code-tools/package-manager', () => ({
  detectCodeTool: vi.fn(),
  updateCodeToolPackage: vi.fn(),
}))
vi.mock('../../../src/code-tools/template-installer', () => ({
  installMissingCommonTemplates: vi.fn(),
}))
vi.mock('../../../src/code-tools/backup', () => ({
  createTimestampedBackup: vi.fn(),
}))
vi.mock('../../../src/utils/workflow-installer', () => ({
  selectAndInstallWorkflows: vi.fn(),
}))
vi.mock('../../../src/utils/installer', () => ({
  executeInstallMethod: vi.fn(),
  selectInstallMethod: vi.fn(),
  uninstallCodeTool: vi.fn(),
}))
vi.mock('../../../src/utils/prompts', () => ({
  resolveTemplateLanguage: vi.fn().mockResolvedValue('en'),
  resolveAiOutputLanguage: vi.fn().mockResolvedValue('en'),
}))
vi.mock('../../../src/utils/zcf-config', () => ({
  readZcfConfig: vi.fn().mockReturnValue(null),
  updateZcfConfig: vi.fn(),
}))
vi.mock('../../../src/i18n', () => ({
  i18n: {
    language: 'en',
    t: vi.fn((key: string) => key),
  },
}))

describe('gemini adapter vertical slice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(detectCodeTool).mockResolvedValue(true)
  })

  it('declares install, paths, aliases and skills metadata centrally', () => {
    expect(geminiAdapter.definition).toMatchObject({
      id: 'gemini',
      aliases: ['gm', 'gemini-cli'],
      skillsAgents: ['gemini-cli'],
      installation: {
        command: 'gemini',
        npmPackage: '@google/gemini-cli',
        homebrewCask: 'gemini-cli',
        supportedMethods: ['npm', 'homebrew'],
      },
    })
    expect(geminiAdapter.definition.paths.memoryFile).toMatch(/\.gemini\/GEMINI\.md$/)
  })

  it('initializes templates and workflows through adapter metadata', async () => {
    await geminiAdapter.init({ skipPrompt: true }, { lang: 'en', skipPrompt: true })

    expect(installMissingCommonTemplates).toHaveBeenCalledWith(geminiAdapter.definition)
    expect(selectAndInstallWorkflows).toHaveBeenCalledWith('en', undefined, 'gemini')
    expect(updateZcfConfig).toHaveBeenCalledWith(expect.objectContaining({
      templateLang: 'en',
      aiOutputLang: 'en',
      codeToolType: 'gemini',
    }))
  })

  it('uses the shared installer without a Gemini branch in core code', async () => {
    vi.mocked(detectCodeTool).mockResolvedValue(false)
    vi.mocked(selectInstallMethod).mockResolvedValue('homebrew')
    vi.mocked(executeInstallMethod).mockResolvedValue(true)

    await geminiAdapter.init({}, { lang: 'en' })

    expect(selectInstallMethod).toHaveBeenCalledWith('gemini')
    expect(executeInstallMethod).toHaveBeenCalledWith('homebrew', 'gemini')
  })

  it('updates the CLI package through the shared package updater', async () => {
    await geminiAdapter.updateTools?.(true, { lang: 'en', skipPrompt: true })

    expect(updateCodeToolPackage).toHaveBeenCalledWith(geminiAdapter.definition)
  })

  it('returns without configuration when interactive installation is cancelled', async () => {
    vi.mocked(detectCodeTool).mockResolvedValue(false)
    vi.mocked(selectInstallMethod).mockResolvedValue(null)

    await geminiAdapter.init({}, { lang: 'en' })

    expect(executeInstallMethod).not.toHaveBeenCalled()
    expect(installMissingCommonTemplates).not.toHaveBeenCalled()
  })

  it('throws the translated installation failure', async () => {
    vi.mocked(detectCodeTool).mockResolvedValue(false)
    vi.mocked(executeInstallMethod).mockResolvedValue(false)

    await expect(
      geminiAdapter.init({ skipPrompt: true }, { lang: 'en' }),
    ).rejects.toThrow('installation:installFailed')
  })

  it('updates workflows and the installed package through the lifecycle adapter', async () => {
    await geminiAdapter.update({ skipPrompt: true }, { lang: 'en' })

    expect(updateCodeToolPackage).toHaveBeenCalledWith(geminiAdapter.definition)
    expect(installMissingCommonTemplates).toHaveBeenCalledWith(geminiAdapter.definition)
  })

  it('uninstalls only when Gemini is installed', async () => {
    await geminiAdapter.uninstall({}, { lang: 'en' })
    expect(uninstallCodeTool).toHaveBeenCalledWith('gemini')

    vi.clearAllMocks()
    vi.mocked(detectCodeTool).mockResolvedValue(false)
    await geminiAdapter.uninstall({}, { lang: 'en' })
    expect(uninstallCodeTool).not.toHaveBeenCalled()
  })

  it('backs up files in the adapter home and skips tool updates when absent', async () => {
    vi.mocked(createTimestampedBackup).mockReturnValue('/tmp/backup')
    const configFile = geminiAdapter.definition.paths.configFiles[0]!
    await expect(geminiAdapter.backup?.(configFile)).resolves.toBe('/tmp/backup')
    expect(createTimestampedBackup).toHaveBeenCalledWith(configFile, geminiAdapter.definition.paths.homeDir)

    vi.mocked(detectCodeTool).mockResolvedValue(false)
    await geminiAdapter.updateTools?.(true, { lang: 'en' })
    expect(updateCodeToolPackage).not.toHaveBeenCalled()
  })
})
