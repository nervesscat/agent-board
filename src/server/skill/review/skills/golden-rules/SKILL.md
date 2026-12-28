---
name: golden-rules
description: "The golden rules for anything a person sees or uses: a page, a component, a form, a flow, a message. Experience design first (choosing among many items, little text, few elements, remembered state, clear states, defaults, undo, keyboard, phone, speed, words, errors, never losing input), then the engineering that keeps it reliable, and what done means for a UI change. Use before designing or building such a change, when reviewing one (each broken rule is a finding named by its number, GR-n), and when writing its hand-off."
user-invocable: true
---

# Golden rules

For anything a person sees or uses. Twenty-seven rules, each one checkable: open the page and the answer is
yes or no.

- **Building:** read them before you design. The ticket's own words win over a rule; a rule wins over
  your habit. Design the whole flow, not only the control the ticket names.
- **Reviewing:** judge what the change touched, not the whole product. A broken rule is a finding:
  `GR-<number>`, the page, the steps, what the person sees.
- **Bending a rule:** only where following it would be worse for the person on that screen. Say it in
  the hand-off under **Rules I bent** (the rule, where, why): the human keeps it or sends it back. A
  rule is never bent silently.
- **Examples** name CrossBoard's own pages, where the pattern can be seen and copied. In another
  product, use its own component for the same job before you write a new one.

## The four that come first

### 1. Many items to choose from: one dropdown with search, loaded as it scrolls, at a fixed height

More than 7 options, or any list that grows with use (tags, people, branches, projects, files):

- A search field, focused when the dropdown opens. It filters as you type; when the list is paged,
  the server is asked once the typing pauses (about 200 ms), so the search covers every item.
- Items load a page at a time, the next one when the end of the list scrolls into view. Never all at
  once.
- The popup has a fixed maximum height (about 20rem, never more than the room there is) and scrolls
  inside itself. The page under it never grows or jumps.
- Arrow keys, Enter and Escape work. The current choice is marked. "No matches", a loading row and a
  Retry for a page that failed are designed.
- **Why:** a person finds one of 300 tags in three keystrokes and never by reading 300 rows; a list
  that grows with the data breaks the layout the day the product is really used.
- **Don't:** a long list on the page, radio buttons for a set that grows, a plain select past 7
  options.
- **Fewer:** 2 to 5 fixed options are tabs or a segmented control; up to 7, a plain select.
- **In CrossBoard:** the tag filter on Ongoing features (`TagFilter`) searches every tag on the
  server, loads the next page when the list's end comes into view and retries a failed page;
  `ComboboxContent` holds the height (`max-h-[min(20rem,var(--available-height))]`).

### 2. Little text: a button is an icon with a tooltip

- A button is one icon. Its label is the tooltip, and the same words are its accessible name
  (`aria-label`).
- The tooltip shows on hover and on keyboard focus, and on a long press on a touch screen.
- One icon means one thing across the product: reuse the icon that action already has.
- The rest of the screen follows: a label is three words or fewer; help is one line, or behind an
  info tip; no sentence repeats what a control already shows; a page opens on its content, not on a
  paragraph about it.
- **Why:** words are the heaviest thing on a screen. Every one is read on every visit, also by
  people who know the page; an icon is recognised without reading.
- **Don't:** a button with only text. A button with an icon and text. An icon button with no tooltip
  or no accessible name. A native `title`.
- **In CrossBoard:** `Tip` is the one tooltip (hover and keyboard focus; a native `title` fails the
  tests); the eye button that shows or hides a token's agents in Settings (`AgentIdentities`) is one
  icon whose `Tip` and `aria-label` are the same words.
