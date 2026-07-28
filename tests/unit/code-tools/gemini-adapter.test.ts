import { beforeEach, describe, expect, it, vi } from 'vitest'
import { geminiAdapter } from '../../../src/code-tools/gemini/adapter'
import { detectCodeTool, updateCodeToolPackage } from '../../../src/code-tools/package-manager'
import { installMissingCommonTemplates } from '../../../src/code-tools/template-installer'
import { executeInstallMethod, selectInstallMethod } from '../../../src/utils/installer'
import { selectAndInstallWorkflows } from '../../../src/utils/workflow-installer'
import { updateZcfConfig } from '../../../src/utils/zcf-config'

vi.mock('../../../src/code-tools/package-manager', () => ({
  detectCodeTool: vi.fn(),
  updateCodeToolPackage: vi.fn(),
}))
vi.mock('../../../src/code-tools/template-installer', () => ({
  installMissingCommonTemplates: vi.fn(),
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
})
