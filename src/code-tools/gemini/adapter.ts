import type { AiOutputLanguage, SupportedLang } from '../../constants'
import type {
  CodeToolAdapter,
  CodeToolContext,
  CodeToolInitOptions,
  CodeToolUninstallOptions,
  CodeToolUpdateOptions,
} from '../types'
import { version } from '../../../package.json'
import { getCodeToolDefinition } from '../definitions'
import {
  detectCodeTool,
  updateCodeToolPackage,
} from '../package-manager'

const definition = getCodeToolDefinition('gemini')

async function resolveLanguages(
  options: CodeToolInitOptions | CodeToolUpdateOptions,
): Promise<{ configLang: SupportedLang, aiOutputLang: AiOutputLanguage | string }> {
  const { i18n } = await import('../../i18n')
  const { readZcfConfig } = await import('../../utils/zcf-config')
  const { resolveAiOutputLanguage, resolveTemplateLanguage } = await import('../../utils/prompts')
  const config = readZcfConfig()
  return {
    configLang: await resolveTemplateLanguage(options.configLang, config, options.skipPrompt),
    aiOutputLang: await resolveAiOutputLanguage(
      i18n.language as SupportedLang,
      options.aiOutputLang,
      config,
      options.skipPrompt,
    ),
  }
}

async function installGeminiWorkflows(options: CodeToolInitOptions | CodeToolUpdateOptions): Promise<void> {
  const { installMissingCommonTemplates } = await import('../template-installer')
  const { selectAndInstallWorkflows } = await import('../../utils/workflow-installer')
  const { updateZcfConfig } = await import('../../utils/zcf-config')
  const { configLang, aiOutputLang } = await resolveLanguages(options)
  installMissingCommonTemplates(definition)
  await selectAndInstallWorkflows(configLang, undefined, definition.id)
  updateZcfConfig({
    version,
    templateLang: configLang,
    aiOutputLang,
    codeToolType: definition.id,
  })
}

export const geminiAdapter: CodeToolAdapter = {
  definition,

  async detectInstalled() {
    return detectCodeTool(definition)
  },

  async init(options: CodeToolInitOptions) {
    if (!await detectCodeTool(definition)) {
      const { executeInstallMethod, selectInstallMethod } = await import('../../utils/installer')
      const method = options.skipPrompt
        ? 'npm'
        : await selectInstallMethod(definition.id)
      if (!method)
        return

      const installed = await executeInstallMethod(method, definition.id)
      if (!installed) {
        const { i18n } = await import('../../i18n')
        throw new Error(i18n.t('installation:installFailed'))
      }
    }
    await installGeminiWorkflows(options)
  },

  async update(options: CodeToolUpdateOptions) {
    if (await detectCodeTool(definition))
      await updateCodeToolPackage(definition)
    await installGeminiWorkflows(options)
  },

  async uninstall(_options: CodeToolUninstallOptions, _ctx: CodeToolContext) {
    if (await detectCodeTool(definition)) {
      const { uninstallCodeTool } = await import('../../utils/installer')
      await uninstallCodeTool(definition.id)
    }
  },

  async backup(file) {
    const { createTimestampedBackup } = await import('../backup')
    return createTimestampedBackup(file, definition.paths.homeDir)
  },

  async updateTools() {
    if (await detectCodeTool(definition))
      await updateCodeToolPackage(definition)
  },
}
