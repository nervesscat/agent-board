import { describe, expect, it } from 'vitest'

import { type RunConfigInput, runConfigProblem, runSlug } from './runs'

const run = (name: string): RunConfigInput => ({
  name,
  type: 'preview',
  install: '',
  build: '',
  start: 'node server.js',
  env: {},
  port: null,
  copyData: false,
  healthPath: '/',
})

describe('the folder of a run, from its name', () => {
  it('keeps names in Latin letters readable, and gives names in other scripts folders of their own', () => {
    expect(runSlug('Web App')).toBe('web-app')
    expect(runSlug(' 前端 ')).toBe(runSlug('前端'))
    expect(runSlug('前端')).not.toBe(runSlug('后端'))
    expect(runSlug('前端')).not.toBe('run')
    expect(runSlug('العربية')).not.toBe(runSlug('前端'))
    expect(runSlug('Café')).toMatch(/^caf-[0-9a-f]+$/)
    expect(runSlug('Café')).not.toBe(runSlug('Caf'))
  })

  it('refuses a name only where its folder is taken, and says which run has it', () => {
    expect(runConfigProblem(run('后端'), [{ name: '前端' }])).toBeNull()
    expect(runConfigProblem(run('run'), [{ name: '前端' }])).toBeNull()
    expect(runConfigProblem(run('前端'), [{ name: '前端' }])).toBe(
      'name: the repo already has a run named 前端',
    )
    expect(runConfigProblem(run('WEB'), [{ name: 'web' }])).toBe('name: the repo already has a run named web')
  })
})
