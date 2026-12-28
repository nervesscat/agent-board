// Makes smaller copies of a picture, in a thread of its own so the server goes on answering. The codecs are
// WebAssembly: the same files run on every system the board is installed on, with no binary built for one.
// Loaded as text and started by pictures.ts, which gives it the addresses of the codecs (workerData).
import fs from 'node:fs'
import { parentPort, workerData } from 'node:worker_threads'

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

parentPort.on('message', async ({ id, file, type, copies, quality }) => {
  try {
    const bytes = fs.readFileSync(file)
    const decode = await codec(type)
    const picture = await decode(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), {
      preserveOrientation: true,
    })
    for (const { size, side, out } of copies) {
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
      const made = Buffer.from(await (await codec('encode'))(smaller, { quality, method: 3 }))
      // An empty file says the original is as good: a copy barely smaller only costs a second download.
      const kept = made.length < bytes.length * 0.8 ? made : Buffer.alloc(0)
      fs.writeFileSync(`${out}.part`, kept)
      fs.renameSync(`${out}.part`, out)
      parentPort.postMessage({ id, size })
    }
    parentPort.postMessage({ id, done: true })
  } catch (err) {
    parentPort.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
  }
})
