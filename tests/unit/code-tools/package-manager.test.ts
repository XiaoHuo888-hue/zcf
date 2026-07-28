import { exec } from 'tinyexec'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getCodeToolDefinition } from '../../../src/code-tools'
import { updateCodeToolPackage } from '../../../src/code-tools/package-manager'

vi.mock('tinyexec', () => ({
  exec: vi.fn(),
}))
vi.mock('../../../src/utils/platform', () => ({
  commandExists: vi.fn(),
}))

describe('updateCodeToolPackage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('uses Homebrew when it owns the configured cask', async () => {
    vi.mocked(exec)
      .mockResolvedValueOnce({ exitCode: 0 } as any)
      .mockResolvedValueOnce({ exitCode: 0 } as any)

    await updateCodeToolPackage(getCodeToolDefinition('gemini'))

    expect(exec).toHaveBeenNthCalledWith(1, 'brew', ['list', '--cask', 'gemini-cli'])
    expect(exec).toHaveBeenNthCalledWith(2, 'brew', ['upgrade', '--cask', 'gemini-cli'])
  })

  it('falls back to npm when Homebrew does not own the package', async () => {
    vi.mocked(exec)
      .mockResolvedValueOnce({ exitCode: 1 } as any)
      .mockResolvedValueOnce({ exitCode: 0 } as any)

    await updateCodeToolPackage(getCodeToolDefinition('gemini'))

    expect(exec).toHaveBeenLastCalledWith('npm', [
      'install',
      '-g',
      '@google/gemini-cli@latest',
    ])
  })
})
