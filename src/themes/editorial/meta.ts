/**
 * The editorial theme, as the document needs to know it: the name it goes by in `data-theme` on <html>
 * (its CSS is scoped under it, src/themes/editorial/index.css), and its paper by day and by night for
 * the browser's own chrome (the phone's status bar). Both match --ed-paper in theme.css.
 */
export const EDITORIAL = {
  name: 'editorial',
  themeColor: { light: '#ebe8df', dark: '#181613' },
} as const
