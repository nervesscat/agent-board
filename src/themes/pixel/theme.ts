/**
 * What a theme picker needs to know about this theme: the value of `data-theme` that turns it on, its
 * name for people, and the colour of the browser's own chrome around the page (`<meta name="theme-color">`).
 * The top bar is the night indigo by day and by night, so both schemes take it.
 */
export const pixelTheme = {
  name: 'pixel',
  label: 'Pixel arcade',
  themeColor: { light: '#171b3d', dark: '#171b3d' },
} as const
