import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { deflateSync, crc32 } from 'node:zlib'

import { beforeAll, describe, expect, it } from 'vitest'

// The db module opens SQLite at import; point it at a throwaway directory before anything loads it.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-pictures-'))
process.env.DATA_DIR = tmp
process.env.BOARD_ENV = 'test'

let api: typeof import('./api').api
let pictures: typeof import('./pictures')
let uploads: typeof import('./uploads')
let pictureInfo: typeof import('./pictureSize').pictureInfo

beforeAll(async () => {
  api = (await import('./api')).api
  pictures = await import('./pictures')
  uploads = await import('./uploads')
  pictureInfo = (await import('./pictureSize')).pictureInfo
})

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}
/** A PNG with detail in it, so that its small copy really is smaller. */
function png(width: number, height: number, extra: Buffer[] = []) {
  const rows = Buffer.alloc(height * (1 + width * 3))
  let seed = 7
  for (let i = 0; i < rows.length; i++)
    rows[i] = i % (1 + width * 3) === 0 ? 0 : i % 7 ? 200 : (seed = (seed * 48271) % 2147483647) % 64
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', head),
    ...extra,
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const { resolve } = createRequire(import.meta.url)
interface Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
}
/** One of the picture codecs, given its WebAssembly as the worker gives it. */
async function codec<T>(module: string, wasm: string): Promise<T> {
  // The codecs hand pixels over as a browser's ImageData.
  globalThis.ImageData ??= class {
    constructor(
      public data: Uint8ClampedArray,
      public width: number,
      public height: number,
    ) {}
  } as unknown as typeof ImageData
  const m = (await import(/* @vite-ignore */ resolve(module))) as {
    default: T
    init: (w: WebAssembly.Module) => Promise<unknown>
  }
  await m.init(await WebAssembly.compile(fs.readFileSync(resolve(wasm))))
  return m.default
}
const encoded = async (type: 'jpeg' | 'webp', picture: Pixels) => {
  const wasm = type === 'jpeg' ? 'jpeg/codec/enc/mozjpeg_enc.wasm' : 'webp/codec/enc/webp_enc_simd.wasm'
  const encode = await codec<(p: Pixels, o: object) => Promise<ArrayBuffer>>(
    `@jsquash/${type}/encode.js`,
    `@jsquash/${wasm}`,
  )
  return Buffer.from(await encode(picture, { quality: 98 }))
}
const decoded = async (webp: Buffer) =>
  (
    await codec<(b: ArrayBuffer) => Promise<Pixels>>(
      '@jsquash/webp/decode.js',
      '@jsquash/webp/codec/dec/webp_dec.wasm',
    )
  )(new Uint8Array(webp).buffer)
/** A picture red on the left and blue on the right, with grain in it, so that a smaller copy really is smaller. */
function halves(width: number, height: number): Pixels {
  const data = new Uint8ClampedArray(width * height * 4)
  let seed = 7
  for (let i = 0; i < width * height; i++) {
    const grain = (seed = (seed * 48271) % 2147483647) % 90
    const left = i % width < width / 2
    data.set([left ? 160 + grain : grain / 2, grain / 2, left ? grain / 2 : 160 + grain, 255], i * 4)
  }
  return { data, width, height }
}

const upload = (name: string, bytes: Buffer, mime?: string) =>
  uploads.saveBase64(name, bytes.toString('base64'), 'enrique', mime)
const get = (id: number, query = '') =>
  api.handle(new Request(`http://localhost/api/uploads/${id}${query}`), 'enrique')

