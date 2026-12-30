import { useEffect, useRef } from 'react'

type Take = (files: File[]) => void
const takers: Take[] = []

/** What takes a file let go anywhere on the page: the form that asked for it last. */
export const takerOfPage = (): Take | undefined => takers.at(-1)

/** Makes a form the taker of files let go anywhere on its page, beside every field of their own (`StrayDrops`). */
export function useTakesPageDrops(take: Take) {
  const latest = useRef(take)
  latest.current = take
  useEffect(() => {
    const taker: Take = (files) => latest.current(files)
    takers.push(taker)
    return () => {
      takers.splice(takers.indexOf(taker), 1)
    }
  }, [])
}