- **Suggested exceptions** (the agent's own, for the human to keep or strike; use no other):
  1. The button that confirms what cannot be undone says it in words ("Delete project"): the person
     must read what they are about to do without a hover, and a phone has none.
  2. Words stay where they are the content, not a button: a link in a sentence, a tab, a menu item,
     an option in a list.

### 3. Simple and direct: few elements, the rest shown when needed

- One primary action per screen or panel.
- The screen shows what most visits need. Everything else is one step away: a folded section, a
  menu, a side panel or a window, steps.
- At most 5 actions visible in a bar; the others go in one "more" menu.
- A new feature adds no always-visible element unless most visits use it.
- A form asks first for what is required; the optional fields sit under "More options". More than 5
  required inputs become steps.
- Detail opens over or beside the list (a panel, a window), so the list keeps its place.
- **Why:** every element costs attention on every visit, used or not. What is needed once a month
  must not be in the way every day.
- **Don't:** hide what people come for (the primary thing is never inside a menu), fold a fold
  inside a fold, or answer "the feature needs a lot" with a long page.
- **In CrossBoard:** a step on the Workflow page opens in a side panel (a bottom sheet on a phone); a
  preview opens in a window over the page and stays while you move between pages; "Preview SKILL.md"
  on Connect an agent stays folded until asked for.

### 4. Remember state: the page is as the person left it

- What changes what a page shows lives in the URL: filter, search, tab, sort, view, the selected
  item, the page number. Reload, Back, Forward and a shared link then show the same thing.
- A visit with nothing in the URL gets the last choice back from the browser's storage (per project
  where the choice belongs to a project).
- Back from a detail returns to the same list: same filters, same scroll position. A "back to the
  list" link carries the list's state; it is never a bare link that resets it.
- Open panels, folded sections, the last tab and the last choice in a picker are remembered too.
- Not remembered: rows ticked for a destructive action, and errors.
- **Why:** setting a filter again after every click is work the product should do. The URL is the
  one place that survives a reload, a share and Back for free.
- **Don't:** keep a filter only in component state; link back to a list without its search params.
- **Check:** set a filter, open an item, press Back: same filter, same scroll. Reload: the same. Open
  the bare page in a new tab: the last choice.
- **In CrossBoard:** `useRestoreRemembered` (`src/lib/remembered.ts`) keeps a choice in the URL and
  puts it back from this browser's storage on a visit that names none (Board or List on Ongoing
  features, the PR queue's filter); the router restores scroll; the board remembers each column's
  scroll.

## Experience

### 5. Every state is designed: empty, loading, done, failed

- **Empty:** says what goes here and offers the action that fills it. No made-up examples: they read as
  the person's own data. Rule 27 says when an empty part is left out instead.
- **Loading:** a skeleton in the shape of what is coming, drawn only when the wait passes 150 ms.
  Never a blank page, never a spinner over everything.
- **Done:** the result shows where the person acted: what changed and where it went.
- **Failed:** what failed, why when known, the next step, and Retry when a retry can work (rule 13).
- **Why:** real use is mostly these states. A screen designed only for full, fast data is a draft.
- **In CrossBoard:** `Empty`; skeletons through `DelayedLoading` (150 ms); installing a skill on
  Connect an agent ends in a card listing each file and what was done to it, or in a card with the
  cause, a hint and Retry.

### 6. Defaults do the work; automatic means no manual step

- Every choice opens on the likeliest answer: the last one used, else the most common.
- Never ask for what can be detected, derived or remembered.
- "Automatic" means the person copies, pastes and edits nothing. The manual way is a mode they
  choose, never the fallback they land in.
- The default path can be finished with Enter alone.
- **Why:** each question is a place to stop or to get it wrong.
- **In CrossBoard:** Connect an agent opens on the default CLI and the shell used last; Install
  writes the files itself, and the command line stays for another machine.

### 7. Same thing, same look, same place

- Before designing, open the two nearest pages and follow their pattern.
- Reuse the product's component. When it lacks something, extend it; do not add a sibling.
- One action has one icon, one word and one position on every page.
- A new pattern replaces the old one everywhere the change reaches, or it waits.
- One fact reads the same everywhere: one name, one number, counted from the same moment. "2h" on one
  card and "10 min ago" on the next, for the same silence, make the person doubt both.
- **Why:** what a person learned on one page must work on the next.
- **In CrossBoard:** one tooltip (`Tip`), one empty state (`Empty`), one copy block (`CopyBlock`), the
  `ui/` components.

### 8. Answer every action at once; undo beats "are you sure?"

