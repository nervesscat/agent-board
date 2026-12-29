/**
 * The characters, modelled in code: lacquered wooden toys with eyes. Loaded only where one moves
 * (`Character.tsx`) and by the script that takes their pictures (`scripts/characters/render.mjs`).
 */
import {
  type BufferGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  LatheGeometry,
  Mesh,
  MeshPhysicalMaterial,
  Raycaster,
  Shape,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
} from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'

import type { Character } from '#/lib/characters'
import type { Motion } from './motion'

const CHALK = '#fff7f0'
/** Chalk for a whole body: a touch deeper, so its light side does not melt into a white page. */
const IVORY = '#f2e6da'
const INK = '#0b2b22'
const BIRCH = '#e2b881'

export interface Model {
  /** The toy; its origin is where it stands, or its middle when it turns in the air. */
  body: Group
  /** Pupils, moved to look at things. */
  pupils: Mesh[]
  /** How it is turned towards the viewer at rest. */
  yaw: number
  roll: number
  motion: Motion
  /** Height of the point it turns around. */
  middle: number
}

const lacquers = new Map<string, MeshPhysicalMaterial>()
function lacquer(colour: string): MeshPhysicalMaterial {
  let m = lacquers.get(colour)
  if (!m) {
    m = new MeshPhysicalMaterial({ color: colour, roughness: 0.5, clearcoat: 0.4, clearcoatRoughness: 0.25 })
    lacquers.set(colour, m)
  }
  return m
}

type At = [x?: number, y?: number, z?: number]

function solid(geo: BufferGeometry, colour: string, [x = 0, y = 0, z = 0]: At = []): Mesh {
  const m = new Mesh(geo, lacquer(colour))
  m.castShadow = m.receiveShadow = true
  m.position.set(x, y, z)
  return m
}

/** A turned piece: the profile runs from the bottom up, as [radius, height], with no corners. */
function turned(points: [number, number][], soft = true): BufferGeometry {
  const p = points.map(([x, y]) => new Vector2(x, y))
  if (!soft) return toCreasedNormals(new LatheGeometry(p, 56), 0.6)
  const out: Vector2[] = []
  const at = (i: number) => p[Math.max(0, Math.min(p.length - 1, i))]!
  const n = 64
  for (let k = 0; k <= n; k++) {
    const f = (k / n) * (p.length - 1)
    const i = Math.min(p.length - 2, Math.floor(f))
    const t = f - i
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)]
    const mix = (p0: number, q: number, r: number, s: number) =>
      0.5 * (2 * q + (r - p0) * t + (2 * p0 - 5 * q + 4 * r - s) * t * t + (3 * q - p0 - 3 * r + s) * t ** 3)
    out.push(new Vector2(Math.max(0, mix(a.x, b.x, c.x, d.x)), mix(a.y, b.y, c.y, d.y)))
  }
  return new LatheGeometry(out, 48)
}

/** A shape sawn from a board with its edges sanded round, its middle on z = 0. */
function sawn(shape: Shape, thick: number, round: number): BufferGeometry {
  const geo = new ExtrudeGeometry(shape, {
    depth: thick - round * 2,
    bevelEnabled: true,
    bevelSize: round,
    bevelOffset: -round,
    bevelThickness: round,
    bevelSegments: 6,
    curveSegments: 20,
  })
  geo.translate(0, 0, -(thick - round * 2) / 2)
  return toCreasedNormals(geo, 0.9)
}

/** A closed shape through the corners, each rounded by `r`. */
function rounded(corners: [number, number][], r: number): Shape {
  const s = new Shape()
  const v = corners.map(([x, y]) => new Vector2(x, y))
  v.forEach((c, i) => {
    const before = v[(i + v.length - 1) % v.length]!
    const after = v[(i + 1) % v.length]!
    const cut = (to: Vector2) => {
      const d = to.clone().sub(c)
      return c.clone().add(d.setLength(Math.min(r, d.length() / 2)))
    }
    const a = cut(before)
    const b = cut(after)
    if (i === 0) s.moveTo(a.x, a.y)
    else s.lineTo(a.x, a.y)
    s.quadraticCurveTo(c.x, c.y, b.x, b.y)
  })
  s.closePath()
  return s
}

