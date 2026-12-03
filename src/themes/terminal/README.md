# Phosphor terminal

A full theme: one workstation, two devices. Dark is a monochrome glass terminal (one phosphor, three
intensities, reverse video for what is selected). Light is its printout: listing paper with pale bars.

## Turning it on

`theme.css` is imported by `src/styles.css` and does nothing until `<html>` carries
`data-theme="terminal"`. Light and dark follow the app's own `dark` class.

## The user's colour

Set `--user-primary` on `<html>` to any CSS colour. Its hue and chroma become the phosphor in dark and
the ribbon and bar colour in light; its lightness is ignored, so every pick lands on the same steps of
lightness and keeps the same contrast. Without it the theme uses a P1 green, `oklch(0.8 0.19 148)`.
A grey gives a white-phosphor tube and plain paper. Browsers without relative colours
(`oklch(from …)`) get the green.

The steps are the `--tty-*` variables at the top of `theme.css`; the app's own tokens (`--background`,
`--primary`, `--border`, …) are mapped from them once, for both modes.

## Fonts

Both are served from `fonts/`, with no outside request.

| File                          | Face                         | Licence                         |
| ----------------------------- | ---------------------------- | ------------------------------- |
| `iosevka-{400,500,700}.woff2` | Iosevka 22.1.2, by Renzhi Li | SIL OFL 1.1 (`OFL-Iosevka.txt`) |
| `vt323-latin*-400.woff2`      | VT323 v18, by Peter Hull     | SIL OFL 1.1 (`OFL-VT323.txt`)   |

Iosevka draws everything; it was chosen for its half-em cell, which fits a layout drawn for a
proportional face. The files are a subset of the upstream regular, medium and bold: Basic Latin, Latin-1,
Latin Extended-A, Vietnamese, Cyrillic, general punctuation, arrows, box drawing and block elements,
without the ligature and character-variant features. Other scripts fall to the system's fonts, as in
the default theme.

VT323 is display only: the wordmark, a page's title and a window's title.

## Motion

Nothing tweens. The first screenful is painted top to bottom in steps as the page opens, windows and
menus are drawn the same way, and they close at once. The caret after the wordmark blinks five times,
then holds. With `prefers-reduced-motion: reduce` there is no animation and no transition at all.
