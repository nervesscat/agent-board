/**
 * The editorial theme, as whatever picks a theme needs to know it: the name it goes by in `data-theme`
 * on <html> (its CSS is scoped under it, src/themes/editorial/index.css), the name people read, and its
 * paper by day and by night for the browser's own chrome (the phone's status bar). Both colours match
 * --ed-paper in theme.css. Nothing imports this yet: a theme is its CSS folder and this one export.
 */
export const EDITORIAL = {
  name: 'editorial',
  label: 'Editorial print',
  themeColor: { light: '#ebe8df', dark: '#181613' },
} as const
