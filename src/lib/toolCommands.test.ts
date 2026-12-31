import { expect, it } from 'vitest'

import { fixLine } from './toolCommands'

it('writes the fix of a missing tool with its commands as code and its addresses as they are', () => {
  expect(fixLine('run gh auth login on this machine, then Check again')).toBe(
    'To fix: run `gh auth login` on this machine, then Check again.',
  )
  expect(fixLine('install the GitHub CLI (https://cli.github.com) and run gh auth login')).toBe(
    'To fix: install the GitHub CLI (https://cli.github.com) and run `gh auth login`.',
  )
})
