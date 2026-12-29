import type { Character } from '#/lib/characters'

/** The characters' pictures, taken from their 3D models by `scripts/characters/render.mjs`. */
const FILES = import.meta.glob<string>('../assets/characters/*.webp', {
  eager: true,
  import: 'default',
  // Files of their own: the small ones would else be written into the page's script.
  query: '?url&no-inline',
})

/** The address of a character's picture: `small` beside a name, `large` on the Team page. */
export const characterPicture = (key: Character, size: 'small' | 'large') =>
  FILES[`../assets/characters/${key}-${size === 'small' ? 64 : 256}.webp`]!
