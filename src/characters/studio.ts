/** The one place a character is lit and framed, for its picture and for when it moves: the two must match. */
import {
  AmbientLight,
  DirectionalLight,
  Group,
  MathUtils,
  PCFShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  Scene,
  Vector3,
  type Mesh,
  type WebGLRenderer,
} from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'

import type { Character } from '#/lib/characters'
import { MODELS, type Model } from './models'
import { pose } from './motion'

const FOV = 20
/** How much of the picture's side the character fills. */
const FILL = 0.96

export interface Posed {
  scene: Scene
  model: Model
  /** `t` 0 to 1 of its motion; 0 is the picture. */
  at: (t: number) => void
  /** Where it looks, each -1 to 1; 0, 0 is straight ahead, as on the picture. */
  look: (x: number, y: number) => void
}

export function prepare(r: WebGLRenderer) {
  r.shadowMap.enabled = true
  r.shadowMap.type = PCFShadowMap
  const pmrem = new PMREMGenerator(r)
  const environment = pmrem.fromScene(new RoomEnvironment(), 0.03).texture
  pmrem.dispose()
  return environment
}

/** A camera for a frame `room` times the picture's side: a character that moves needs room around it. */
export function camera(room = 1) {
  const fov = 2 * Math.atan(Math.tan(MathUtils.degToRad(FOV / 2)) * room)
  const c = new PerspectiveCamera(MathUtils.radToDeg(fov), 1, 0.5, 50)
  c.position.set(0, 2.1, 7)
  c.lookAt(0, 0, 0)
  c.updateMatrixWorld(true)
  return c
}

export function pose3d(key: Character, environment: Scene['environment']): Posed {
  const model = MODELS[key]()
  const scene = new Scene()
  scene.environment = environment
  scene.environmentIntensity = 0.42
  scene.add(new AmbientLight('#ffe9ee', 0.4))
  const sun = new DirectionalLight('#fffaf4', 1.9)
  sun.position.set(-3.5, 7, 6)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  sun.shadow.radius = 5
  sun.shadow.normalBias = 0.03
  Object.assign(sun.shadow.camera, { left: -2.5, right: 2.5, top: 2.5, bottom: -2.5, near: 1, far: 20 })
  const front = new DirectionalLight('#ffffff', 0.75)
  front.position.set(1, 2, 8)
  scene.add(sun, front)

  // fit > stand (turned to the viewer) > move (jumps, presses) > lift (up to the middle) > turn > body
  const fit = new Group()
  const stand = new Group()
  const move = new Group()
  const lift = new Group()
  const turn = new Group()
  stand.rotation.set(0, model.yaw, model.roll)
  lift.position.y = model.middle
  model.body.position.y = -model.middle
  turn.add(model.body)
  lift.add(turn)
  move.add(lift)
  stand.add(move)
  fit.add(stand)
  scene.add(fit)
  frame(fit)

  const pupils = model.pupils.map((p) => ({ p, x: p.position.x, y: p.position.y }))
  return {
    scene,
    model,
    at: (t) => pose(move, turn, model.motion, t),
    look: (x, y) => {
      for (const e of pupils) {
        const reach = (e.p.geometry.boundingSphere?.radius ?? 0.1) * 0.5
        e.p.position.x = e.x + x * reach
        e.p.position.y = e.y + y * reach
      }
    },
  }
}

/** Scales and moves the character until its outline fills the picture, whatever its shape. */
function frame(fit: Group) {
  const c = camera()
  const v = new Vector3()
  const half = Math.tan(MathUtils.degToRad(FOV / 2)) * c.position.length()
  // The outline changes a little as it comes closer; three rounds settle it.
  for (let round = 0; round < 3; round++) {
    fit.updateMatrixWorld(true)
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity]
    fit.traverse((o) => {
      const points = (o as Mesh).geometry?.getAttribute('position')
      if (!points) return
      for (let i = 0; i < points.count; i++) {
        v.fromBufferAttribute(points, i).applyMatrix4(o.matrixWorld).project(c)
        x0 = Math.min(x0, v.x)
        x1 = Math.max(x1, v.x)
        y0 = Math.min(y0, v.y)
        y1 = Math.max(y1, v.y)
      }
    })
    const scale = (2 * FILL) / Math.max(x1 - x0, y1 - y0)
    const right = new Vector3().setFromMatrixColumn(c.matrixWorld, 0)
    const up = new Vector3().setFromMatrixColumn(c.matrixWorld, 1)
    fit.position
      .addScaledVector(right, (-(x0 + x1) / 2) * half)
      .addScaledVector(up, (-(y0 + y1) / 2) * half)
      .multiplyScalar(scale)
    fit.scale.multiplyScalar(scale)
  }
}
