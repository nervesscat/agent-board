import { useState } from 'react'

const sameContent = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/**
 * What a form's field holds: the saved value, until it is edited. A page starts from what the browser kept of
 * its last visit and is brought up to date a moment later (kept.ts), so a field nobody edited follows the saved
 * value, and Save does not write the old one back. One being edited keeps what was typed;
 * with `join` it also takes in what someone else changed meanwhile (the value the edit began from, the edited one, the
 * new saved one).
 */
export function useEdited<T>(
  saved: T,
  same: (a: T, b: T) => boolean = sameContent,
  join?: (from: T, mine: T, theirs: T) => T,
) {
  const [value, setValue] = useState(saved)
  const [followed, setFollowed] = useState(saved)
  if (!same(followed, saved)) {
    setFollowed(saved)
    if (same(value, followed)) setValue(saved)
    else if (join) setValue(join(followed, value, saved))
  }
  return [value, setValue] as const
}
