import process from 'node:process'
import { beforeAll } from 'vitest'
import { initI18n } from '../src/i18n'

const testHome = process.env.ZCF_TEST_HOME
if (!testHome)
  throw new Error('ZCF_TEST_HOME must be provided by tests/global-setup.ts')

process.env.HOME = testHome
process.env.USERPROFILE = testHome
process.env.CODEX_HOME ||= `${testHome}/.codex`
process.env.CLAUDE_CONFIG_DIR ||= `${testHome}/.claude`

/**
 * Global test setup for i18n initialization
 * This ensures all tests have access to initialized i18n system
 */
beforeAll(async () => {
  // Initialize i18n system for test environment with English locale
  await initI18n('en')
})
