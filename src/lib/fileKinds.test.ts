import { describe, expect, it } from 'vitest'

import { fileKind, isPicture, viewKind } from './fileKinds'

describe('a file the browser types video/mp2t', () => {
  it('is text when its name is a TypeScript source, and a video otherwise', () => {
    expect(viewKind({ name: 'config.mts', mime: 'video/mp2t' })).toBe('text')
    expect(viewKind({ name: 'main.ts', mime: 'video/mp2t' })).toBe('text')
    expect(fileKind({ name: 'config.mts', mime: 'video/mp2t' })).toBe('docs')
    expect(viewKind({ name: 'take.m2ts', mime: 'video/mp2t' })).toBe('video')
    expect(viewKind({ name: 'clip.mp4', mime: 'video/mp4' })).toBe('video')
  })
})

describe('a picture no browser but Safari draws', () => {
  it('is a file to open elsewhere, and stays among the images', () => {
    for (const mime of [
      'image/heic',
      'image/heif',
      'image/tiff',
      'image/vnd.adobe.photoshop',
      'image/x-canon-cr2',
    ]) {
      expect(isPicture({ mime })).toBe(false)
      expect(viewKind({ mime, name: 'photo' })).toBe('file')
      expect(fileKind({ mime, name: 'photo' })).toBe('image')
    }
  })

  it('is not every other picture', () => {
    for (const mime of [
      'image/png',
      'image/svg+xml',
      'image/avif',
      'image/x-icon',
      'image/vnd.microsoft.icon',
      'image/*',
    ])
      expect(viewKind({ mime, name: 'picture' })).toBe('image')
  })
})
