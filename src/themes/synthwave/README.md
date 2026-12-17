# Synthwave

A full theme: a night drive toward a sunset. One horizon (a perspective floor and a setting sun) sits
fixed and low behind the page; in front of it the panels are quiet, with lit edges. Glow is rationed to
keyboard focus, the primary action, overlays and the wordmark.

## Turning it on

`data-theme="synthwave"` on `<html>`, and `index.css` imported from the app's stylesheet. Every rule is
scoped under that attribute, and every keyframe, registered property, custom property and font family
carries the theme's name (`sw-…`, `--sw-…`, `'Synthwave …'`), so other themes can sit beside this one.
The theme has no script: switching it on or off is that one attribute.

The mode follows `.dark` on `<html>`, as everywhere else:

- without it, **dusk**: a pale pink sky turning peach at the horizon, plum ink, teal as the counter
  colour;
- with it, **night**: deep violet, lavender ink, cyan as the counter colour.

`index.ts` exports what a picker needs besides the stylesheet: the attribute's value, a label, a
description, and the colour of a phone's status bar in each mode (`<meta name="theme-color">`, which CSS
cannot set).

## The primary colour

Set `--user-primary` on `<html>` to any CSS colour. It is the one input. The theme keeps its hue and
chroma, sets the lightness itself (0.47 at dusk, 0.72 at night, in oklch), and derives the colour of
text on it from the same pick, so that text keeps its contrast whatever is picked. Buttons, links,
overlay rims, the active page's edge, progress bars, the horizon's lines and the scrollbars follow it.
Focus rings and the success pulse keep the counter colour, and the sky and the sun keep theirs. Without
`--user-primary` the primary is a magenta.

`--primary` and `--primary-foreground` are the theme's to set: a value written over them from outside
is ignored, so a pick can never end up as unreadable text on a button. A browser without relative
colours keeps the magenta, whatever is picked.

## What it changes

| Part         | Choice                                                                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Type         | Michroma (wide, square) for page, section and dialog titles, small group labels and the wordmark; Overpass (an open Highway Gothic) for text; Overpass Mono for code, ids and branch names. Small capital labels become sentence case. |
| Shape        | `--radius: 0.25rem`: controls about 4 px, panels about 6 px, pills stay round. Icons are drawn with a thinner line.                                                                                                                    |
| Edges, depth | 1 px edges. Night: no drop shadows on panels, light on their top edge, a lit rim and a deep shadow on everything that floats. Dusk: soft plum shadows. No shadow is neutral black.                                                     |
| Focus        | One ring everywhere: 2 px in the counter colour, 2 px off the element, with a halo (a glow at night).                                                                                                                                  |
| Scrollbars   | A thin tube: 8 px with 4 px showing, in the primary, fully lit while dragged.                                                                                                                                                          |
| Density      | Unchanged: the app's 4 px grid.                                                                                                                                                                                                        |

## Motion

All of it is in `motion.css`, and it is the theme's own: the default theme's animations and timings are
replaced, apart from the three things named under the table. The vocabulary is a neon tube's.

| What                                | How it moves                                                                                                        |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The page opening                    | Once: the sun rises the last of its way and the floor's lines come on. Nothing behind the page moves after that.    |
| Dialogs, popovers, menus, lists     | Strike: over-bright and at 0.97, settled in 180 ms, the rim flaring once. They grow from their anchor, never slide. |
| The same, closing                   | Power-off: dimmed and gone in 120 ms.                                                                               |
| Tips                                | The same strike, smaller: 140 ms in, 90 ms out.                                                                     |
| The dimmed page behind a dialog     | Its light comes up in 240 ms with a haze of the primary, and goes in 140 ms.                                        |
| Toasts                              | Moved into place in 260 ms on the theme's curve; each arrives bright, dips, settles, and its rim flares.            |
| Hover, focus                        | 120 ms. Edges and glows brighten; nothing moves.                                                                    |
| Press                               | The light dips. Nothing is nudged.                                                                                  |
| Tabs                                | The picked tab's lower edge lights in 180 ms.                                                                       |
| Switch, checkbox                    | The knob crosses in 160 ms. Switching on, or ticking, sends one ring of light outward.                              |
| Accordion, the project menu folding | 240 ms; a panel's content comes up with it.                                                                         |
| Progress                            | The level glides to its new reading in 420 ms.                                                                      |
| Placeholders while loading          | They warm toward the primary and back, every 1.8 s. They never fade out.                                            |
| The loading bar                     | One light running from end to end and back.                                                                         |
| Spinner                             | It leans into each turn, with a glow at night.                                                                      |
| An agent at work                    | Its icon breathes light.                                                                                            |
| What a link landed on               | It catches twice, holds, and goes out.                                                                              |
| The delete button                   | Red in 120 ms, lit at night, the lid snapping up.                                                                   |
| Dragging a card                     | Its place stays as a dashed socket; the column under it is lit on its rim; the landing line catches like a tube.    |
| A success toast                     | The ring of light, in place of the rim's flare.                                                                     |

With reduced motion none of this runs, and the default theme's own zooms and slides are off too. What
is left is the app's shared reduced variant, which holds in every theme: overlays, a page change and
arriving content cross-fade, with opacity only, over a short time; nothing translates, scales, springs
or staggers, a moved card is simply in its new place, and states change at once. Two more things are
left as the app has them, on purpose: a spinner keeps turning, plainly, because a still one reads as
stuck; and the sideways scrollers keep their edge fade, which is a mask and not motion. The small pixel animals on the Overview keep their own two-frame steps: they are
drawings with their own timing, not part of the interface's motion.

## Files

- `index.css`: imports the three below.
- `fonts.css`: the `@font-face` rules.
- `theme.css`: tokens for both modes, then type, the horizon, surfaces, controls, focus, scrollbars.
- `motion.css`: everything that moves, and the reduced-motion rules.
- `index.ts`: the theme's slug, label, description and status bar colours, for a picker.
- `horizon-grid.svg`: the floor's lines, used as a mask so they take the theme's colour.
- `sun-dusk.svg`, `sun-night.svg`: the sun, one per mode.
- `fonts/`: the font files, served by the app itself (no request leaves it), with their licences.

## Fonts

All are under the SIL Open Font License 1.1 (`fonts/OFL-Michroma.txt`, `fonts/OFL-Overpass.txt`,
`fonts/OFL-OverpassMono.txt`). Michroma covers Latin and Latin Extended; where it has no glyph, a title
falls back to the text face. Overpass and Overpass Mono cover Latin, Latin Extended, Cyrillic and
Vietnamese. Every other script is drawn by the system's fonts, as in the default theme, and Chinese,
Japanese and Korean pages name their own fonts first, for text and for titles.
