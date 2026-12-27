import { describe, expect, it } from 'vitest'

import { fileKind, viewKind } from './fileKinds'

describe('a file the browser types video/mp2t', () => {
  it('is text when its name is a TypeScript source, and a video otherwise', () => {
    expect(viewKind({ name: 'config.mts', mime: 'video/mp2t' })).toBe('text')
    expect(viewKind({ name: 'main.ts', mime: 'video/mp2t' })).toBe('text')
    expect(fileKind({ name: 'config.mts', mime: 'video/mp2t' })).toBe('docs')
    expect(viewKind({ name: 'take.m2ts', mime: 'video/mp2t' })).toBe('video')
    expect(viewKind({ name: 'clip.mp4', mime: 'video/mp4' })).toBe('video')
  })
})
