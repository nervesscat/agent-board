/** Plays a character in 3D over its picture. Loaded the first time one moves, never with a page. */
import { Color, type PerspectiveCamera, type Texture, WebGLRenderer } from 'three'

import type { Character } from '#/lib/characters'
import { SECONDS } from './motion'
import { type Posed, camera, pose3d, prepare } from './studio'

/** The canvas is this many times the picture's side: room to jump in. */
const ROOM = 2
/** The rest between two times around, in seconds. */
const REST = 0.5
/** The GPU's memory is given back once nothing has moved for this long. */
const IDLE_MS = 30_000

interface Studio {
  renderer: WebGLRenderer
  environment: Texture
  camera: PerspectiveCamera
  posed: Map<Character, Posed>
}

let studio: Studio | null = null
let idle: ReturnType<typeof setTimeout> | undefined
/** The last one asked to move: one still getting ready when another is asked for never starts. */
let asked = 0
/** Takes what is playing off its picture at once. */
let clear: (() => void) | null = null

function open(): Studio {
  if (studio) return studio
  const renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' })
  renderer.setClearColor(new Color(0), 0)
  const canvas = renderer.domElement
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText = `position:absolute;inset:${((1 - ROOM) / 2) * 100}%;width:${ROOM * 100}%;height:${ROOM * 100}%;max-width:none;pointer-events:none`
  // The driver took it back (a sleep, a crash): the pictures stay, and the next one to move starts a new one.
  canvas.addEventListener('webglcontextlost', close)
  studio = { renderer, environment: prepare(renderer), camera: camera(ROOM), posed: new Map() }
  return studio
}

function rest() {
  clearTimeout(idle)
  idle = setTimeout(close, IDLE_MS)
}

function close() {
  clear?.()
  clearTimeout(idle)
  const s = studio
  studio = null
  if (!s) return
  s.renderer.domElement.removeEventListener('webglcontextlost', close)
  s.environment.dispose()
  s.renderer.dispose()
  s.renderer.forceContextLoss()
}

/** Where the pointer was last, for the eyes to follow; null before it moved, or on a touch screen. */
let pointer: { x: number; y: number } | null = null
const follow = (e: PointerEvent) => {
  pointer = e.pointerType === 'touch' ? null : { x: e.clientX, y: e.clientY }
}

/**
 * Moves `key` over the picture inside `host` until the returned function is called: it then ends the time around it is
 * in, so it always comes to rest as the picture. One plays at a time; the next one takes the place of the last. It
 * does not start when `wanted` says no by the time it is ready.
 */
export async function play(
  host: HTMLElement,
  key: Character,
  wanted: () => boolean = () => true,
): Promise<() => void> {
  const mine = ++asked
  clearTimeout(idle)
  const s = open()
  let posed = s.posed.get(key)
  if (!posed) {
    posed = pose3d(key, s.environment)
    s.posed.set(key, posed)
  }
  await s.renderer.compileAsync(posed.scene, s.camera)
  if (mine !== asked || studio !== s || !host.isConnected || !wanted()) {
    if (!clear) rest()
    return () => {}
  }
  clear?.()
  // Taking the last one off its picture started the wait to close; this one is moving.
  clearTimeout(idle)

  const { renderer } = s
  const { at, look, scene, model } = posed
  const picture = host.querySelector('img')
  const side = host.clientWidth * ROOM
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 3))
  renderer.setSize(side, side, false)
  const gaze = { x: 0, y: 0 }
  const length = SECONDS[model.motion]
  let last = performance.now()
  let time = 0
  let ending = false
  let frame = 0

  const draw = (now: number) => {
    const step = Math.min((now - last) / 1000, 0.1)
    last = now
    time += step
    const round = time % (length + REST)
    // Over once it rests: at the end of the time around, or already between two.
    const resting = round >= length
    if (ending && resting && Math.hypot(gaze.x, gaze.y) < 0.02) return stop()
    at(resting ? 0 : round / length)
    const box = host.getBoundingClientRect()
    const to = { x: 0, y: 0 }
    if (pointer && !ending) {
      const [dx, dy] = [pointer.x - (box.left + box.width / 2), box.top + box.height / 2 - pointer.y]
      const far = Math.max(Math.hypot(dx, dy), box.width / 2)
      to.x = dx / far
      to.y = dy / far
    }
    const soft = 1 - Math.exp(-step * 12)
    gaze.x += (to.x - gaze.x) * soft
    gaze.y += (to.y - gaze.y) * soft
    look(gaze.x, gaze.y)
    renderer.render(scene, s.camera)
    if (!host.isConnected) return stop()
    frame = requestAnimationFrame(draw)
  }
  const stop = () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('pointermove', follow)
    if (clear === stop) clear = null
    renderer.domElement.remove()
    if (picture) picture.style.visibility = ''
    rest()
  }

  clear = stop
  window.addEventListener('pointermove', follow)
  at(0)
  look(0, 0)
  renderer.render(scene, s.camera)
  host.append(renderer.domElement)
  if (picture) picture.style.visibility = 'hidden'
  frame = requestAnimationFrame(draw)
  return () => {
    ending = true
  }
}