describe('smaller copies of a picture', () => {
  it('sends a small and a screen copy, and the file itself without a size', async () => {
    const original = png(1800, 900)
    const a = await upload('shot.png', original)
    for (const [size, width, height] of [
      ['small', 640, 320],
      ['screen', 1600, 800],
    ] as const) {
      const res = await get(a.id, `?size=${size}`)
      const bytes = Buffer.from(await res.arrayBuffer())
      expect(res.headers.get('content-type')).toBe('image/webp')
      expect(res.headers.get('cache-control')).toContain('immutable')
      expect(res.headers.get('content-length')).toBe(String(bytes.length))
      expect(bytes.length).toBeLessThan(original.length)
      expect(pictureInfo(bytes)).toMatchObject({ type: 'webp', width, height })
    }
    const whole = await get(a.id)
    expect(whole.headers.get('content-type')).toBe('image/png')
    expect(Buffer.from(await whole.arrayBuffer()).equals(original)).toBe(true)
  })

  it('makes them from a JPEG, one turned by its camera, and a WebP, the way up they are shown', async () => {
    const stored = halves(900, 600)
    const jpeg = await encoded('jpeg', stored)
    // Orientation 6: the camera was on its side, and what it stored on the left is the top of the picture.
    const exif = Buffer.from(
      'ffe1002245786966000049492a0008000000010012010300010000000600000000000000',
      'hex',
    )
    const turned = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
    for (const [name, mime, bytes, width, height] of [
      ['photo.jpg', 'image/jpeg', jpeg, 640, 427],
      ['turned.jpg', 'image/jpeg', turned, 427, 640],
      ['shot.webp', 'image/webp', await encoded('webp', stored), 640, 427],
    ] as const) {
      const a = await upload(name, bytes, mime)
      const res = await get(a.id, '?size=small')
      expect(res.headers.get('content-type'), name).toBe('image/webp')
      const copy = await decoded(Buffer.from(await res.arrayBuffer()))
      expect([copy.width, copy.height], name).toEqual([width, height])
      const at = (x: number, y: number) => {
        const i = 4 * (Math.floor(y * height) * width + Math.floor(x * width))
        return copy.data[i]! > copy.data[i + 2]! ? 'red' : 'blue'
      }
      expect(at(0.1, 0.1), name).toBe('red')
      expect(at(0.9, 0.9), name).toBe('blue')
      expect(at(0.9, 0.1), name).toBe(name === 'turned.jpg' ? 'red' : 'blue')
    }
  })

  it('names the size in what the page gets, and refuses a size it does not have', async () => {
    const a = await upload('shot.png', png(300, 200))
    expect(uploads.attachmentView(uploads.getAttachment(a.id))).toMatchObject({ width: 300, height: 200 })
    await expect(get(a.id, '?size=huge')).rejects.toMatchObject({ status: 400 })
  })

  it('sends the file itself when there is no smaller copy to make', async () => {
    const moving = png(900, 600, [chunk('acTL', Buffer.alloc(8))])
    const broken = png(900, 600).subarray(0, 400)
    for (const [name, bytes, mime] of [
      ['moving.png', moving, 'image/png'],
      ['broken.png', broken, 'image/png'],
      ['drawing.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'],
      ['tiny.png', png(4, 4), 'image/png'],
      ['notes.txt', Buffer.from('hello'), 'text/plain'],
    ] as const) {
      const a = await upload(name, bytes, mime)
      const res = await get(a.id, '?size=small')
      expect(res.status, name).toBe(200)
      expect(res.headers.get('content-type'), name).toBe(mime)
      expect(res.headers.get('cache-control'), name).toContain('immutable')
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes), name).toBe(true)
    }
  })

  it('sends the file, not to be kept, while the copy is not ready', async () => {
    const a = await upload('late.png', png(1700, 1000))
    expect(await pictures.pictureCopy(a, 'screen', 0)).toEqual({ kind: 'not-ready' })
    expect(await pictures.pictureCopy(a, 'screen', 60_000)).toMatchObject({ kind: 'copy' })
  })

  it('removes the copies with the upload', async () => {
    const a = await upload('gone.png', png(1000, 700))
    await (await get(a.id, '?size=small')).arrayBuffer()
    const kept = () => fs.readdirSync(path.join(tmp, 'pictures')).filter((f) => f.startsWith(a.storedAs))
    expect(kept()).toContain(`${a.storedAs}.small.webp`)
    await pictures.pictureCopy(a, 'screen', 60_000)
    const { removeFilesOf } = await import('./unattached')
    await removeFilesOf([a])
    expect(kept()).toEqual([])
  })
})

describe("a picture's header", () => {
  const u16 = (n: number) => Buffer.from([n >> 8, n & 255])
  const jpeg = (orientation?: number) => {
    const exif =
      orientation === undefined
        ? Buffer.alloc(0)
        : Buffer.concat([
            Buffer.from('4578696600004d4d002a000000080001011200030000000100', 'hex'),
            Buffer.from([orientation, 0, 0]),
          ])
    return Buffer.concat([
      Buffer.from('ffd8', 'hex'),
      ...(exif.length ? [Buffer.from('ffe1', 'hex'), u16(exif.length + 2), exif] : []),
      Buffer.from('ffc0001108', 'hex'),
      u16(3000),
      u16(4000),
      Buffer.alloc(12),
    ])
  }
  it('is read as the picture is shown', () => {
    expect(pictureInfo(jpeg())).toMatchObject({ type: 'jpeg', width: 4000, height: 3000 })
    expect(pictureInfo(jpeg(1))).toMatchObject({ width: 4000, height: 3000 })
    expect(pictureInfo(jpeg(6))).toMatchObject({ width: 3000, height: 4000 })
    expect(pictureInfo(Buffer.from('GIF89a\x40\x01\xf0\x00', 'latin1'))).toMatchObject({
      type: 'gif',
      width: 320,
      height: 240,
      animated: true,
    })
    expect(pictureInfo(Buffer.from('hello'))).toBeNull()
    expect(pictureInfo(Buffer.alloc(0))).toBeNull()
  })
})
