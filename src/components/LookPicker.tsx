import { Check, Plus } from 'lucide-react'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { CODE_FIELD } from '#/lib/codeField'
import { SECTION_TITLE } from '#/components/TitleTip'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import {
  applyPrimary,
  lookAttributes,
  PLAIN,
  readLook,
  readPrimary,
  setLook,
  setPrimary,
  TOY,
} from '#/lib/look'
import { LOOKS, type Look } from '#/themes'

import { PLAIN_LOOK_DARK, PLAIN_LOOK_LIGHT } from './lookTokens'

/** An example of the format the colour field takes (a hex value, not text to translate). */
const HEX_EXAMPLE = '#rrggbb' // i18n-ignore: a hex colour format

/** The preset primary colours offered under the colour field. */
const PRESET_COLOURS = [
  { hex: '#e11d48', name: 'rose' },
  { hex: '#ea580c', name: 'orange' },
  { hex: '#ca8a04', name: 'amber' },
  { hex: '#16a34a', name: 'emerald' },
  { hex: '#0891b2', name: 'teal' },
  { hex: '#2563eb', name: 'blue' },
  { hex: '#7c3aed', name: 'violet' },
  { hex: '#6b7280', name: 'gray' },
] as const

/**
 * The board's look, in Settings: the default one (the toy board, which a new board starts in),
 * the plain one and one card per theme. Each card draws a miniature of
 * the board in that look, in the current light or dark scheme, with its name and one line about it.
 * Choosing a card applies it at once and remembers it. Below the cards, the primary colour (the simple
 * kind of look: the person picks a colour, and every look takes it from --user-primary).
 */
export function LookPicker() {
  const { t } = useTranslation()
  // What is stored is read after mount, so the first render matches the server's (none picked, no colour).
  const [look, setLookState] = useState<string | null>(null)
  const [primary, setPrimaryState] = useState<string | null>(null)
  const [dark, setDark] = useState(false)
  const [draft, setDraft] = useState('')
  // The colour field stays in the page when the Reset button goes, so a keyboard user keeps their place.
  const field = useRef<HTMLInputElement>(null)
  // The Plain card is drawn at the page's root font size, which a look can change at a width (Zen) or the
  // browser can change, so the card is drawn again when the window is resized.
  const [, redraw] = useState(0)
  useEffect(() => {
    setLookState(readLook())
    setPrimaryState(readPrimary())
    const root = document.documentElement
    const follow = () => setDark(root.classList.contains('dark'))
    follow()
    // The scheme changes in the board's own Theme section above, and in the system's own setting.
    const observer = new MutationObserver(follow)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    const resized = () => redraw((count) => count + 1)
    window.addEventListener('resize', resized)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resized)
    }
  }, [])

  const pick = (slug: string) => {
    setLook(slug)
    setLookState(slug)
  }
  const pickColour = (hex: string | null) => {
    setPrimary(hex)
    setPrimaryState(hex)
    applyPrimary(hex)
  }

  return (
    <section id="look" className="scroll-mt-16 space-y-3">
      <h2 className={SECTION_TITLE}>{t('settings.board.look.title')}</h2>

      <div className="space-y-2">
        <Label htmlFor="look-colour" className="text-sm">
          {t('settings.board.look.colour')}
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          {/* A complete #rrggbb typed here is kept at once. (There is no native colour wheel: a native colour
              input reports no change when the colour it shows is picked again, so a colour could not always be kept.) */}
          <Input
            ref={field}
            id="look-colour"
            type="text"
            aria-label={t('settings.board.look.colour')}
            value={draft}
            placeholder={HEX_EXAMPLE}
            maxLength={7}
            {...CODE_FIELD}
            className="w-28 font-mono"
            onChange={(event) => {
              const typed = event.currentTarget.value
              setDraft(typed)
              if (/^#[0-9a-f]{6}$/i.test(typed)) pickColour(typed.toLowerCase())
            }}
          />
          {/* Presets: a button always reports its choice, so every colour here is kept, the default grey included. */}
          <div role="group" aria-label={t('settings.board.look.colour')} className="flex flex-wrap gap-1.5">
            {PRESET_COLOURS.map(({ hex, name }) => {
              const colour = `${t(`stagesEditor.color.${name}`)} ${hex}`
              return (
                <Tip key={hex} content={colour}>
                  <button
                    type="button"
                    aria-label={colour}
                    aria-pressed={primary === hex}
                    onClick={() => {
                      setDraft('')
                      pickColour(hex)
                    }}
                    className={`size-6 rounded-full border shadow-xs forced-color-adjust-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${primary === hex ? 'ring-2 ring-foreground ring-offset-2 ring-offset-background' : ''}`}
                    style={{ backgroundColor: hex }}
                  />
                </Tip>
              )
            })}
          </div>
          {primary && (
            <>
              <span className="text-sm text-muted-foreground">{primary.toUpperCase()}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDraft('')
                  pickColour(null)
                  field.current?.focus()
                }}
              >
                {t('settings.board.look.colourReset')}
              </Button>
            </>
          )}
        </div>
      </div>

      <div
        role="radiogroup"
        aria-label={t('settings.board.look.title')}
        className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3"
      >
        <LookCard
          selected={look === TOY}
          label={t('settings.board.look.default')}
          description={t('lookText.toy')}
          onPick={() => pick(TOY)}
          dark={dark}
          slug={TOY}
        />
        <LookCard
          selected={look === PLAIN}
          label={t('settings.board.look.plain')}
          description={t('settings.board.look.plainText')}
          onPick={() => pick(PLAIN)}
          dark={dark}
        />
        {LOOKS.filter((item) => item.slug !== TOY).map((item) => (
          <ThemeCard key={item.slug} look={item} selected={look === item.slug} dark={dark} onPick={pick} />
        ))}
      </div>
    </section>
  )
}

