import type { KeyboardEvent as ReactKeyboardEvent } from 'react'

/**
 * Whether a key belongs to a word still being composed, in Japanese, Chinese or Korean. Enter accepts the word then,
 * the arrows choose among its spellings and Escape takes it back: none of them is meant for the field. Safari has
 * ended the composition by the time it sends that Enter, and marks it with the key code 229.
 */
export function composing(event: KeyboardEvent | ReactKeyboardEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event
  return native.isComposing || native.keyCode === 229
}