const ray = new Raycaster()

/** Two eyes on whatever is in front at (±x + cx, y): white with a pupil, or, on a light toy, an ink bead. */
function eyes(
  body: Group,
  r: number,
  x: number,
  y: number,
  o: { bead?: boolean; cx?: number; turn?: number } = {},
) {
  const { bead = false, cx = 0, turn = 0.6 } = o
  body.updateMatrixWorld(true)
  return [-1, 1].map((side) => {
    const e = new Group()
    ray.set(new Vector3(cx + side * x, y, 20), new Vector3(0, 0, -1))
    const hit = ray.intersectObjects(body.children, true)[0]
    if (hit) {
      e.position.copy(hit.point)
      const out = hit.face!.normal.clone().transformDirection(hit.object.matrixWorld)
      e.lookAt(hit.point.clone().add(out.multiplyScalar(turn).add(new Vector3(0, 0, 1 - turn))))
    }
    const pupil = new Mesh(new SphereGeometry(bead ? r : r * 0.56, 24, 16), lacquer(INK))
    if (bead) pupil.scale.set(1, 1.25, 0.4)
    else {
      const white = new Mesh(new SphereGeometry(r, 28, 18), lacquer(CHALK))
      white.scale.z = 0.35
      e.add(white)
      pupil.scale.z = 0.3
      pupil.position.z = r * 0.32
    }
    e.add(pupil)
    body.add(e)
    return pupil
  })
}

interface Options {
  yaw?: number
  roll?: number
  motion: Motion
  middle: number
}

const model = (body: Group, pupils: Mesh[], { yaw = 0, roll = 0, motion, middle }: Options): Model => ({
  body,
  pupils,
  yaw,
  roll,
  motion,
  middle,
})

function group(...parts: Mesh[]): Group {
  const g = new Group()
  g.add(...parts)
  return g
}

/** `n` copies around an axis, from `make`. */
const around = (n: number, make: (angle: number) => Mesh) =>
  Array.from({ length: n }, (_, i) => make((i / n) * Math.PI * 2))

