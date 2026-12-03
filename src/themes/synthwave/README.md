# Synthwave

A full theme: a night drive toward a sunset. One horizon (a perspective floor and a setting sun) sits
fixed and low behind the page; in front of it the panels are quiet, with lit edges. Glow is rationed to
keyboard focus, the primary action, overlays and the wordmark.

## Turning it on

`data-theme="synthwave"` on `<html>`, and `index.css` imported from the app's stylesheet. Every rule is
scoped under that attribute, so other themes can sit beside this one. The mode follows `.dark` on
`<html>`, as everywhere else:

- without it, **dusk**: a pale pink sky turning peach at the horizon, plum ink, teal as the counter
  colour;
- with it, **night**: deep violet, lavender ink, cyan as the counter colour.

## The primary colour

Set `--user-primary` on `<html>` to any CSS colour. The theme keeps its hue and chroma and sets the
lightness itself (0.47 at dusk, 0.72 at night, in oklch), so text on it keeps its contrast whatever is
picked. Buttons, links, overlay rims, the active page's edge, progress bars, the horizon's lines and
the scrollbars follow it. Focus rings and the success pulse keep the counter colour, and the sky and the
sun keep theirs. Without `--user-primary` the primary is a magenta.

## What it changes

| Part           | Choice                                                                                                                                                                                                                             |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type           | Michroma (wide, square) for page, section and dialog titles, small group labels and the wordmark; Overpass (an open Highway Gothic) for everything else. The app's small capital labels are set in sentence case in Michroma.      |
| Shape          | `--radius: 0.25rem`: controls about 4 px, panels about 6 px, pills stay round.                                                                                                                                                     |
| Edges, depth   | 1 px edges. Night: no drop shadows on panels, light on their top edge, a lit rim and a deep shadow on overlays. Dusk: soft plum shadows.                                                                                           |
| Focus          | One ring everywhere: 2 px in the counter colour, 2 px off the element, with a halo (a glow at night).                                                                                                                              |
| Motion         | 120 ms hover, 180 ms in, 120 ms out. Once per page load the sun rises the last of its way and the floor's lines come on. A dialog's rim flares once as it opens. Ticking a box and a success toast send one ring of light outward. |
| Reduced motion | None of the above runs; overlays and states change at once.                                                                                                                                                                        |
| Scrollbars     | The app's pill thumb, in the primary.                                                                                                                                                                                              |
| Density        | Unchanged: the app's 4 px grid.                                                                                                                                                                                                    |

The page's status bar colour on a phone (`<meta name="theme-color">`) is not set here, since CSS cannot
set it: whatever turns the theme on should set it to the theme's background, `#ffe9f4` at dusk and
`#0f0a20` at night.

## Files

- `index.css`: imports the two below.
- `fonts.css`: the `@font-face` rules.
- `theme.css`: tokens for both modes, then type, the horizon, surfaces, controls, focus and motion.
- `horizon-grid.svg`: the floor's lines, used as a mask so they take the theme's colour.
- `sun-dusk.svg`, `sun-night.svg`: the sun, one per mode.
- `fonts/`: the font files, served by the app itself (no request leaves it), with their licences.

## Fonts

Both are under the SIL Open Font License 1.1 (`fonts/OFL-Michroma.txt`, `fonts/OFL-Overpass.txt`).
Michroma covers Latin and Latin Extended; Overpass covers Latin, Latin Extended, Cyrillic and
Vietnamese. Other scripts are drawn by the system's fonts, as in the default theme.
