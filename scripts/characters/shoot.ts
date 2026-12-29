/** Runs in the browser of `render.mjs`: one character's picture as a WebP data URL. */
import { WebGLRenderer } from 'three'

import { camera, pose3d, prepare } from '#/characters/studio'
import { CHARACTERS, type Character } from '#/lib/characters'

const renderer = new WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
const environment = prepare(renderer)

/** Drawn four times as large and scaled down in halves, so its edges stay clean. */
function shoot(key: Character, side: number, quality: number, t = 0): string {
  let size = side * 4
  renderer.setSize(size, size, false)
  const posed = pose3d(key, environment)
  posed.at(t)
  renderer.render(posed.scene, camera(t ? 2 : 1))
  let from: HTMLCanvasElement = renderer.domElement
  while (size > side) {
    size /= 2
    const c = document.createElement('canvas')
    c.width = c.height = size
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(from, 0, 0, size, size)
    from = c
  }
  return from.toDataURL('image/webp', quality)
}

Object.assign(window, { shoot, CHARACTERS })
