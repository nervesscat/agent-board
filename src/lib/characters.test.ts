import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { gridStep } from '#/components/FacePicker'
import { characterPicture } from './characterPictures'
import { CHARACTERS, characterOf, isCharacter, nextCharacter } from './characters'

describe('the characters', () => {
  it('are 20, each with its two pictures', () => {
    expect(new Set(CHARACTERS).size).toBe(20)
    for (const c of CHARACTERS) {
      for (const side of [64, 256])
        expect(fs.existsSync(path.resolve(`src/assets/characters/${c}-${side}.webp`)), c).toBe(true)
      expect(characterPicture(c, 'small')).not.toBe(characterPicture(c, 'large'))
    }
  })

  it('are handed out free ones first, and the least used once all are taken', () => {
    const taken: string[] = []
    for (let i = 0; i < 20; i++) taken.push(nextCharacter(taken))
    expect(new Set(taken).size).toBe(20)
    expect(nextCharacter(['die', 'pawn'])).toBe('ball')
    expect(nextCharacter([...CHARACTERS, 'die', 'ball'])).toBe('pawn')
    // One a newer version stored is nobody's here.
    expect(nextCharacter(['dragon'])).toBe('die')
  })

  it('fall back by the id for a key the board does not know, the same every time', () => {
    expect(characterOf({ id: 3, character: 'cat' })).toBe('cat')
    expect(characterOf({ id: 23, character: '' })).toBe(CHARACTERS[3])
    expect(characterOf({ id: 23, character: 'dragon' })).toBe(CHARACTERS[3])
    expect(isCharacter('toString')).toBe(false)
  })

  it('are walked with the arrows as a grid of five columns', () => {
    expect(gridStep('ArrowRight', 0)).toBe(1)
    expect(gridStep('ArrowDown', 3)).toBe(8)
    expect(gridStep('ArrowUp', 3)).toBe(3)
    expect(gridStep('ArrowRight', 19)).toBe(19)
    expect(gridStep('End', 4)).toBe(19)
    expect(gridStep('Enter', 4)).toBeUndefined()
  })

  it('bring no 3D into a page: three.js is imported in src/characters only, and that only when one moves', () => {
    const files = fs
      .readdirSync('src', { recursive: true, encoding: 'utf8' })
      .filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))
      .map((f) => ({ f: f.replaceAll(path.sep, '/'), text: fs.readFileSync(path.join('src', f), 'utf8') }))
    const three = files.filter(({ text }) => /from 'three|import\('three/.test(text)).map(({ f }) => f)
    expect(three.length).toBeGreaterThan(0)
    expect(three.filter((f) => !f.startsWith('characters/'))).toEqual([])
    const users = files.filter(
      ({ f, text }) => !f.startsWith('characters/') && text.includes('#/characters/'),
    )
    expect(users.map(({ f }) => f)).toEqual(['components/LivelyCharacter.tsx'])
    expect(users[0]!.text).not.toMatch(/from '#\/characters/)
  })
})
