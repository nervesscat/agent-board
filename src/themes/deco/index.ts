/**
 * Deco: a 1920s lobby in ivory or navy lacquer with brass line work. The look is all in `theme.css`,
 * scoped under `[data-theme='deco']` on <html>; this is what a theme picker needs to list it and to
 * tint the phone's status bar (each colour is the theme's `--background` in that scheme).
 */
export const deco = {
  name: 'deco',
  label: 'Art Deco',
  themeColor: { light: '#f9f6ea', dark: '#0c162c' },
} as const
