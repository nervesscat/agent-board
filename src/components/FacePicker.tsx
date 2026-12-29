import { ImagePlus } from 'lucide-react'
import { type KeyboardEvent, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { InfoTip } from '#/components/InfoTip'
import { LivelyCharacter, movesHere, usePointedAt } from '#/components/LivelyCharacter'
import { Button } from '#/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '#/components/ui/popover'
import { Tip } from '#/components/ui/tooltip'
import { CHARACTERS, type Character } from '#/lib/characters'
import { pictureUrl } from '#/lib/pictures'
import { cn } from '#/lib/utils'

const COLUMNS = 5

/** Where each key goes from `index` in the grid of characters; undefined for a key that moves nowhere. */
export function gridStep(key: string, index: number, count = CHARACTERS.length): number | undefined {
  const to = {
    ArrowRight: index + 1,
    ArrowLeft: index - 1,
    ArrowDown: index + COLUMNS,
    ArrowUp: index - COLUMNS,
    Home: 0,
    End: count - 1,
  }[key]
  if (to === undefined) return undefined
  return to >= 0 && to < count ? to : index
}

/** An agent's face as a button: it opens the 20 characters, one press to change, and the way to a picture of your own. */
export function FacePicker({
  label,
  character,
  picture,
  others,
  busy = false,
  onCharacter,
  onPicture,
  className = 'size-12',
}: {
  /** What the button does, as its name and tooltip. */
  label: string
  character: Character
  /** The uploaded picture it shows instead, if it has one. */
  picture: string | null
  /** The project's other agents, to mark the characters they have. */
  others: readonly { name: string; character: string }[]
  /** A picture is on its way. */
  busy?: boolean
  onCharacter: (character: Character) => void
  onPicture: (file: File) => void
  className?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [pointed, handlers] = usePointedAt()
  const file = useRef<HTMLInputElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const start = CHARACTERS.indexOf(character)
  /** The one tile Tab stops at: the last one the arrows came to. */
  const [stop, setStop] = useState(start)
  const [picked, setPicked] = useState(false)

  const move = (e: KeyboardEvent) => {
    const tiles = [...grid.current!.querySelectorAll('button')]
    const to = gridStep(e.key, tiles.indexOf(e.target as HTMLButtonElement))
    if (to === undefined) return
    e.preventDefault()
    setStop(to)
    tiles[to]!.focus()
  }

  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o)
        if (o) setStop(start)
      }}
    >
      {/* Under it: above, it would cover a jump. */}
      <Tip content={label} side="bottom">
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={label}
              aria-busy={busy}
              className={cn(
                'shrink-0 cursor-pointer rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring',
                busy && 'opacity-60',
                className,
              )}
            />
          }
          {...handlers}
        >
          {picture ? (
            <img src={pictureUrl(picture, 'small')} alt="" className="size-full rounded-full object-cover" />
          ) : (
            <LivelyCharacter
              character={character}
              playing={pointed && !open}
              arrives={picked}
              className="size-full"
            />
          )}
        </PopoverTrigger>
      </Tip>
      <PopoverContent align="start" initialFocus={current} className="w-auto gap-2">
        <div
          ref={grid}
          role="listbox"
          aria-label={t('projectAgents.characters')}
          className="grid grid-cols-5 gap-1"
          onKeyDown={move}
        >
          {CHARACTERS.map((c, i) => (
            <Tile
              key={c}
              ref={i === start ? current : undefined}
              character={c}
              selected={!picture && i === start}
              // One stop for Tab, the arrows for the rest.
              tabIndex={i === stop ? 0 : -1}
              usedBy={others.filter((a) => a.character === c).map((a) => a.name)}
              onPick={() => {
                setOpen(false)
                setPicked(true)
                onCharacter(c)
              }}
            />
          ))}
        </div>
        <div className="flex items-center gap-2 border-t pt-2">
          {picture && (
            <Tip content={t('projectAgents.ownPicture')}>
              <img
                src={pictureUrl(picture, 'small')}
                alt={t('projectAgents.ownPicture')}
                className="size-9 rounded-full object-cover ring-2 ring-primary ring-offset-2 ring-offset-popover"
              />
            </Tip>
          )}
          <Tip content={t('projectAgents.choosePicture')}>
            <Button
              type="button"
              variant="outline"
              size="icon"
              aria-label={t('projectAgents.choosePicture')}
              onClick={() => file.current?.click()}
            >
              <ImagePlus />
            </Button>
          </Tip>
          <InfoTip
            className="ml-auto"
            label={t('infoTip.about', { name: t('projectAgents.characters') })}
            text={[
              open && movesHere() && t('projectAgents.charactersMove'),
              t('projectAgents.charactersHelp'),
            ]
              .filter(Boolean)
              .join(' ')}
          />
        </div>
      </PopoverContent>
      {/* Outside the popover: the file dialog may close it before the file is chosen. */}
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (!f) return
          setOpen(false)
          onPicture(f)
        }}
      />
    </Popover>
  )
}

function Tile({
  ref,
  character,
  selected,
  tabIndex,
  usedBy,
  onPick,
}: {
  ref?: React.Ref<HTMLButtonElement>
  character: Character
  selected: boolean
  tabIndex: number
  usedBy: string[]
  onPick: () => void
}) {
  const { t } = useTranslation()
  const [pointed, handlers] = usePointedAt()
  const name = t(`characters.${character}`)
  const label = usedBy.length
    ? t('projectAgents.characterUsed', { character: name, names: usedBy.join(', ') })
    : name
  return (
    <Tip content={label} side="bottom">
      <button
        ref={ref}
        type="button"
        role="option"
        aria-selected={selected}
        aria-label={label}
        tabIndex={tabIndex}
        onClick={onPick}
        {...handlers}
        className={cn(
          'relative flex size-12 cursor-pointer items-center justify-center rounded-md outline-none hover:z-10 hover:bg-accent focus-visible:z-10 focus-visible:ring-2 focus-visible:ring-ring',
          selected && 'bg-accent ring-2 ring-primary',
        )}
      >
        <LivelyCharacter character={character} playing={pointed} className="size-10" />
        {usedBy.length > 0 && (
          <span
            aria-hidden
            data-used
            className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-muted-foreground"
          />
        )}
      </button>
    </Tip>
  )
}
