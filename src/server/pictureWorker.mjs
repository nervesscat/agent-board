// Makes smaller copies of a picture, in a thread of its own so the server goes on answering. The codecs are
// WebAssembly: the same files run on every system the board is installed on, with no binary built for one.
// Loaded as text and started by pictures.ts, which gives it the addresses of the codecs (workerData).
import fs from 'node:fs'
import path from 'node:path'
import { parentPort, workerData } from 'node:worker_threads'
import { inflateSync } from 'node:zlib'

// The codecs hand pixels over as a browser's ImageData, which Node does not have.
globalThis.ImageData ??= class ImageData {
  constructor(data, width, height) {
    this.data = data
    this.width = width
    this.height = height ?? data.length / 4 / width
  }
}

const ready = new Map()
/** A codec, loaded and given its WebAssembly the first time a picture needs it. */
const codec = (name) => {
  if (!ready.has(name)) {
    const { module, wasm, init } = workerData.codecs[name]
    ready.set(
      name,
      import(module).then(async (m) => {
        await m[init](await WebAssembly.compile(fs.readFileSync(new URL(wasm))))
        return m.default
      }),
    )
  }
  return ready.get(name)
}

/** The largest colour profile that is read: a picture's own is a few kilobytes. */
const MAX_PROFILE = 4 * 1024 * 1024

/** The colour profile as a PNG carries it (iCCP: a name, then the profile deflated). */
const pngProfile = (b) => {
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const chunk = b.toString('latin1', at + 4, at + 8)
    if (chunk === 'IDAT') return
    if (chunk !== 'iCCP') continue
    const data = b.subarray(at + 8, at + 8 + b.readUInt32BE(at))
    return inflateSync(data.subarray(data.indexOf(0) + 2), { maxOutputLength: MAX_PROFILE })
  }
}

/** As a JPEG does: in parts, each numbered, in APP2 blocks before the picture itself. */
const jpegProfile = (b) => {
  const parts = []
  let count = 0
  for (let at = 2; at + 4 <= b.length && b[at] === 0xff && b[at + 1] !== 0xda; ) {
    if (b[at + 1] === 0xff) {
      at++
      continue
    }
    const end = at + 2 + b.readUInt16BE(at + 2)
    if (b[at + 1] === 0xe2 && b.toString('latin1', at + 4, at + 16) === 'ICC_PROFILE\0') {
      parts[b[at + 16] - 1] = b.subarray(at + 18, end)
      count = b[at + 17]
    }
    at = end
  }
  if (!count) return
  if (parts.length !== count || parts.includes(undefined)) throw new Error('a part is missing')
  return Buffer.concat(parts)
}

/** And as a WebP does: a chunk of its own. */
const webpProfile = (b) => {
  for (let at = 12; at + 8 <= b.length; ) {
    const length = b.readUInt32LE(at + 4)
    if (b.toString('latin1', at, at + 4) === 'ICCP') return b.subarray(at + 8, at + 8 + length)
    at += 8 + length + (length % 2)
  }
}

/** The picture's colour profile, undefined when it has none; null for one that a copy (RGB) cannot carry. */
const profileOf = (type, bytes) => {
  try {
    const profile = { png: pngProfile, jpeg: jpegProfile, webp: webpProfile }[type](bytes)
    if (!profile) return undefined
    const whole = profile.length >= 128 && profile.readUInt32BE(0) <= profile.length
    return whole &&
      profile.toString('latin1', 36, 40) === 'acsp' &&
      profile.toString('latin1', 16, 20) === 'RGB '
      ? profile
      : null
  } catch {
    return null
  }
}

/** One chunk of a WebP, of even length as each must be. */
const webpChunk = (name, data) => {
  const head = Buffer.alloc(8)
  head.write(name, 'latin1')
  head.writeUInt32LE(data.length, 4)
  return Buffer.concat([head, data, Buffer.alloc(data.length % 2)])
}

/** The WebP with a colour profile, which only its extended form (VP8X) carries: the codec writes none. */
const withProfile = (webp, profile, { width, height }) => {
  const HAS_PROFILE = 0x20
  let rest = webp.subarray(12)
  const extended = Buffer.alloc(10)
  if (rest.toString('latin1', 0, 4) === 'VP8X') {
    // It has one already when the picture is see-through: what it says of that stays.
    rest.copy(extended, 0, 8, 18)
    rest = rest.subarray(18)
  } else {
    extended.writeUIntLE(width - 1, 4, 3)
    extended.writeUIntLE(height - 1, 7, 3)
  }
  extended[0] |= HAS_PROFILE
  const body = Buffer.concat([
    Buffer.from('WEBP', 'latin1'),
    webpChunk('VP8X', extended),
    webpChunk('ICCP', profile),
    rest,
  ])
  return webpChunk('RIFF', body)
}

parentPort.on('message', async ({ id, file, type, copies, quality }) => {
  // Named with an error: only bytes that do not decode are as they are for good.
  let step = 'read'
  try {
    const bytes = fs.readFileSync(file)
    const profile = profileOf(type, bytes)
    const save = (out, copy) => {
      step = 'write'
      // The copies may be deleted at any time, their folder with them.
      fs.mkdirSync(path.dirname(out), { recursive: true })
      fs.writeFileSync(`${out}.part`, copy)
      fs.renameSync(`${out}.part`, out)
    }
    // Without its profile a copy would show other colours than the picture: the original is sent (an empty file).
    if (profile === null) {
      for (const { size, out } of copies) {
        save(out, '')
        parentPort.postMessage({ id, size })
      }
      parentPort.postMessage({ id, done: true })
      return
    }
    step = 'load'
    const decode = await codec(type)
    step = 'decode'
    const picture = await decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
      preserveOrientation: true,
    })
    for (const { size, side, out } of copies) {
      step = 'resize'
      const scale = Math.min(1, side / Math.max(picture.width, picture.height))
      const smaller =
        scale === 1
          ? picture
          : await (
              await codec('resize')
            )(picture, {
              width: Math.max(1, Math.round(picture.width * scale)),
              height: Math.max(1, Math.round(picture.height * scale)),
              method: 'mitchell',
            })
      step = 'encode'
      const encoded = Buffer.from(await (await codec('encode'))(smaller, { quality, method: 3 }))
      const made = profile ? withProfile(encoded, profile, smaller) : encoded
      // An empty file says the original is as good: a copy barely smaller only costs a second download.
      save(out, made.length < bytes.length * 0.8 ? made : Buffer.alloc(0))
      parentPort.postMessage({ id, size })
    }
    parentPort.postMessage({ id, done: true })
  } catch (err) {
    parentPort.postMessage({ id, step, error: err instanceof Error ? err.message : String(err) })
  }
})
