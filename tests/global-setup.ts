import {
  mkdirSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

export default function setup(): () => void {
  const realHome = homedir()
  const testRoot = mkdtempSync(join(tmpdir(), 'zcf-vitest-'))
  const testHome = join(testRoot, 'home')
  mkdirSync(testHome, { recursive: true })

  const isolatedEnvironment = {
    HOME: testHome,
    USERPROFILE: testHome,
    CODEX_HOME: join(testHome, '.codex'),
    CLAUDE_CONFIG_DIR: join(testHome, '.claude'),
    XDG_CONFIG_HOME: join(testHome, '.config'),
    XDG_CACHE_HOME: join(testHome, '.cache'),
    npm_config_cache: join(testHome, '.npm', 'cache'),
    NPM_CONFIG_CACHE: join(testHome, '.npm', 'cache'),
    npm_config_prefix: join(testHome, '.npm-global'),
    NPM_CONFIG_PREFIX: join(testHome, '.npm-global'),
    npm_config_userconfig: join(testHome, '.npmrc'),
    NPM_CONFIG_USERCONFIG: join(testHome, '.npmrc'),
    HOMEBREW_CACHE: join(testHome, '.cache', 'Homebrew'),
    HOMEBREW_TEMP: join(testHome, '.cache', 'Homebrew', 'tmp'),
    HOMEBREW_NO_AUTO_UPDATE: '1',
    ZCF_TEST_HOME: testHome,
    ZCF_TEST_REAL_HOME: realHome,
  }
  const originalEnvironment = new Map(
    Object.keys(isolatedEnvironment).map(key => [key, process.env[key]]),
  )

  for (const [key, value] of Object.entries(isolatedEnvironment))
    process.env[key] = value

  return () => {
    for (const [key, value] of originalEnvironment) {
      if (value === undefined)
        delete process.env[key]
      else
        process.env[key] = value
    }

    rmSync(testRoot, { recursive: true, force: true })
  }
}
