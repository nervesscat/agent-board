import { describe, expect, it } from 'vitest'

import { pickAllowed, pickResult } from './app/folderPick.mjs'

const BOARD = 'http://localhost:47100'

describe('pickResult: what the native folder dialog answered', () => {
  it('returns the picked folder', () => {
    expect(pickResult({ canceled: false, filePaths: ['/a/b'] })).toBe('/a/b')
  })

  it('returns null when the dialog was cancelled', () => {
    expect(pickResult({ canceled: true, filePaths: [] })).toBeNull()
  })

  it('returns null when nothing was chosen', () => {
    expect(pickResult({ canceled: false, filePaths: [] })).toBeNull()
  })
})

describe('pickAllowed: when the native folder dialog may open', () => {
  it('is true in local mode from the board’s own origin', () => {
    expect(pickAllowed({ mode: 'local', senderUrl: `${BOARD}/folders`, boardUrl: BOARD })).toBe(true)
  })

  it('is false in remote mode, even from the board’s own origin', () => {
    expect(pickAllowed({ mode: 'remote', senderUrl: `${BOARD}/folders`, boardUrl: BOARD })).toBe(false)
  })

  it('is false from a foreign origin', () => {
    expect(pickAllowed({ mode: 'local', senderUrl: 'https://evil.example/', boardUrl: BOARD })).toBe(false)
  })

  it('is false for a different port on the same host', () => {
    expect(pickAllowed({ mode: 'local', senderUrl: 'http://localhost:47101/', boardUrl: BOARD })).toBe(false)
  })

  it('is false when the sender has no origin or the URL does not parse', () => {
    expect(pickAllowed({ mode: 'local', senderUrl: '', boardUrl: BOARD })).toBe(false)
    expect(pickAllowed({ mode: 'local', senderUrl: 'file:///x.html', boardUrl: BOARD })).toBe(false)
  })
})
