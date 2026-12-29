import { type FocusEvent, type PointerEvent, useEffect, useRef, useState } from 'react'

import { CHARACTER_EDGE } from '#/components/AgentAvatar'
import { characterPicture } from '#/lib/characterPictures'
import type { Character } from '#/lib/characters'
import { prefersReducedMotion } from '#/lib/motion'
import { cn } from '#/lib/utils'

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
 * picked). The 3D is loaded then, not before; without it (reduced motion, no WebGL) the picture stays.
 */
export function LivelyCharacter({
  character,
  playing,
  className,
}: {
  character: Character
  playing: boolean
  className?: string
}) {
  const host = useRef<HTMLSpanElement>(null)
  const last = useRef(character)
  useEffect(() => {
    const once = character !== last.current
    last.current = character
    if ((!playing && !once) || prefersReducedMotion()) return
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
      // No WebGL here, or the file did not come: the picture is there.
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
