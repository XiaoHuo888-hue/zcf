import type {
  CodeToolAdapter,
  CodeToolContext,
  CodeToolInitOptions,
  CodeToolUninstallOptions,
  CodeToolUpdateOptions,
} from '../types'
import { version } from '../../../package.json'
import { getCodeToolDefinition } from '../definitions'

const definition = getCodeToolDefinition('codex')

function toCodexInitOptions(options: CodeToolInitOptions): Record<string, unknown> {
  const hasApiConfigs = Boolean(options.apiConfigs || options.apiConfigsFile)
  const apiMode = hasApiConfigs
    ? 'skip'
    : options.apiType === 'auth_token'
      ? 'official'
      : options.apiType === 'api_key'
        ? 'custom'
        : options.apiType === 'skip'
          ? 'skip'
          : options.skipPrompt
            ? 'skip'
            : undefined

  const customApiConfig = (!hasApiConfigs && options.apiType === 'api_key' && options.apiKey)
    ? {
        type: 'api_key' as const,
        token: options.apiKey,
        baseUrl: options.apiUrl,
        model: options.apiModel,
      }
    : undefined

  const selectedWorkflows = Array.isArray(options.workflows)
    ? options.workflows
    : typeof options.workflows === 'string'
      ? [options.workflows]
      : options.workflows === true
        ? []
        : undefined

  return {
    aiOutputLang: options.aiOutputLang,
    skipPrompt: options.skipPrompt,
    configAction: options.configAction,
    apiMode,
    customApiConfig,
    workflows: options.workflows === false ? false : selectedWorkflows,
    systemPromptStyle: options.outputStyles === false ? false : undefined,
  }
}

export const codexAdapter: CodeToolAdapter = {
  definition,

  async detectInstalled() {
    const { isCodexInstalled } = await import('../../utils/code-tools/codex')
    return isCodexInstalled()
  },

  async init(options: CodeToolInitOptions) {
    const { runCodexFullInit } = await import('../../utils/code-tools/codex')
    const { i18n } = await import('../../i18n')
    const { readZcfConfig, updateZcfConfig } = await import('../../utils/zcf-config')
    const ansis = (await import('ansis')).default
    const zcfConfig = readZcfConfig()
    const configLang = options.configLang
      ?? zcfConfig?.templateLang
      ?? (i18n.language as 'zh-CN' | 'en')
    const resolvedAiOutputLang = await runCodexFullInit(toCodexInitOptions(options))
    updateZcfConfig({
      version,
      preferredLang: i18n.language as 'zh-CN' | 'en',
      templateLang: configLang,
      aiOutputLang: resolvedAiOutputLang
        ?? options.aiOutputLang
        ?? zcfConfig?.aiOutputLang
        ?? 'en',
      codeToolType: definition.id,
    })
    console.log(ansis.green(i18n.t('codex:setupComplete')))
    return resolvedAiOutputLang
  },

  async update(options: CodeToolUpdateOptions) {
    const { runCodexUpdate } = await import('../../utils/code-tools/codex')
    const { readZcfConfig, updateZcfConfig } = await import('../../utils/zcf-config')

    await runCodexUpdate(false, options.skipPrompt ?? false)
    const preferredLang = options.configLang || readZcfConfig()?.preferredLang
    updateZcfConfig({
      version,
      ...(preferredLang ? { preferredLang } : {}),
      codeToolType: definition.id,
    })
  },

  async uninstall(_options: CodeToolUninstallOptions, _ctx: CodeToolContext) {
    const { runCodexUninstall } = await import('../../utils/code-tools/codex')
    await runCodexUninstall()
  },

  async backup(file) {
    const { createTimestampedBackup } = await import('../backup')
    return createTimestampedBackup(file, definition.paths.homeDir)
  },

  async checkUpdates() {
    const { checkCodexUpdate } = await import('../../utils/code-tools/codex')
    const info = await checkCodexUpdate()
    return {
      hasUpdate: info.needsUpdate,
      currentVersion: info.currentVersion ?? undefined,
      latestVersion: info.latestVersion ?? undefined,
    }
  },

  async updateTools(skipPrompt: boolean) {
    const { runCodexUpdate } = await import('../../utils/code-tools/codex')
    await runCodexUpdate(false, skipPrompt)
  },

  providers: {
    async importDefinitions(definitions) {
      const { importCodexProviderDefinitions } = await import('./providers')
      await importCodexProviderDefinitions(definitions)
    },
  },

  configurations: {
    async list() {
      const { listCodexProviders, readCodexConfig } = await import('../../utils/code-tools/codex')
      const config = readCodexConfig()
      return (await listCodexProviders()).map(provider => ({
        id: provider.id,
        name: provider.name,
        isActive: provider.id === config?.modelProvider && !config?.modelProviderCommented,
        description: provider.baseUrl,
      }))
    },
    async switch(target) {
      const { switchCodexProvider } = await import('../../utils/code-tools/codex')
      await switchCodexProvider(target)
    },
    async displayList() {
      const { listCodexProvidersWithDisplay } = await import('../configuration-ui')
      await listCodexProvidersWithDisplay()
    },
    async interactiveSwitch() {
      const { handleCodexInteractiveSwitch } = await import('../configuration-ui')
      await handleCodexInteractiveSwitch()
    },
  },
}
