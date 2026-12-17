# Phosphor terminal

A full theme: one workstation, two devices. Dark is a monochrome glass terminal (one phosphor, three
intensities, reverse video for what is selected). Light is its printout: listing paper with pale bars.

## Turning it on

`theme.css` is imported by `src/styles.css` and does nothing until `<html>` carries
`data-theme="terminal"`: every rule in it starts at that attribute. Light and dark follow the app's own
`dark` class. Switching the attribute on a running page needs no reload and leaves nothing behind.

`index.ts` is what a picker reads: the theme's `slug` (the attribute's value), its `label`, its `description`, and
`themeColor.light` / `themeColor.dark`, the page colour per scheme for `<meta name="theme-color">`.
The theme has no other JavaScript and writes nothing to the page.

## The user's colour

`--user-primary` on `<html>`, any CSS colour, is the only way in. Its hue and chroma become the
phosphor in dark and the ribbon and bar colour in light; its lightness is ignored, so every pick lands
on the same steps of lightness and keeps the same contrast. Without it the theme uses a P1 green,
`oklch(0.8 0.19 148)`. A grey gives a white-phosphor tube and plain paper. Browsers without relative
colours (`oklch(from …)`) get the green.

Do not write `--primary`. The theme derives `--primary` and `--primary-foreground` together and locks
both (`!important`), so a `--primary` set from outside, inline on `<html>` included, changes nothing:
a fill that did not come with its label could not be read.

The steps are the `--tty-*` variables at the top of `theme.css`; the app's own tokens (`--background`,
`--primary`, `--border`, …) are mapped from them once, for both modes.

## Fonts

Both are served from `fonts/`, with no outside request, under family names of the theme's own
(`'Terminal Iosevka'`, `'Terminal VT323'`), so another theme that ships the same face cannot take or
replace these files.

| File                          | Face                         | Licence                         |
| ----------------------------- | ---------------------------- | ------------------------------- |
| `iosevka-{400,500,700}.woff2` | Iosevka 22.1.2, by Renzhi Li | SIL OFL 1.1 (`OFL-Iosevka.txt`) |
| `vt323-latin*-400.woff2`      | VT323 v18, by Peter Hull     | SIL OFL 1.1 (`OFL-VT323.txt`)   |

Iosevka draws everything; it was chosen for its half-em cell, which fits a layout drawn for a
proportional face. The files are a subset of the upstream regular, medium and bold: Basic Latin, Latin-1,
Latin Extended-A, Vietnamese, Cyrillic, general punctuation, arrows, box drawing and block elements,
without the ligature and character-variant features. That covers twelve of the app's twenty languages.
The others (Hindi, Marathi, Bengali, Tamil, Telugu, Chinese, Japanese, Korean) fall to the system's own
fonts on purpose, glyph by glyph, as they do in the default theme; the Han characters keep the
language's own font order.

VT323 is display only: the wordmark, a page's title and a window's title.

## Motion

Nothing tweens. Every transition the app declares is turned off in one rule, so hover, focus, a tab, a
folding sidebar and a pressed button change at once (a pressed button flips to reverse video while
held). What does move, moves in steps:

| What                                  | How                                                  |
| ------------------------------------- | ---------------------------------------------------- |
| The page as it opens                  | painted top to bottom, 420 ms, 14 steps, once        |
| A window                              | drawn top to bottom, 140 ms, 4 steps; closes at once |
| Menus, popovers, tooltips, tab panels | drawn, 80 ms, 2 steps; close at once                 |
| A toast                               | drawn, 120 ms, 3 steps; no slide, no fade, no shadow |
| A spinner                             | eight positions a turn                               |
| A loading bar, a "working" mark       | two states, full and dim, nothing between            |
| A skeleton                            | a still shade block                                  |
| A progress bar                        | fills in cells, 6 steps                              |
| An accordion panel                    | unfolds in 3 steps                                   |
| A switch, the lid of the trash can    | 2 steps                                              |
| What a link landed on                 | framed in the bright step, twice                     |
| The caret after the wordmark          | blinks five times, then holds                        |
| A dragged card, the column it is over | dashes over a shade block; dashes in the bright step |

With `prefers-reduced-motion: reduce` the theme's own animations and transitions are all off: spinners
hold still too. What is left is the app's shared reduced variant, which holds in every theme (its
`!important` declarations in `@layer motion` win over this sheet's rule): overlays, a page change and
arriving content cross-fade, with opacity only, over a short time. Nothing translates, scales, springs
or staggers, and a moved card is simply in its new place. The timeline rail's edge fade stays too: it
follows the scroll position and is a mask, not a movement.

Scrolling a page smoothly to a place (`behavior: 'smooth'`, asked for in the app's code) is the
browser's own and cannot be changed from a stylesheet.
