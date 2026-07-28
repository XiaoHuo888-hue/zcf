import type { CodeToolDefinition } from './types'
import { exec } from 'tinyexec'
import { commandExists } from '../utils/platform'

export async function detectCodeTool(definition: CodeToolDefinition): Promise<boolean> {
  return commandExists(definition.installation.command)
}

export async function updateCodeToolPackage(definition: CodeToolDefinition): Promise<void> {
  if (definition.installation.homebrewCask) {
    try {
      const result = await exec('brew', ['list', '--cask', definition.installation.homebrewCask])
      if (result.exitCode === 0) {
        await exec('brew', ['upgrade', '--cask', definition.installation.homebrewCask])
        return
      }
    }
    catch {
      // Fall back to npm when Homebrew is unavailable or does not own the package.
    }
  }

  await exec('npm', ['install', '-g', `${definition.installation.npmPackage}@latest`])
}
