import { describe, expect, it } from 'vitest'
import { formatHomePath } from '../../../src/utils/uninstall-helpers'

describe('uninstall helpers', () => {
  describe('formatHomePath', () => {
    it('formats paths below a POSIX home directory', () => {
      expect(formatHomePath('/Users/mia/.codex/config.toml', '/Users/mia')).toBe('~/.codex/config.toml')
    })

    it('formats Windows paths using the same home-relative display', () => {
      expect(formatHomePath('C:\\Users\\Mia\\.codex\\config.toml', 'C:\\Users\\Mia')).toBe('~/.codex/config.toml')
    })

    it('does not shorten a path sharing only a home prefix', () => {
      expect(formatHomePath('/Users/miami/.codex/config.toml', '/Users/mia')).toBe('/Users/miami/.codex/config.toml')
    })
  })
})
