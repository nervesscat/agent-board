/**
 * What a theme picker needs to know about this theme. The look itself is `theme.css`, which is on while
 * `<html>` carries `data-theme="terminal"`; nothing here is imported by the app yet.
 */
export const theme = {
  /** The value of `data-theme`. */
  slug: 'terminal',
  label: 'Phosphor terminal',
  description: 'Green phosphor on black, VT323 and Iosevka type, square corners and stepped motion.',
  /**
   * The page colour per scheme, for `<meta name="theme-color">` (the phone's status bar): `--tty-bg` with
   * the default pick. Another `--user-primary` tints the page by a few points; these stay close enough.
   */
  themeColor: { light: '#f8fbf8', dark: '#081109' },
} as const
