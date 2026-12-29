import fs from 'node:fs'

import { describe, expect, it } from 'vitest'

import { MARK, MARK_VIEW_BOX, markSvg } from './brandMark'

/** The width and height a PNG says it has. */
const pngSize = (data: Buffer) => [data.readUInt32BE(16), data.readUInt32BE(20)]

describe('the logo and its copies', () => {
  it('is the tab icon as scripts/brand-icons.mjs writes it', () => {
    expect(fs.readFileSync('public/favicon.svg', 'utf8')).toBe(markSvg(MARK))
    expect(markSvg(MARK)).toContain(`viewBox="${MARK_VIEW_BOX}"`)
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