- Something visible within 100 ms: a pressed state, the change itself, or progress.
- What can be undone happens at once and offers Undo, for 5 seconds or more.
- A confirm dialog is only for what cannot be undone or reaches other people (delete a project,
  revoke a token, send). It names the thing and the consequence, and its button is the verb ("Delete
  project"), never "OK" or "Yes".
- **Why:** a confirm on a routine action teaches people to press through it, and then it protects
  nothing.
- **In CrossBoard:** a card moved on the board shows in its new place at once and goes back if the
  server refuses; deleting a project and revoking a token ask first.

### 9. Keyboard, focus and screen readers

- Everything works with the keyboard alone, in the order it is seen: Tab, Shift+Tab, Enter, Space,
  Escape, arrows inside a list.
- Focus is always visible: no `outline: none` without a ring in its place.
- A dialog takes the focus, keeps it, closes on Escape and gives it back to what opened it.
- Every control has an accessible name. Real elements: `button` for an action, `a` for a place,
  `label` for a field.
- What changes without a click is announced: `role="status"` for progress and success,
  `role="alert"` for an error.
- Text contrast is at least 4.5:1, a control's and a focus ring's 3:1. Colour is never the only
  sign.
- **Why:** it is how some people use everything and how everyone uses something.
- **In CrossBoard:** the command palette (focus goes in, arrows and Enter pick, Escape closes, focus
  goes back); the Workflow panel returns focus to the step that opened it; `Loading` announces itself.

### 10. A phone, both themes, less motion

- At 390 px wide: no sideways scroll, nothing cut off or overlapping. A panel becomes a full screen
  or a bottom sheet.
- A touch target is 44 px, and never under 24 px.
- Whatever a hover shows can also be reached by a tap and by focus. On a button the tap is its action, so
  its name shows on a long press, which does not press it; on what a tap does nothing to (a state's icon,
  a time, a cut name) a tap shows it.
- Light and dark come from the theme's tokens, with no colour written by hand. Look at both.
- A 200-character word and a long URL wrap or are cut with the full text at hand. In a row of
  tags or chips, one that does not fit beside the others is left out whole; the item's own page has them
  all.
- Motion explains a change and follows the motion rule below (one language, from the tokens). Under
  `prefers-reduced-motion` it does not stop: it becomes short fades with nothing travelling.
- **In CrossBoard:** `e2e/phone.spec.ts` runs the pages at 390 by 844 with no sideways scroll; the
  board shows one stage at a time on a phone; the loading bar stands still under reduced motion.

### 11. Speed a person can feel

- Input is answered within 100 ms. A page shows its content or its skeleton within 1 second. A wait
  past 1 second shows progress; past 10 seconds the person can leave and come back to it.
- The person's own action never waits for the network to show: draw it, then put it back if the
  server refuses.
- More than 50 rows are paged or virtualised. A search waits for the typing to pause (150 to 250 ms)
  and drops an answer to an older query.
- Nothing jumps when data arrives: the space is reserved.
- A link is preloaded on intent (hover, focus) where the router can.
- A change made for speed comes with numbers, before and after.
- **In CrossBoard:** links preload on intent; `TicketSkeleton` has the shape of the ticket page; the
  Gallery loads a page at a time and keeps the last one on screen meanwhile; `pnpm bench`.

### 12. Words: plain, short, the person's own

- Sentence case. An action is a verb that says what happens ("Delete ticket"), never "OK", "Yes" or
  "Submit".
- One word per thing across the product: use the words the nearest pages use.
- No internal names, ids, status codes or blame ("invalid input"). No "please", no "successfully",
  no exclamation mark.
- A message is one line, about 12 words. Detail goes behind it.
- Dates, times and numbers go through the product's formatter, in the person's language. Every
  string goes through the translations as a whole sentence with placeholders, never glued from
  pieces.
- **In CrossBoard:** `stamp` writes dates; `pnpm check:i18n` fails on English left in a component.

### 13. Errors a person can act on

- Prevent first: disable what cannot work and say why; state a limit before it is hit; check a field
  when the person leaves it, not on every key.
- An error says what happened, why when known, and what to do next, at the place it happened: beside
  the field or the control. A toast is for something in the background.
- Never a bare status code, never "Something went wrong" alone, never an error that clears what was
  typed.
- Offer Retry when the same action can work. Say who can do it when this person cannot.
- **In CrossBoard:** a failed install shows the HTTP status, the cause, "Check that the folder
  belongs to the user the board runs as, and that it can be written to" and Retry; a refused report
  says "reports are off for this project: turn them on first (report settings)".

### 14. Never lose what a person typed

- Text survives a failed submit, a dialog closed by accident, a reload, and leaving and coming back:
  a draft is kept per target and cleared only on success.
- Leaving with unsaved changes asks first, inside the app and when the tab closes.
- Submit is off while a save is pending (no second send), and the text stays until the server says
  yes.
- No field resets because another one changed. Paste and long input are accepted.
- **Why:** it is the one failure nobody forgives, and they are right.
- **In CrossBoard:** Instructions asks before leaving with unsaved edits; New ticket keeps every
  field after a failed submit.

### 21. Help a person needs sits behind an info icon, not under the control

The number is the rule's own ID (the GR-n names in tickets and reviews do not change), so it comes after
14 and not in order.

- Helper text that explains a field or a button, and that the person needs to use it correctly (what
  a value does, what happens next, a limit), is not written under or beside the control. It sits
  behind one "i" icon on the label's line, or beside the button it explains.
- The icon is a button named for what it explains ("About stall threshold"). It takes the keyboard
  focus, and its text shows on hover, on keyboard focus and on a tap. The same text is read by a
  screen reader with the field (`aria-describedby`).
- An icon beside a button tells what the button does (its intent) when the label does not say it in
  full. A label that is a sentence is the wrong fix: shorten the label and put the sentence behind the
  icon.
- The text is one or two short sentences: what it does and what happens, not how it works inside. Longer
  help is folded (rule 3). An option that shows its effect when picked needs no icon.
- What stays visible: a line the control already shows, a warning about what cannot be undone, an
  error, and what the person must read to act (rule 2's exceptions hold here too).
- **Why:** a sentence under every field makes each form read like a manual and pushes the buttons
  down. The person who needs the text finds it one hover or one tap away, and the form keeps its
  shape for everyone else.
- **Don't:** a native `title` (it never shows on a touch screen or from the keyboard); the only copy of
  a warning behind an icon; an icon with no name; an icon beside a field whose text repeats the
  field's own label.
- **Check:** hover, Tab to and tap each icon: its text shows at once; a screen reader reads the field
  with its text; the icon and its tooltip hold at 390 px, in light and in dark.
- **In CrossBoard:** `InfoTip` (one icon, on the `Tip` tooltip) holds the text of a team agent's
  instructions and delegation on Team, the stall threshold and the waiting-too-long days in Project
  settings, and the notification switches on Settings.

### 22. A long list with filters shows its count the same way

- When a list that grows (tickets, PRs, files, members) gets filters, the one count of the rows the
  filters leave is shown beside the filters, through the shared `FilterCount`: a ticket icon with the
  number, the words ("N tickets") in its tooltip and for screen readers, at the filter controls'
  height.
- Not the word beside the filters, not a separate line below them, not a different icon per page.
- It shows 0 as 0 and is hidden only while the count is still loading.
- **Why:** a count is read at a glance; the same icon and place on every list means a person learns
  it once.
- **Don't:** a sentence like "0 tickets" in the filter bar; a count that wraps to its own row at
  390 px.
- **In CrossBoard:** the Board and List of Ongoing features share `FilterCount` (the tag filter,
  `TagFilter`).

### 23. A field inside its own box shows focus on the box, not inside it

- A field that sits inside a box the app draws around it (a tag box, a search row in a popup, a rich
  editor's frame) gets its focus from that box (its border and ring, or `focus-within`). The field
  itself draws no outline.
- A look's global focus outline is the trap: on a field it draws a second rectangle inside the box,
  offset from it, which reads as a stray border that does not line up with the box's edges.
- The opt-out is the class `focus-visible:ring-0`, the one most looks' focus rules read (aero does not:
  its text fields draw no outline at all). `outline-none`
  looks like an opt-out but is not one: the look's rule overrides it and the field keeps the outline.
- A plain field with its own border (a text input, a select's trigger) keeps its own focus mark, the
  outline drawn outside its border. This rule is only for a field whose frame is a box around it.
- **Why:** the box is the field as the person sees it. A second line inside it makes the control look
  broken, and it is drawn only in some looks, so it is missed in the default one.
- **Don't:** `outline-none` as the only opt-out; a focus ring on the field and on its box at once; a
  new look's focus rule that does not read `focus-visible:ring-0`.
- **Check:** in each look, light and dark, focus the field through Tab and by a click: one line of focus,
  on the box, and nothing drawn inside it. An end-to-end check that reads the computed outline while the
  field has focus, in every look, keeps it so.
- **In CrossBoard:** the tag filter's search row, the Tags box of New ticket and of the project's tags,
  the Instructions and New post rich editors, and the command palette's search.

### 24. A search covers every item its list can open

The number is the rule's own ID, so it follows 23 in its section.

- A search finds every item the list it sits on can open, including the ones nested under another
  (a lane under its ticket, a lane of a lane). A search that skips them is a silent hole: the person
  looks, finds nothing, and takes the item as gone.
- A scope that narrows a search on purpose (the board's columns, an archive's top level) says which
  scope it covers, on the page. A nested row in a search says where it sits: its parent, by number
  and title.
- A row found by something its name does not show (a tag, a person) says what matched.
- **Why:** search is how a person reaches what the list does not show at a glance. A search that
  hides nested items makes the page say that they do not exist.
- **Don't:** a search that quietly stops at the top level; a nested row with no parent named; a
  search and its placeholder or cached results on different scopes.
- **Check:** search a nested item's title and its number, in each list and in the palette: it is
  found, and it opens. A narrowed search says what it covers.
- **In CrossBoard:** the Ctrl+F palette and the List's search find lanes, each row naming its parent;
  the board's columns and the archive's search stay top level.

### 25. An on or off state is its own control, never an option in another control

A setting that turns a feature on or off gets its own switch, named for the feature and placed where the
person looks for that feature (its card's header, its page). It is never one value in another control's
list: an "Off" in a schedule's Due select reads as a due date, and the person cannot tell it switches the
feature off.

- The control says its state in a word beside it ("On" or "Off") and saves at once, as rule 8 says. While
  off, what it governed says so and keeps what it had: the schedule stays visible and editable, and it
  comes back when the feature is turned on again.
- **Why:** a state hidden as an option of a picker is found only by someone who already knows it is
  there, and it throws away the settings it turned off.
- **Don't:** an "Off" choice in a list of frequencies or schedules; a switch with no state word; turning
  the feature off with a confirm dialog when Undo does the job.
- **Check:** a newcomer finds the switch from the page, not from a menu, and reads its state without
  opening anything; turning it off and on again restores the same settings.
- **In CrossBoard:** the project's report has its on/off switch in the Report card header on the Daily
  page; Due holds only Daily and Weekly, and the schedule stays while the report is off.

### 26. Motion carries: one language, from the tokens

The number is the rule's own ID, so it follows 25 in its section.

- Motion answers an action or explains a change: something opened, moved, arrived, left. Nothing moves
  by itself to decorate. Loading is the only motion nobody asked for.
- From where it was. A menu grows out of its trigger, a card travels between its two places, a panel
  slides from its edge, the marker of the active tab slides from the tab that was active. Never a fade
  from nowhere when there is an origin.
- Arrive softly, leave quickly. What arrives decelerates; what leaves accelerates away in about two
  thirds of the time, and starts at once, even while the arrival is still running.
- The tokens are the only numbers. Durations: `--motion-instant` (80 ms: a press, a tooltip leaving),
  `--motion-fast` (140 ms: leaving, tooltips, colour and state changes), `--motion-base` (200 ms:
  arriving), `--motion-slow` (320 ms: travel across the screen). Curves: `--motion-ease-enter`
  (arriving), `--motion-ease-exit` (leaving), `--motion-ease-move` (travel between two places),
  `--motion-ease-standard` (colour, border, shadow), `--motion-ease-spring`. Distances:
  `--motion-shift`, `--motion-scale-from`, `--motion-press`. A component never writes its own duration
  or curve: it uses the shared classes and the `duration-*` and `ease-*` utilities made from the tokens.
- The spring is only for what was physically moved: a dropped card, a switch thumb, a released press.
  One small overshoot. An overlay never bounces.
- Only `transform` and `opacity` animate, so nothing jumps or reflows on the way. One exception, which
  reflows nothing around it: a folding panel's height. A tab marker moves by transform (translate and
  scale) alone, never animating its width or height.
- Motion never blocks input. What moved is already in its new place and takes clicks there; no state
  change waits for an animation; an animation cut short by the next action starts from where it is.
  A control that shrinks when pressed still takes the click at its edge. What was moved passes over
  what makes room for it, never under.
- What a person does most waits least: a new page, a new view of a page and the panel of a picked tab
  fade in over `--motion-fast`, not `--motion-base`.
- What the server sends is complete without the scripts: a state the motion draws (the tab marker)
  takes nothing from the page until it is drawn.
- A list's first paint may stagger, `--motion-stagger` apart, eight items at most (the rest arrive
  with the eighth), and never again while the list stays on the page.
- Reduced motion is a variant, not an off switch: the same tokens change, so nothing translates,
  scales, springs or staggers. What appears takes a short fade, a moved card is simply in its new
  place, the shimmer and the loading bar stand still, and a spinner keeps turning (a still one reads
  as stuck).
- Each look sets the tokens to its own feel; a rule that holds in the default look holds in every look.
- **Why:** motion that follows one language tells the person what happened without a word; motion that
  differs from page to page, waits, or decorates is noise, and the first thing a person on a slow
  machine or with a vestibular disorder turns against.
- **Don't:** a duration or a curve written in a component; a fade and a slide on every section; a hover
  effect on every card; an exit animation the person must sit through; an animation of width, height,
  top or left; a bounce on a dialog; everything switched off under reduced motion.
- **Check:** open, close and close-while-opening each overlay you touched: it comes from its trigger and
  goes faster than it came. Move an item: it travels, and a click on it mid-way lands. Record a
  performance trace at 4x CPU slowdown: no layout in the animated frames. Turn reduced motion on:
  nothing travels, things still fade. Do it in a look that steps and in one that springs, at 390 px.
- **In CrossBoard:** the tokens and the shared classes (`motion-overlay`, `motion-dialog`,
  `motion-backdrop`, `motion-tooltip`, `motion-panel`, `motion-arrive`, `motion-fade`, `motion-press`,
  `data-motion-stagger`) are in `src/styles/motion.css`; `src/lib/motion.ts` has `useFlip` (a board card
  and a list row travel to their new place), `useStagger`, `usePageArrive` (a new page, and a new view
  of a page such as the Board after the List, fade in over `--motion-fast`) and `useReducedMotion`;
  `TabsList` (`ui/tabs`)
  draws the tab marker (`motion-tab-marker`, in the default look; a look keeps its own active tab) and
  `TabsContent` fades in the panel of a tab the person picked; each look sets the tokens in its folder
  under `src/themes`; `src/lib/motion.test.ts` fails when a file under `src/components` or `src/routes`
  writes a duration or a curve; `e2e/motion.spec.ts` checks the overlays, the board, a page, a view and
  a tab change, press, switch, toast and the reduced variant in every look.

### 27. Every text earns its place

- Ask of each text: what did the person come here to do, and do they need this, here, for that? Then
  keep it, move it, fold it or remove it. How the product works inside is removed.
- **Keep, short:** a field's label, an error and what to do, a warning before something is lost, and a
  state that needs the person, in words beside its icon ("Lost contact 2h"). A state that asks nothing
  can be an icon with its tooltip.
- **Say it once:** remove what the heading, the label, the icon, the bar, the tab or the next card
  already says. One thing is one row in a list; a second card that needs it keeps one line.
- **Say the exception:** what is the same on every row, or is the default, is not said: "Unsaved changes"
  shows, "No changes" does not. An option says how it differs from the others.
- **Behind an i or on hover:** what a setting does (rule 21), exact times, commit ids, branches, paths,
  who did it.
- **Fold** (rule 3) long text that is rarely read or changed: its first lines, the rest one press away.
- **Leave out what holds nothing yet:** a bar at 0/7, a card that only reports (a history with no moves),
  a button with nothing to do (Rename on each row before its name is changed). A dashboard keeps its
  cards, so each is found in its place; one over many projects shows only those that hold something.
- **What stays, by its own rule:** the empty state of what the person can fill, one line and its action
  (rule 5); a button that something blocks and a form's submit, off, with why unless nothing changed
  (rule 13); the count beside a list's filters (rule 22); a switch's state word (rule 25).
- **Why:** each text is read or skipped on every visit, and the ones nobody needs hide the one that
  matters. Tried on the Team page, same data: 766 words became 76.
- **Don't:** cut what the person or an agent wrote (fold it), or a field's only visible name (its
  placeholder, where no label shows); hide a line by guessing from its form: a bold first line taken for
  a heading was an agent's question. Skip only names you know.
- **Check:** count the words before and after, on the same data. Then go through the page again: every
  field still has its name; no empty column, gap, keyboard stop or skeleton line is left behind; what
  remains reads right in every language and every variant of the text.
- **In CrossBoard:** a ticket's Timeline keeps its story folded; what "requested" means in a run
  report is behind one `InfoTip`.

## Engineering that keeps it reliable

### 15. The screen tells the truth

- What is shown comes from the server. After a change, every list that holds it is refreshed.
- A change drawn early and then refused is put back in view, with the reason. Success is never
  shown for something the server did not do.
- Old data (a second tab, someone else's change, a page left open) is checked again on focus, or the
  write is refused with a message. It never overwrites in silence.

### 16. One home for each piece of state

- What the page shows: the URL. Data: the server. Preferences: the browser's storage. Drafts:
  storage, per target.
- No second copy that can drift: a value read from the URL is not also kept in component state.

### 17. Safe to repeat

- A double click, a retry or a reload never does the thing twice: the control is off while pending
  and the request is safe to send again.
- A destructive or outward action (delete, send, pay, publish) happens only on the person's explicit
  action, and the server checks it again.

### 18. Nothing that worked stops working

- A shared component changed: open every screen that uses it.
- Old links still land (redirect them), and what the last version stored is still read.
- A slow or failed backend leaves a page that can be used, not a blank one.

### 19. Proved by use

- Each behaviour has a check that runs the real interface in a browser: the flow, the failure (the
  request intercepted and failed), 390 px, the state after Back and after a reload.
- A check is never weakened to make it pass.

## Done

### 20. Done means seen working

A change a person sees is done when:

- You used it in a running build from start to finish, as the person would. Reading the code or
  passing unit tests is not that.
- You walked the main flow; the empty, slow and failed states; the keyboard alone; 390 px; light and
  dark; in and back; a reload.
- There are screenshots of each changed state from the running app: desktop and 390 px, light and
  dark.
- There is a preview the human can open, with exactly what to try there.
- The hand-off lists **Rules I bent**, **Extras I added** (improvements beyond the ticket's words,
  for the human to keep or send back) and what is not done.

## The check

Before the hand-off, and as the reviewer's list. Each line is yes or no, and every rule has a line.
Lines 4 and 15 are also answered from the diff: one home for the state (rule 16), a check per
behaviour (rule 19).

| #   | Question                                                                                    | Rule   |
| --- | ------------------------------------------------------------------------------------------- | ------ |
| 1   | Is every choice among more than 7 a dropdown with search, paging and a fixed height?        | 1      |
| 2   | Is every button an icon with a tooltip and the same accessible name?                        | 2      |
| 3   | Did the change add nothing always visible that most visits do not need?                     | 3      |
| 4   | Filter, open an item, Back: same filter and scroll? After a reload too, from the URL alone?  | 4, 16  |
| 5   | Do empty, loading and failed each look designed, with a next step?                          | 5, 13  |
| 6   | Is there no step done by hand that the product could do?                                    | 6      |
| 7   | Does it look and read like the two nearest pages?                                           | 7, 12  |
| 8   | Does every action answer at once, with Undo in place of a confirm where it can be undone?   | 8      |
| 9   | Keyboard alone, start to finish, with the focus always visible?                             | 9      |
| 10  | 390 px, dark, a 200-character word, reduced motion: all hold?                               | 10     |
| 11  | Nothing slower than 100 ms to answer, nothing jumping as data arrives?                      | 11     |
| 12  | Type, fail the request, reload: is the text still there?                                    | 14     |
| 13  | Double click the action: did it happen once? Does a refused change go back in view?         | 15, 17 |
| 14  | Do the screens that share a changed component still work?                                   | 18     |
| 15  | Does each behaviour have a check that runs the real interface, none of them weakened?       | 19     |
| 16  | Screenshots, a preview with what to try, and the lists of rules bent and extras?            | 20     |
| 17  | Is help a person needs behind an info icon: named, focusable, and shown by hover, Tab and tap? | 21 |
| 18  | Does a filtered list show its count the same way, from the shared FilterCount?             | 22     |
| 19  | Does a field inside its own box show focus on the box only, with no second outline inside it, in every look? | 23 |
| 20  | Does every search find each item its list can open, nested ones too, and say when its scope is narrower? | 24 |
| 21  | Is an on or off state its own switch, with its state word, not an option in another control? | 25 |
| 22  | Does motion come from the tokens, from where the thing was, without blocking input, with fades under reduced motion? | 26 |
| 23  | Is every text said once, with no default, unchanged state or empty part shown but those rule 27 keeps? | 27 |

The numbers come from long-standing practice: the 0.1 s, 1 s and 10 s limits of response time, WCAG
2.2 level AA (contrast, visible focus, a 24 px minimum target), the 44 px touch target of the phone
platforms, and "never use a warning when you mean undo".