function ThemeCard({
  look,
  selected,
  dark,
  onPick,
}: {
  look: Look
  selected: boolean
  dark: boolean
  onPick: (slug: string) => void
}) {
  const { t } = useTranslation()
  return (
    <LookCard
      selected={selected}
      label={look.label}
      description={t(`lookText.${look.slug}`)}
      onPick={() => onPick(look.slug)}
      dark={dark}
      slug={look.slug}
    />
  )
}

/**
 * One card: a button that is a radio in its group, so it is one Tab stop per card and takes Space and Enter.
 * The name is its label, the line about the look its tooltip, and the miniature is decoration (hidden from the reader).
 */
function LookCard({
  selected,
  label,
  description,
  onPick,
  dark,
  slug,
}: {
  selected: boolean
  label: string
  description?: string
  onPick: () => void
  dark: boolean
  slug?: string
}) {
  return (
    <Tip content={description}>
      <button
        type="button"
        role="radio"
        aria-checked={selected}
        aria-label={label}
        data-look={slug ?? PLAIN}
        onClick={onPick}
        className={`flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-2 text-left text-card-foreground transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${selected ? 'border-primary ring-2 ring-primary' : ''}`}
      >
        <Miniature slug={slug} dark={dark} />
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{label}</span>
          {selected && <Check className="size-3.5 shrink-0" aria-hidden />}
        </span>
      </button>
    </Tip>
  )
}

/**
 * The app's stylesheets as one constructed sheet, parsed once and shared by every miniature. A miniature
 * is drawn in a shadow root, so the look of the page around it does not reach it, and the look on the card
 * does not reach the page: each card shows exactly its own look.
 */
let appSheet: CSSStyleSheet | null = null
function sharedAppSheet(): CSSStyleSheet {
  if (appSheet) return appSheet
  const sheet = new CSSStyleSheet()
  sheet.replaceSync(
    Array.from(document.styleSheets, (style) =>
      Array.from(style.cssRules, (rule) => rule.cssText).join('\n'),
    ).join('\n'),
  )
  appSheet = sheet
  return sheet
}

/** A miniature of the board: its own shadow root, with the app's styles and the card's own look. */
function Miniature({ slug, dark }: { slug?: string; dark: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [mount, setMount] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const element = host.current
    if (!element) return
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
    shadow.adoptedStyleSheets = [sharedAppSheet()]
    const root = document.createElement('div')
    shadow.appendChild(root)
    setMount(root)
    return () => {
      root.remove()
      setMount(null)
    }
  }, [])
  return (
    <div
      ref={host}
      aria-hidden
      inert
      className="block w-full overflow-hidden rounded-md border"
      style={{ contain: 'content' }}
    >
      {mount && createPortal(<Scene slug={slug} dark={dark} />, mount)}
    </div>
  )
}

/**
 * The Plain card's style: the plain look's own tokens and its weight. Its spacing and radii are given in
 * pixels (the plain look's 4 px spacing unit and 10 px radius), so a look's root font size does not change them.
 */
function plainScene(dark: boolean): CSSProperties {
  return {
    ...(dark ? PLAIN_LOOK_DARK : PLAIN_LOOK_LIGHT),
    fontWeight: 400,
  } as CSSProperties
}

/**
 * What the miniature draws, in the card's look: two columns, a ticket card with a badge and one with a button. One
 * title shows the letters; the rest is shapes, as the same words on every card would only be read again.
 */
function Scene({ slug, dark }: { slug?: string; dark: boolean }) {
  const { t } = useTranslation()
  const card = 'space-y-1.5 rounded-md border bg-card p-1.5 text-card-foreground shadow-sm'
  return (
    <div
      {...lookAttributes(slug)}
      className={`${dark ? 'dark ' : ''}bg-background text-foreground grid min-h-20 grid-cols-2 gap-2 p-2 text-[11px] leading-tight`}
      style={slug ? undefined : plainScene(dark)}
    >
      <div className="rounded-md bg-muted/60 p-1.5">
        <div data-slot="card" className={card}>
          <div className="font-medium">{t('settings.board.look.sample')}</div>
          <Badge variant="secondary" className="h-4 w-9" />
        </div>
      </div>
      <div className="rounded-md bg-muted/60 p-1.5">
        <div data-slot="card" className={card}>
          <div className="my-1 h-1.5 w-3/4 rounded-full bg-muted-foreground/40" />
          <Button size="sm" className="h-5 px-2">
            <Plus className="size-3" />
          </Button>
        </div>
      </div>
    </div>
  )
}
