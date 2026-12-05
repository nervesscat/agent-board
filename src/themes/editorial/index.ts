/**
 * What a theme picker needs to know about this theme. The look itself is `index.css` (its fonts, inks and
 * `theme.css`), which is on while `<html>` carries `data-theme="editorial"`; nothing here is imported by
 * the app yet.
 */
export const theme = {
  /** The value of `data-theme`. */
  slug: 'editorial',
  label: 'Editorial print',
  description: 'A printed magazine page: serif type, paper tone and one spot ink.',
  /** The paper per scheme (`--ed-paper` in theme.css), for `<meta name="theme-color">`: the phone's status bar. */
  themeColor: { light: '#ebe8df', dark: '#181613' },
} as const
