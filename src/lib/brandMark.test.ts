import fs from 'node:fs'

import { describe, expect, it } from 'vitest'

import { FILE_MARK, FILE_MARK_LARGE, MARK_VIEW_BOX, markSvg, PAGE_MARK, PAGE_MARK_LARGE } from './brandMark'

/** The width and height a PNG says it has. */
const pngSize = (data: Buffer) => [data.readUInt32BE(16), data.readUInt32BE(20)]

describe('the logo and its copies', () => {
  it('takes every colour from the look on a page, and none in a file', () => {
    const colours = (drawing: string) =>
      [...drawing.matchAll(/(?:fill|stroke)="([^"]+)"/g)].map((m) => m[1]).filter((c) => c !== 'none')
    for (const drawing of [PAGE_MARK, PAGE_MARK_LARGE])
      for (const colour of colours(drawing)) expect(colour).toMatch(/^var\(--mark-[a-z-]+\)$/)
    for (const drawing of [FILE_MARK, FILE_MARK_LARGE])
      for (const colour of colours(drawing)) expect(colour).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('is the tab icon as scripts/brand-icons.mjs writes it', () => {
    expect(fs.readFileSync('public/favicon.svg', 'utf8')).toBe(markSvg(FILE_MARK))
    expect(markSvg(FILE_MARK)).toContain(`viewBox="${MARK_VIEW_BOX}"`)
  })

  it('has every size the phone, the tray and the applications menu ask for', () => {
    for (const [file, size] of [
      ['public/favicon-32.png', 32],
      ['public/apple-touch-icon.png', 180],
      ['desktop/app/tray.png', 32],
      ['desktop/app/icon.png', 256],
      ...[16, 24, 32, 48, 64, 128, 256].map((n) => [`desktop/linux/icons/${n}x${n}.png`, n] as const),
    ] as const)
      expect(pngSize(fs.readFileSync(file)), file).toEqual([size, size])
  })

  it('has every size Windows asks for in one file: bitmaps, and a PNG for 256 px', () => {
    const ico = fs.readFileSync('desktop/app/icon.ico')
    expect([ico.readUInt16LE(0), ico.readUInt16LE(2)]).toEqual([0, 1])
    const images = Array.from({ length: ico.readUInt16LE(4) }, (_, i) => {
      const at = 6 + 16 * i
      const [length, offset] = [ico.readUInt32LE(at + 8), ico.readUInt32LE(at + 12)]
      return { size: ico.readUInt8(at) || 256, data: ico.subarray(offset, offset + length) }
    })
    expect(images.map((image) => image.size)).toEqual([16, 20, 24, 32, 40, 48, 64, 256])
    for (const { size, data } of images) {
      if (size === 256) expect(pngSize(data)).toEqual([256, 256])
      else
        expect([data.readUInt32LE(0), data.readInt32LE(4), data.readInt32LE(8)]).toEqual([40, size, size * 2])
    }
  })
})
