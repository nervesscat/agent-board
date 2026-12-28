import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { deflateSync, crc32 } from 'node:zlib'

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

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
function png(width: number, height: number, extra: Buffer[] = [], alpha = false) {
  const pixel = alpha ? 4 : 3
  const rows = Buffer.alloc(height * (1 + width * pixel))
  let seed = 7
  for (let i = 0; i < rows.length; i++)
    rows[i] = i % (1 + width * pixel) === 0 ? 0 : i % 7 ? 200 : (seed = (seed * 48271) % 2147483647) % 64
  const head = Buffer.alloc(13)
  head.writeUInt32BE(width, 0)
  head.writeUInt32BE(height, 4)
  head.set([8, alpha ? 6 : 2, 0, 0, 0], 8)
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

describe('a copy that could not be made', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
  const dir = path.join(tmp, 'pictures')
  /** The module as a board just started has it: no worker yet, and no picture given up. */
  const started = async () => {
    vi.resetModules()
    return import('./pictures')
  }
  const broken = () => png(900, 600).subarray(0, 25_000)

  it('is made after the next start when it was the disk, and never when the bytes do not decode', async () => {
    const a = await upload('disk.png', png(1000, 700))
    // Nothing can be written where the small copy goes.
    const inTheWay = path.join(dir, `${a.storedAs}.small.webp.part`)
    fs.mkdirSync(inTheWay, { recursive: true })
    let board = await started()
    expect(await board.pictureCopy(a, 'small', 60_000)).toEqual({ kind: 'not-ready' })
    expect(fs.readdirSync(dir).filter((f) => f.startsWith(a.storedAs))).toEqual([path.basename(inTheWay)])
    fs.rmdirSync(inTheWay)
    board = await started()
    expect(await board.pictureCopy(a, 'small', 60_000)).toMatchObject({ kind: 'copy' })

    const b = await upload('broken.png', broken())
    expect(await board.pictureCopy(b, 'small', 60_000)).toEqual({ kind: 'original' })
    expect(await (await started()).pictureCopy(b, 'small', 60_000)).toEqual({ kind: 'original' })
  })

  it('makes the folder again when it goes while a copy is made', async () => {
    const board = await started()
    const a = await upload('folder.png', png(1700, 1000))
    fs.rmSync(dir, { recursive: true, force: true })
    const copy = board.pictureCopy(a, 'small', 60_000)
    // Asked for: the folder is there, and the worker is still starting.
    await vi.waitFor(() => expect(fs.existsSync(dir)).toBe(true), { interval: 1 })
    fs.rmSync(dir, { recursive: true })
    expect(await copy).toMatchObject({ kind: 'copy' })
  })

  it('leaves its worker free for the next one, whatever goes wrong', async () => {
    // A machine with room for one worker.
    vi.spyOn(os, 'availableParallelism').mockReturnValue(1)
    const board = await started()
    const [bad, good] = [await upload('bad.png', broken()), await upload('good.png', png(1000, 700))]
    const write = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => {
      throw new Error('no space left')
    })
    expect(await board.pictureCopy(bad, 'small', 60_000)).toEqual({ kind: 'not-ready' })
    write.mockRestore()
    expect(await board.pictureCopy(good, 'small', 60_000)).toMatchObject({ kind: 'copy' })
  })

  it('is not given to a worker that is ending', async () => {
    const board = await started()
    const [a, b] = [await upload('before.png', png(1000, 700)), await upload('after.png', png(1000, 701))]
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    expect(await board.pictureCopy(a, 'small', 60_000)).toMatchObject({ kind: 'copy' })
    const ended = vi.spyOn(Worker.prototype, 'terminate')
    // The worker says it is done after its last copy: from then on it waits for its time.
    await vi.waitFor(() => {
      vi.advanceTimersByTime(20_000)
      expect(ended).toHaveBeenCalled()
    })
    expect(await board.pictureCopy(b, 'small', 60_000)).toMatchObject({ kind: 'copy' })
  })
})

