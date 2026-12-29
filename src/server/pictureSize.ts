import fs from 'node:fs'

export interface PictureInfo {
  type: 'png' | 'jpeg' | 'webp' | 'gif'
  /** As it is shown: a photo turned by its camera is turned here too. */
  width: number
  height: number
  /** More than one frame: a smaller copy would stand still. */
  animated: boolean
}

/** How much of a file is read for its header: a photo's comes after its thumbnail and colour profile. */
const HEAD_BYTES = 256 * 1024

/** What a picture's own header says, or null when the bytes are not a picture this reads. */
export function pictureInfo(b: Buffer): PictureInfo | null {
  try {
    return readPng(b) ?? readGif(b) ?? readWebp(b) ?? readJpeg(b)
  } catch {
    // A header cut short reads past the end of the buffer.
    return null
  }
}

/** The same for a file on this machine; null when it cannot be read. */
export function pictureInfoOf(file: string): PictureInfo | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const small = Buffer.alloc(4096)
    const head = small.subarray(0, fs.readSync(fd, small, 0, small.length, 0))
    // A JPEG names its size after its metadata; the others in their first bytes.
    if (!(head[0] === 0xff && head[1] === 0xd8) || head.length < small.length) return pictureInfo(head)
    const long = Buffer.alloc(HEAD_BYTES)
    return pictureInfo(long.subarray(0, fs.readSync(fd, long, 0, long.length, 0)))
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

const sized = (type: PictureInfo['type'], width: number, height: number, animated = false) =>
  width > 0 && height > 0 ? { type, width, height, animated } : null

function readPng(b: Buffer): PictureInfo | null {
  if (b.length < 24 || b.readUInt32BE(0) !== 0x89504e47 || b.toString('latin1', 12, 16) !== 'IHDR')
    return null
  // An animated PNG says so (acTL) before its picture data.
  let animated = false
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const chunk = b.toString('latin1', at + 4, at + 8)
    if (chunk === 'IDAT') break
    if (chunk === 'acTL') animated = true
  }
  return sized('png', b.readUInt32BE(16), b.readUInt32BE(20), animated)
}

function readGif(b: Buffer): PictureInfo | null {
  if (!/^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return null
  // Its frames are counted by reading it all: any GIF may move.
  return sized('gif', b.readUInt16LE(6), b.readUInt16LE(8), true)
}

function readWebp(b: Buffer): PictureInfo | null {
  if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null
  const kind = b.toString('latin1', 12, 16)
  if (kind === 'VP8X')
    return sized('webp', b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1, (b[20]! & 2) !== 0)
  if (kind === 'VP8 ') return sized('webp', b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff)
  if (kind !== 'VP8L') return null
  const bits = b.readUInt32LE(21)
  return sized('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
}

function readJpeg(b: Buffer): PictureInfo | null {
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null
  let turned = false
  for (let at = 2; at + 9 < b.length; ) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]!
    if (marker === 0xff) {
      at++
      continue
    }
    const length = b.readUInt16BE(at + 2)
    if (marker === 0xe1 && b.toString('latin1', at + 4, at + 8) === 'Exif')
      turned ||= orientation(b.subarray(at + 10, at + 2 + length)) >= 5
    // A start of frame (SOF0 to SOF15), without the three markers of that range that are tables.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const [height, width] = [b.readUInt16BE(at + 5), b.readUInt16BE(at + 7)]
      return turned ? sized('jpeg', height, width) : sized('jpeg', width, height)
    }
    at += 2 + length
  }
  return null
}

/** The orientation of an EXIF block (1 to 8, 5 and up on its side); 1 when it names none. */
function orientation(tiff: Buffer): number {
  try {
    const little = tiff.toString('latin1', 0, 2) === 'II'
    const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at))
    const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at))
    const ifd = u32(4)
    for (let i = 0; i < u16(ifd); i++) {
      const entry = ifd + 2 + i * 12
      if (u16(entry) === 0x0112) return u16(entry + 8)
    }
  } catch {
    // A block cut short says nothing about how the picture lies.
  }
  return 1
}
