#!/usr/bin/env node
// Writes every icon of the board and of the desktop app from the one drawing in src/lib/brandMark.ts.
// A file cannot follow the look on the page, so these keep the toy board's colours. Run it after a change there,
// and commit what it writes:
//
//   node scripts/brand-icons.mjs
//
// Each size is drawn on its own by the browser Playwright installs, never scaled from another: up to 32 px the
// small drawing, from 48 px the large one.
//   public/favicon.svg, favicon-32.png    the tab: the small drawing on its own green board, so it reads on a
//                                         light and on a dark tab bar.
//   public/apple-touch-icon.png           the phone: a full opaque square with the drawing inside the middle, as
//                                         iOS cuts the corners itself.
//   desktop/app/icon.png, icon.ico        the window and Windows (shortcut, taskbar, installer): a shape of its
//                                         own on nothing.
//   desktop/app/tray.png                  the tray, on both systems: the small drawing.
//   desktop/linux/icons                   one file per hicolor size, the same shape: a board with a visible side.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { chromium } from '@playwright/test'

import { FILE_GROUND, FILE_MARK, FILE_MARK_LARGE, FILE_PIECES, markSvg } from '../src/lib/brandMark.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const write = (file, data) => {
  fs.writeFileSync(path.join(root, file), data)
  console.log(file)
}

const browser = await chromium.launch()
const page = await browser.newPage()

/** One drawing as a PNG of `size` px, transparent where it draws nothing. */
async function png(drawing, size) {
  await page.setViewportSize({ width: size, height: size })
  const image = Buffer.from(markSvg(drawing)).toString('base64')
  await page.setContent(
    `<style>*{margin:0}img{display:block}</style><img width="${size}" height="${size}" src="data:image/svg+xml;base64,${image}">`,
  )
  return page.screenshot({ omitBackground: true })
}
const mark = (size) => png(size < 48 ? FILE_MARK : FILE_MARK_LARGE, size)

/** An image of an .ico below 256 px: a 32 bit bitmap, bottom row first, then its 1 bit mask (all zero: alpha says it). */
async function bitmap(size) {
  const image = (await mark(size)).toString('base64')
  const rgba = await page.evaluate(
    async ([src, side]) => {
      const picture = new Image()
      picture.src = src
      await picture.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: side, height: side })
      const context = canvas.getContext('2d')
      context.drawImage(picture, 0, 0)
      return [...context.getImageData(0, 0, side, side).data]
    },
    [`data:image/png;base64,${image}`, size],
  )
  const head = Buffer.alloc(40)
  head.writeUInt32LE(40, 0)
  head.writeInt32LE(size, 4)
  head.writeInt32LE(size * 2, 8)
  head.writeUInt16LE(1, 12)
  head.writeUInt16LE(32, 14)
  const pixels = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = rgba.slice((y * size + x) * 4, (y * size + x) * 4 + 4)
      pixels.set([b, g, r, a], ((size - 1 - y) * size + x) * 4)
    }
  return Buffer.concat([head, pixels, Buffer.alloc(Math.ceil(size / 32) * 4 * size)])
}

/** A Windows .ico: a 6 byte header, a 16 byte entry per image, then the images. */
function ico(images) {
  const head = Buffer.alloc(6 + 16 * images.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(images.length, 4)
  let offset = head.length
  images.forEach(({ size, data }, i) => {
    const at = 6 + 16 * i
    // A side of 256 does not fit in the byte: it is written as 0.
    head.writeUInt8(size % 256, at)
    head.writeUInt8(size % 256, at + 1)
    head.writeUInt16LE(1, at + 4)
    head.writeUInt16LE(32, at + 6)
    head.writeUInt32LE(data.length, at + 8)
    head.writeUInt32LE(offset, at + 12)
    offset += data.length
  })
  return Buffer.concat([head, ...images.map((image) => image.data)])
}

write('public/favicon.svg', markSvg(FILE_MARK))
write('public/favicon-32.png', await mark(32))
write(
  'public/apple-touch-icon.png',
  await png(
    `<rect width="64" height="64" fill="${FILE_GROUND}"/><g transform="translate(7.7 9.5) scale(.76)">${FILE_PIECES}</g>`,
    180,
  ),
)
write('desktop/app/icon.png', await mark(256))
write('desktop/app/tray.png', await mark(32))
// Bitmaps, and a PNG for 256 px alone: the format every version of Windows and the installer's maker read.
const sizes = []
for (const size of [16, 20, 24, 32, 40, 48, 64]) sizes.push({ size, data: await bitmap(size) })
sizes.push({ size: 256, data: await mark(256) })
write('desktop/app/icon.ico', ico(sizes))
for (const size of [16, 24, 32, 48, 64, 128, 256])
  write(`desktop/linux/icons/${size}x${size}.png`, await mark(size))

await browser.close()