describe('the colour profile of a picture', () => {
  /** A profile's header and nothing after it, for colours made of `space`. */
  const profile = (space: string) => {
    const icc = Buffer.alloc(151, 7)
    icc.writeUInt32BE(icc.length, 0)
    icc.write(space, 16, 'latin1')
    icc.write('acsp', 36, 'latin1')
    return icc
  }
  const rgb = profile('RGB ')
  const inPng = (data: Buffer) => chunk('iCCP', Buffer.concat([Buffer.from('Name\0\0', 'latin1'), data]))
  /** The chunks of a WebP by name. */
  const chunks = (webp: Buffer) => {
    const found = new Map<string, Buffer>()
    expect(webp.readUInt32LE(4)).toBe(webp.length - 8)
    for (let at = 12; at < webp.length; ) {
      const length = webp.readUInt32LE(at + 4)
      found.set(webp.toString('latin1', at, at + 4), webp.subarray(at + 8, at + 8 + length))
      at += 8 + length + (length % 2)
    }
    return found
  }

  const inJpeg = async () => {
    const jpeg = await encoded('jpeg', halves(900, 600))
    const part = (n: number, data: Buffer) => {
      const head = Buffer.from('ffe20000' + Buffer.from('ICC_PROFILE\0').toString('hex') + '0002', 'hex')
      head.writeUInt16BE(head.length - 2 + data.length, 2)
      head[16] = n
      return Buffer.concat([head, data])
    }
    const parts = [part(2, rgb.subarray(100)), part(1, rgb.subarray(0, 100))]
    return Buffer.concat([jpeg.subarray(0, 2), ...parts, jpeg.subarray(2)])
  }
  const inWebp = async () => {
    const webp = await encoded('webp', halves(900, 600))
    const head = Buffer.alloc(18)
    head.write('VP8X', 'latin1')
    head.writeUInt32LE(10, 4)
    head[8] = 0x20
    head.writeUIntLE(899, 12, 3)
    head.writeUIntLE(599, 15, 3)
    const icc = Buffer.alloc(8 + rgb.length + 1)
    icc.write('ICCP', 'latin1')
    icc.writeUInt32LE(rgb.length, 4)
    rgb.copy(icc, 8)
    const all = Buffer.concat([webp.subarray(0, 12), head, icc, webp.subarray(12)])
    all.writeUInt32LE(all.length - 8, 4)
    return all
  }

  it.each([
    ['shot.png', 'image/png', () => png(900, 600, [inPng(deflateSync(rgb))]), false],
    ['see-through.png', 'image/png', () => png(900, 600, [inPng(deflateSync(rgb))], true), true],
    ['photo.jpg', 'image/jpeg', inJpeg, false],
    ['shot.webp', 'image/webp', inWebp, false],
  ] as const)('goes with the copy of %s', async (name, mime, bytes, seeThrough) => {
    const made = await pictures.pictureCopy(await upload(name, await bytes(), mime), 'small', 60_000)
    if (made.kind !== 'copy') throw new Error(`no copy: ${made.kind}`)
    const copy = fs.readFileSync(made.file)
    expect(pictureInfo(copy)).toMatchObject({ width: 640, height: 427, animated: false })
    const found = chunks(copy)
    expect(found.get('ICCP')?.equals(rgb)).toBe(true)
    // The flags: a profile, and alpha where there is some.
    expect(found.get('VP8X')![0]).toBe(seeThrough ? 0x30 : 0x20)
    const picture = await decoded(copy)
    expect([picture.width, picture.height]).toEqual([640, 427])
    expect(picture.data.some((v, i) => i % 4 === 3 && v < 255)).toBe(seeThrough)
  })

  it('has the file itself sent when a copy cannot carry it', async () => {
    for (const [name, data] of [
      ['grey.png', deflateSync(profile('GRAY'))],
      ['unreadable.png', Buffer.from('not deflated')],
      ['cut-short.png', deflateSync(rgb.subarray(0, 140))],
    ] as const) {
      const bytes = png(900, 600, [inPng(data)])
      const res = await get((await upload(name, bytes)).id, '?size=small')
      expect(res.headers.get('cache-control'), name).toContain('immutable')
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes), name).toBe(true)
    }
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