export const MODELS: Record<Character, () => Model> = {
  die: () => {
    const s = 1.12
    const g = group(solid(new RoundedBoxGeometry(s, s, s, 6, 0.17), '#f0432a', [0, s / 2, 0]))
    const d = 0.27
    const pip = (x: number, y: number, z: number, flat: 'x' | 'y') => {
      const m = solid(new SphereGeometry(0.105, 20, 12), CHALK, [x, y, z])
      m.scale[flat] = 0.16
      g.add(m)
    }
    for (const x of [-d, d]) for (const z of [-d, 0, d]) pip(x, s, z, 'y')
    for (const [y, z] of [
      [-d, d],
      [0, 0],
      [d, -d],
    ] as const)
      for (const side of [-1, 1]) pip((side * s) / 2, s / 2 + y, z, 'x')
    return model(g, eyes(g, 0.2, 0.25, 0.7), { yaw: -0.42, motion: 'flip', middle: s / 2 })
  },

  ball: () => {
    const r = 0.64
    const band = solid(
      new SphereGeometry(r + 0.006, 56, 8, 0, Math.PI * 2, Math.PI / 2 - 0.2, 0.4),
      '#f6a6b8',
      [0, r - 0.02, 0],
    )
    band.rotation.set(0.42, 0, 0.3)
    band.castShadow = false
    const g = group(solid(new SphereGeometry(r, 56, 40), '#2b4bdb', [0, r, 0]), band)
    return model(g, eyes(g, 0.2, 0.23, r + 0.26, { turn: 1 }), { yaw: -0.12, motion: 'roll', middle: r })
  },

  pawn: () => {
    const g = group(
      solid(
        turned([
          [0, 0],
          [0.48, 0],
          [0.57, 0.05],
          [0.59, 0.14],
          [0.54, 0.24],
          [0.42, 0.36],
          [0.3, 0.58],
          [0.24, 0.8],
          [0.25, 0.9],
          [0.38, 0.95],
          [0.39, 1.01],
          [0.27, 1.06],
          [0, 1.08],
        ]),
        IVORY,
      ),
      solid(new SphereGeometry(0.46, 44, 32), IVORY, [0, 1.38, 0]),
    )
    return model(g, eyes(g, 0.11, 0.18, 1.46, { bead: true, turn: 1 }), {
      yaw: -0.1,
      motion: 'hop',
      middle: 0.9,
    })
  },

  star: () => {
    const corners = Array.from({ length: 10 }, (_, i): [number, number] => {
      const a = Math.PI / 2 + (i * Math.PI) / 5
      const r = i % 2 ? 0.52 : 1
      return [Math.cos(a) * r, 0.82 + Math.sin(a) * r]
    })
    const g = group(solid(sawn(rounded(corners, 0.24), 0.56, 0.2), '#ffc526'))
    return model(g, eyes(g, 0.12, 0.2, 0.9, { bead: true }), { yaw: -0.3, motion: 'spin', middle: 0.82 })
  },

  tree: () => {
    const g = group(solid(new CylinderGeometry(0.17, 0.19, 0.4, 32), '#9a5b2c', [0, 0.2, 0]))
    for (const [r, h, y] of [
      [0.74, 0.8, 0.3],
      [0.6, 0.72, 0.78],
      [0.44, 0.64, 1.22],
    ] as const)
      g.add(
        solid(
          turned([
            [0, 0],
            [r * 0.8, 0],
            [r, 0.06],
            [r * 0.9, 0.17],
            [r * 0.5, h * 0.6],
            [0.07, h * 0.97],
            [0, h],
          ]),
          '#0a8f52',
          [0, y, 0],
        ),
      )
    return model(g, eyes(g, 0.18, 0.2, 0.62, { turn: 0.3 }), { motion: 'sway', middle: 0.9 })
  },

  rocket: () => {
    const violet = '#7a4be0'
    const g = group(
      solid(
        turned([
          [0, 0.16],
          [0.3, 0.16],
          [0.42, 0.36],
          [0.47, 0.7],
          [0.44, 1.05],
          [0.33, 1.4],
          [0.16, 1.68],
          [0, 1.8],
        ]),
        violet,
      ),
      solid(
        turned([
          [0, 0],
          [0.24, 0],
          [0.28, 0.1],
          [0.24, 0.24],
          [0, 0.24],
        ]),
        '#ffc526',
      ),
      ...around(4, (a) => {
        const fin = rounded(
          [
            [0.3, 0.72],
            [0.3, 0.18],
            [0.8, -0.04],
            [0.78, 0.34],
          ],
          0.1,
        )
        const m = solid(sawn(fin, 0.16, 0.06), '#ffc526')
        m.rotation.y = a + Math.PI / 4
        return m
      }),
    )
    return model(g, eyes(g, 0.2, 0.2, 0.98, { turn: 0.5 }), {
      yaw: -0.12,
      roll: -0.3,
      motion: 'launch',
      middle: 0.8,
    })
  },

  ring: () => {
    const g = group(solid(new TorusGeometry(0.62, 0.32, 36, 72), '#f58fae', [0, 0.94, 0]))
    return model(g, eyes(g, 0.17, 0.24, 1.5, { turn: 0.3 }), { yaw: -0.36, motion: 'spin', middle: 0.94 })
  },

  cat: () => {
    const slate = '#5b6b7d'
    const head = solid(new SphereGeometry(0.74, 48, 36), slate, [0, 0.66, 0])
    head.scale.set(1.08, 0.88, 0.84)
    const g = group(head)
    for (const side of [-1, 1]) {
      const at: At = [side * 0.48, 1.18, 0]
      const ear = solid(
        turned([
          [0, -0.3],
          [0.33, -0.3],
          [0.3, -0.16],
          [0.1, 0.32],
          [0, 0.4],
        ]),
        slate,
        at,
      )
      const inner = solid(new ConeGeometry(0.16, 0.38, 24), '#f6a6b8', [side * 0.48, 1.18, 0.16])
      ear.rotation.z = inner.rotation.z = -side * 0.34
      ear.scale.z = 0.6
      inner.scale.z = 0.35
      g.add(ear, inner)
    }
    const nose = solid(new SphereGeometry(0.085, 20, 14), '#f6a6b8', [0, 0.46, 0.62])
    nose.scale.y = 0.75
    const pupils = eyes(g, 0.21, 0.31, 0.72, { turn: 0.5 })
    g.add(nose)
    return model(g, pupils, { yaw: -0.16, motion: 'hop', middle: 0.7 })
  },

  cloud: () => {
    const g = group(
      ...(
        [
          [-0.62, 0.4, 0.4],
          [-0.18, 0.86, 0.56],
          [0.4, 0.7, 0.48],
          [0.72, 0.34, 0.34],
          [0.06, 0.52, 0.52, 0.2],
        ] as [number, number, number, number?][]
      ).map(([x, y, r, z = 0]) => solid(new SphereGeometry(r, 40, 30), '#6fbdf2', [x, y, z])),
    )
    return model(g, eyes(g, 0.12, 0.2, 0.62, { bead: true, turn: 0.5 }), { motion: 'drift', middle: 0.6 })
  },

  cone: () => {
    const orange = '#ff7a1a'
    const wall = (y: number) => 0.56 - y * 0.3
    const g = group(
      solid(new RoundedBoxGeometry(1.42, 0.2, 1.42, 5, 0.09), orange, [0, 0.1, 0]),
      solid(
        turned([
          [0, 0.15],
          [wall(0.15), 0.15],
          [wall(0.6), 0.6],
          [wall(1.1), 1.1],
          [wall(1.46), 1.46],
          [0.06, 1.55],
          [0, 1.55],
        ]),
        orange,
      ),
      solid(new CylinderGeometry(wall(1.2) + 0.012, wall(0.98) + 0.012, 0.22, 48), CHALK, [0, 1.09, 0]),
    )
    return model(g, eyes(g, 0.18, 0.19, 0.66, { turn: 0.4 }), { yaw: -0.4, motion: 'hop', middle: 0.7 })
  },

  puzzle: () => {
    const s = new Shape()
    const h = 0.62
    const k = 0.24
    // A square with a knob on the top and on the right, and a bite out of the bottom.
    s.moveTo(-h, -h)
    s.lineTo(-k, -h)
    s.absarc(0, -h, k, Math.PI, 0, true)
    s.lineTo(h, -h)
    s.lineTo(h, -k * 0.6)
    s.absarc(h + 0.18, 0, k, -Math.PI * 0.78, Math.PI * 0.78, false)
    s.lineTo(h, k * 0.6)
    s.lineTo(h, h)
    s.lineTo(k * 0.6, h)
    s.absarc(0, h + 0.18, k, -Math.PI * 0.28, Math.PI * 1.28, false)
    s.lineTo(-k * 0.6, h)
    s.lineTo(-h, h)
    s.closePath()
    const g = group(solid(sawn(s, 0.44, 0.07), '#0c9c9c', [0, h, 0]))
    return model(g, eyes(g, 0.19, 0.24, 0.8), { yaw: -0.34, motion: 'flip', middle: h })
  },

  heart: () => {
    const s = new Shape()
    s.moveTo(0, 0)
    s.bezierCurveTo(-0.3, 0.22, -0.92, 0.62, -0.92, 1.12)
    s.bezierCurveTo(-0.92, 1.72, -0.2, 1.78, 0, 1.32)
    s.bezierCurveTo(0.2, 1.78, 0.92, 1.72, 0.92, 1.12)
    s.bezierCurveTo(0.92, 0.62, 0.3, 0.22, 0, 0)
    const g = group(solid(sawn(s, 0.66, 0.26), '#d3166b'))
    return model(g, eyes(g, 0.19, 0.27, 1), { yaw: -0.3, motion: 'beat', middle: 0.85 })
  },

  house: () => {
    const wall = solid(new RoundedBoxGeometry(1.14, 0.98, 0.9, 5, 0.08), BIRCH, [0, 0.49, 0])
    const roof = rounded(
      [
        [-0.84, 0.82],
        [0.84, 0.82],
        [0, 1.56],
      ],
      0.12,
    )
    const g = group(
      wall,
      solid(sawn(roof, 1.16, 0.07), '#3568a8'),
      solid(new RoundedBoxGeometry(0.22, 0.5, 0.22, 4, 0.04), '#f0432a', [0.44, 1.34, -0.1]),
    )
    return model(g, eyes(g, 0.12, 0.23, 0.5, { bead: true }), { yaw: -0.4, motion: 'hop', middle: 0.7 })
  },

  mushroom: () => {
    const cap = '#8e2140'
    const g = group(
      solid(
        turned([
          [0, 0],
          [0.36, 0],
          [0.44, 0.1],
          [0.4, 0.36],
          [0.34, 0.66],
          [0, 0.72],
        ]),
        CHALK,
      ),
      solid(
        turned([
          [0, 0.62],
          [0.6, 0.6],
          [0.86, 0.68],
          [0.84, 0.88],
          [0.62, 1.22],
          [0.3, 1.42],
          [0, 1.47],
        ]),
        cap,
      ),
    )
    g.updateMatrixWorld(true)
    for (const [x, y, r] of [
      [-0.4, 0.98, 0.15],
      [0.08, 1.12, 0.19],
      [0.55, 0.92, 0.13],
    ] as const) {
      ray.set(new Vector3(x, y, 20), new Vector3(0, 0, -1))
      const hit = ray.intersectObjects(g.children)[0]!
      const dot = solid(new SphereGeometry(r, 24, 16), CHALK)
      dot.position.copy(hit.point)
      dot.lookAt(hit.point.clone().add(hit.face!.normal))
      dot.scale.z = 0.2
      dot.castShadow = false
      g.add(dot)
    }
    return model(g, eyes(g, 0.1, 0.17, 0.36, { bead: true, turn: 1 }), { motion: 'hop', middle: 0.7 })
  },

  car: () => {
    const lime = '#a3cf1f'
    const g = group(
      solid(new RoundedBoxGeometry(1.9, 0.5, 0.9, 5, 0.2), lime, [0, 0.52, 0]),
      solid(new RoundedBoxGeometry(1.14, 0.66, 0.78, 5, 0.22), lime, [-0.06, 0.92, 0]),
      ...[-0.54, 0.54].flatMap((x) =>
        [-0.42, 0.42].flatMap((z) => {
          const tyre = solid(new CylinderGeometry(0.29, 0.29, 0.2, 40), '#2c3a3a', [x, 0.29, z])
          const hub = solid(new CylinderGeometry(0.13, 0.13, 0.22, 28), CHALK, [x, 0.29, z])
          tyre.rotation.x = hub.rotation.x = Math.PI / 2
          return [tyre, hub]
        }),
      ),
    )
    return model(g, eyes(g, 0.2, 0.25, 0.94, { cx: 0.02 }), { yaw: -0.34, motion: 'drive', middle: 0.5 })
  },

  mug: () => {
    const mint = '#8fe0bd'
    const handle = solid(new TorusGeometry(0.29, 0.1, 20, 44), mint, [0.62, 0.62, 0])
    const g = group(
      solid(
        turned(
          [
            [0, 0],
            [0.5, 0],
            [0.57, 0.04],
            [0.6, 0.12],
            [0.6, 1.16],
            [0.57, 1.2],
            [0.52, 1.2],
            [0.5, 1.16],
            [0.5, 0.95],
            [0, 0.95],
          ],
          false,
        ),
        mint,
      ),
      handle,
      solid(new CylinderGeometry(0.5, 0.5, 0.02, 40), '#7a4522', [0, 1.02, 0]),
    )
    return model(g, eyes(g, 0.115, 0.2, 0.68, { bead: true, turn: 1 }), {
      yaw: 0,
      motion: 'sway',
      middle: 0.6,
    })
  },

  fish: () => {
    const aqua = '#17b8d8'
    const skin = solid(new SphereGeometry(0.62, 48, 36), aqua, [0.14, 0.66, 0])
    skin.scale.set(1.2, 1.12, 0.66)
    const tail = rounded(
      [
        [-0.42, 0.66],
        [-1.02, 1.3],
        [-0.88, 0.66],
        [-1.02, 0.02],
      ],
      0.14,
    )
    const fin = rounded(
      [
        [-0.28, 1.16],
        [0.46, 1.18],
        [-0.2, 1.74],
      ],
      0.14,
    )
    const g = group(skin, solid(sawn(tail, 0.26, 0.1), '#ffc526'), solid(sawn(fin, 0.22, 0.09), '#ffc526'))
    return model(g, eyes(g, 0.19, 0.22, 0.78, { cx: 0.38, turn: 0.4 }), {
      yaw: 0.2,
      motion: 'drift',
      middle: 0.7,
    })
  },

  flower: () => {
    const g = group(
      ...around(6, (a) => {
        const petal = solid(new SphereGeometry(0.36, 32, 24), '#b795f2', [
          Math.sin(a) * 0.56,
          0.92 + Math.cos(a) * 0.56,
          0,
        ])
        petal.scale.z = 0.6
        return petal
      }),
    )
    const heart = solid(new SphereGeometry(0.46, 40, 30), '#ffc526', [0, 0.92, 0.1])
    heart.scale.z = 0.62
    g.add(heart)
    return model(g, eyes(g, 0.1, 0.17, 0.98, { bead: true }), { yaw: -0.24, motion: 'wheel', middle: 0.92 })
  },

  top: () => {
    const brown = '#96531f'
    const g = group(
      solid(
        turned([
          [0, 0],
          [0.05, 0.04],
          [0.12, 0.2],
          [0.44, 0.46],
          [0.74, 0.8],
          [0.78, 1.04],
          [0.62, 1.28],
          [0.3, 1.42],
          [0.12, 1.46],
          [0, 1.46],
        ]),
        brown,
      ),
      solid(new CapsuleGeometry(0.12, 0.26, 10, 24), CHALK, [0, 1.6, 0]),
      solid(new TorusGeometry(0.68, 0.075, 18, 64), CHALK, [0, 1.2, 0]),
    )
    g.children[2]!.rotation.x = Math.PI / 2
    return model(g, eyes(g, 0.2, 0.25, 0.84, { turn: 0.4 }), { roll: 0.24, motion: 'spin', middle: 0.8 })
  },

  rook: () => {
    const steel = '#96a3b0'
    const g = group(
      solid(
        turned([
          [0, 0],
          [0.58, 0],
          [0.66, 0.06],
          [0.66, 0.18],
          [0.54, 0.3],
          [0.46, 0.5],
          [0.44, 0.92],
          [0.5, 1.04],
          [0.64, 1.1],
          [0.64, 1.24],
          [0, 1.24],
        ]),
        steel,
      ),
      ...around(6, (a) => {
        const m = solid(new RoundedBoxGeometry(0.34, 0.36, 0.2, 4, 0.05), steel, [
          Math.sin(a + 0.52) * 0.5,
          1.36,
          Math.cos(a + 0.52) * 0.5,
        ])
        m.rotation.y = a + 0.52
        return m
      }),
    )
    return model(g, eyes(g, 0.11, 0.18, 0.74, { bead: true, turn: 1 }), { motion: 'hop', middle: 0.8 })
  },
}
