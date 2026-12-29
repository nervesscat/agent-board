import { type FocusEvent, type PointerEvent, useEffect, useRef, useState } from 'react'

import { CHARACTER_EDGE } from '#/components/AgentAvatar'
import { characterPicture } from '#/lib/characterPictures'
import type { Character } from '#/lib/characters'
import { prefersReducedMotion } from '#/lib/motion'
import { cn } from '#/lib/utils'

/** What browsers call the drivers that draw on the processor; not all of them own up to being slow. */
const ON_PROCESSOR = /swiftshader|llvmpipe|softpipe|software|basic render/i

let able: boolean | undefined
/**
 * Whether this machine draws 3D on a graphics card. Without one the browser draws it on the processor, which holds the
 * page up for seconds: a character then stays its picture, and the 3D is not even fetched. Asked once.
 */
function drawsFast(): boolean {
  if (able === undefined) {
    const gl = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: true })
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    const card = String(gl?.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '')
    able = gl !== null && !ON_PROCESSOR.test(card)
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return able
}

/** Whether a character moves here when it is pointed at. For the browser only, not while the page is drawn on the server. */
export const movesHere = () =>
  window.matchMedia('(hover: hover)').matches && !prefersReducedMotion() && drawsFast()

/** Whether something is pointed at with a mouse, or focused with the keyboard, and the handlers that tell. */
export function usePointedAt() {
  const [pointed, setPointed] = useState(false)
  return [
    pointed,
    {
      onPointerEnter: (e: PointerEvent) => e.pointerType !== 'touch' && setPointed(true),
      onPointerLeave: () => setPointed(false),
      onFocus: (e: FocusEvent) => e.currentTarget.matches(':focus-visible') && setPointed(true),
      onBlur: () => setPointed(false),
    },
  ] as const
}

/**
 * A character that comes alive in 3D while `playing`, and once when it takes the place of another (it was just
 * picked). The 3D is loaded then, not before; without it (reduced motion, no graphics card) the picture stays.
 */
export function LivelyCharacter({
  character,
  playing,
  arrives = false,
  className,
}: {
  character: Character
  playing: boolean
  /** It takes the place of a picture, just picked: it moves once as it comes. */
  arrives?: boolean
  className?: string
}) {
  const host = useRef<HTMLSpanElement>(null)
  const last = useRef(arrives ? undefined : character)
  useEffect(() => {
    const once = character !== last.current
    last.current = character
    if ((!playing && !once) || prefersReducedMotion() || !drawsFast()) return
    let left = !playing
    let gone = false
    let settle: (() => void) | undefined
    import('#/characters/stage')
      .then(async ({ play }) => {
        // The pointer may only have passed over it.
        const wanted = () => !gone && (once || !left)
        if (!wanted()) return
        settle = await play(host.current!, character, wanted)
        if (left) settle()
      })
      // The card gave no context, or the file did not come: the picture is there.
      .catch(() => {})
    return () => {
      left = gone = true
      settle?.()
    }
  }, [character, playing])
  return (
    <span ref={host} className={cn('relative inline-block shrink-0', CHARACTER_EDGE, className)}>
      <img
        src={characterPicture(character, 'large')}
        alt=""
        draggable={false}
        data-character={character}
        className="size-full object-contain"
      />
    </span>
  )
}
