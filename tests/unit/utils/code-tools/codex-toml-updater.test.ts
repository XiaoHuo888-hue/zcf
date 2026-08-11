import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/utils/fs-operations', () => ({
  ensureDir: vi.fn(),
  exists: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}))

const { exists, readFile, writeFile } = await import('../../../../src/utils/fs-operations')
const { hashConfigValue } = await import('../../../../src/utils/config-ownership')
const { upsertCodexProvider } = await import('../../../../src/utils/code-tools/codex-toml-updater')

const mockExists = vi.mocked(exists)
const mockReadFile = vi.mocked(readFile)
const mockWriteFile = vi.mocked(writeFile)

describe('upsertCodexProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockExists.mockReturnValue(true)
  })

  it('marks a newly created provider as ZCF-managed', () => {
    mockExists.mockReturnValue(false)
    mockReadFile.mockReturnValue('')

    upsertCodexProvider('custom-provider', {
      id: 'custom-provider',
      name: 'Custom Provider',
      baseUrl: 'https://example.com/v1',
      wireApi: 'responses',
      tempEnvKey: 'CUSTOM_PROVIDER_API_KEY',
      requiresOpenaiAuth: false,
    })

    const writtenContent = mockWriteFile.mock.calls.at(-1)?.[1] as string
    expect(writtenContent).toContain('[model_providers.custom-provider]')
    expect(writtenContent).toContain('# ZCF managed provider: custom-provider')
  })

  it('does not claim an existing unmarked provider', () => {
    mockReadFile.mockReturnValue(`[model_providers.personal-provider]
name = "Personal Provider"
base_url = "https://personal.example.com/v1"
wire_api = "responses"
temp_env_key = "PERSONAL_API_KEY"
`)

    upsertCodexProvider('personal-provider', {
      id: 'personal-provider',
      name: 'Updated Personal Provider',
      baseUrl: 'https://personal.example.com/v1',
      wireApi: 'responses',
      tempEnvKey: 'PERSONAL_API_KEY',
      requiresOpenaiAuth: false,
    })

    const writtenContent = mockWriteFile.mock.calls.at(-1)?.[1] as string
    expect(writtenContent).not.toContain('# ZCF managed provider: personal-provider')
  })

  it('fingerprints credentials for newly created providers', () => {
    mockExists.mockReturnValue(false)
    mockReadFile.mockReturnValue('')

    upsertCodexProvider('custom-provider', {
      id: 'custom-provider',
      name: 'Custom Provider',
      baseUrl: 'https://example.com/v1',
      wireApi: 'responses',
      tempEnvKey: 'CUSTOM_PROVIDER_API_KEY',
      requiresOpenaiAuth: false,
    }, 'provider-secret')

    const writtenContent = mockWriteFile.mock.calls.at(-1)?.[1] as string
    expect(writtenContent).toContain(`# ZCF managed provider: custom-provider ${hashConfigValue('provider-secret')}`)
  })
})
