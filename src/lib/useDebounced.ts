import { useEffect, useState } from 'react'

/** A value as it is typed, held back until the typing pauses: what asks the board for something asks it once. */
export function useDebounced<T>(value: T, ms: number): T {
  const [held, setHeld] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setHeld(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return held
}
