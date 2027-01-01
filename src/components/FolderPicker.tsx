import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUp, ChevronRight, Folder, FolderGit2, FolderOpen, FolderPlus, Home } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { InfoTip } from '#/components/InfoTip'
import { DelayedLoading } from '#/components/Loading'
import { PathInput } from '#/components/PathInput'
import { Button } from '#/components/ui/button'
import { Checkbox } from '#/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '#/components/ui/dialog'
import { Input } from '#/components/ui/input'
import { Skeleton } from '#/components/ui/skeleton'
import { Tip } from '#/components/ui/tooltip'
import { ApiError, errorMessage, get, post, type DirListing } from '#/lib/api'
import { composing } from '#/lib/composing'
import { hasWords } from '#/lib/findText'
import { crumbsOf } from '#/lib/folderCrumbs'
import { lastFolder, nativeFolderPicker, rememberFolder } from '#/lib/folderPick'

/** `checkout`: a git checkout is picked (repository dialog). `folder`: any folder is (project folders). */
export type PickMode = 'checkout' | 'folder'

/**
 * Browse folders on the board's machine and pick one. Git checkouts are marked; in checkout mode only a
 * checkout can be chosen, in folder mode any folder can.
 */
export function FolderPicker({
  open,
  onOpenChange,
  start,
  mode = 'checkout',
  onPick,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Where to open: the path already in the field when it is a folder, else the last one chosen, else home. */
  start?: string
  mode?: PickMode
  onPick: (path: string) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [dir, setDir] = useState('')
  const [typed, setTyped] = useState('')
  const [hidden, setHidden] = useState(false)
  const [filter, setFilter] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [createError, setCreateError] = useState('')
  // The places to try after a failed opening, in order: the field's folder, the last one chosen, home.
  const fallbacks = useRef<string[]>([])
  // Set by Enter in the address field: the field takes the path the listing names once it is listed.
  const submitted = useRef(false)
  // Set by typing in the address field, cleared by Enter and by any move to another folder: while it is set, a listing
  // that arrives names its folder but does not replace the text the human typed after Enter.
  const humanTyped = useRef(false)
  // Set by a move to another folder: the path of the folder moved to, until its listing (or its refusal) answers.
  // Unlike humanTyped, the listing takes the field even if the human typed while it loaded.
  const pendingMove = useRef<string | null>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const dialogRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  // Set by an entry: the folder it opens takes the focus once its listing is on screen.
  const openedFromList = useRef(false)
  // Set by Cancel: the New folder button takes the focus once the form has gone.
  const returnToNewFolder = useRef(false)
  const newFolderButton = useRef<HTMLButtonElement>(null)
  // Set by Create: the filter takes the focus once the form has gone (its input was focused and is removed).
  const focusFilterAfterCreate = useRef(false)
  useEffect(() => {
    if (!open) return
    // A blank field opens the last folder, as it did before: only a path with text in it is asked for as it is.
    const chain = [start?.trim() ? start : undefined, lastFolder()].filter((p): p is string => !!p)
    const [first, ...rest] = [...chain, '']
    fallbacks.current = rest
    humanTyped.current = false
    pendingMove.current = null
    // Browse opens the field's path as Enter does: the listing that answers takes the field's path as the board names
    // it (a trailing slash, a `..`). A reopen of the same folder lists no new path: the listing on screen then answers
    // below, and the flag waits for the next one only while that listing is not there (a refusal, or a loading one).
    submitted.current = true
    setDir(first ?? '')
    setTyped(first ?? '')
    setHidden(false)
    setFilter('')
    setCreating(false)
    setNewName('')
    setCreateError('')
    // The folder on screen is the one opened: no listing names a new path, so the field takes the path it lists now.
    if (first === dir && data && !error && !isPlaceholderData) {
      submitted.current = false
      setTyped(data.path)
    }
  }, [open, start])
  const { data, error, isFetching, isPending, isPlaceholderData, refetch } = useQuery({
    queryKey: ['fs-dirs', dir, hidden],
    queryFn: () =>
      get<DirListing>(`/api/fs/dirs?path=${encodeURIComponent(dir)}${hidden ? '&hidden=1' : ''}`),
    enabled: open,
    retry: false,
    placeholderData: (prev) => prev,
  })
  useEffect(() => {
    if (error && fallbacks.current.length) setDir(fallbacks.current.shift() ?? '')
  }, [error])
  // Keyed on the folder, not the listing: the same folder listed again (the hidden toggle) keeps what is typed.
  // A placeholder (the previous folder's listing while the next one loads) is not the folder on screen: it does not
  // write the field, so a typed path that is refused keeps its text.
  useEffect(() => {
    if (data && !isPlaceholderData) {
      fallbacks.current = []
      if (!humanTyped.current) setTyped(data.path)
    }
  }, [data?.path, isPlaceholderData])
  // Enter opened the typed path: once it is listed, the field shows the folder the board named for it (a trailing
  // slash, a `..`, or the same folder as before, which lists no new path), unless the human has typed since. A
  // refusal leaves the field as typed.
  useEffect(() => {
    if (!submitted.current || isPlaceholderData) return
    if (error) submitted.current = false
    else if (data) {
      submitted.current = false
      if (!humanTyped.current) setTyped(data.path)
    }
  }, [data, error, isPlaceholderData])
  // A move to another folder: the listing that answers (or the refusal) sets the field to the folder moved to, even if
  // the human typed while it loaded, so the text typed after the move goes on that folder, not the one left.
  useEffect(() => {
    const target = pendingMove.current
    if (target === null || isPlaceholderData || (!data && !error)) return
    pendingMove.current = null
    humanTyped.current = false
    if (data && !error) setTyped(data.path)
    else if (target) setTyped(target)
  }, [data, error, isPlaceholderData])
  useEffect(() => {
    if (!openedFromList.current || isPlaceholderData) return
    openedFromList.current = false
    // The first folder of the new listing; at the top folder (nothing above it), with none to show or a
    // refusal, the filter, so the focus stays in the picker (Up is disabled there, and would lose it).
    const target =
      (data?.parent ? listRef.current?.querySelector<HTMLButtonElement>('button[data-entry]') : null) ??
      filterRef.current
    target?.focus()
  }, [data, error, isPlaceholderData])
  // F4: once the New folder form has gone (Cancel), the focus goes back to the button that opened it.
  useEffect(() => {
    if (creating) return
    if (returnToNewFolder.current) {
      returnToNewFolder.current = false
      newFolderButton.current?.focus()
    }
    if (focusFilterAfterCreate.current) {
      focusFilterAfterCreate.current = false
      filterRef.current?.focus()
    }
  }, [creating])

  // The listing of the folder on screen: none while the next one loads or when it failed, so Choose never
  // picks the folder before it.
  const listing = isPlaceholderData || error ? undefined : data
  const entries = error ? [] : (data?.entries ?? [])
  const shown = entries.filter((e) => hasWords(filter, e.name))
  const canChoose = !!listing && (mode === 'folder' || listing.isRepo)
  // The address field holds a path the human has not opened with Enter: Choose takes the folder on screen, so
  // it waits until the field's path is opened, and says why.
  const notOpened = !!listing && typed !== listing.path

  // A move to another folder (an entry, Up, a crumb, Home, a new folder): the field shows the folder moved to while
  // its listing loads, and the listing then sets it (see pendingMove). Home (p = '') names no folder until it is listed.
  const goTo = (p: string) => {
    humanTyped.current = false
    // A move the human makes is the one asked for: a refusal of it shows, and no fallback of the opening replaces it.
    fallbacks.current = []
    if (p) setTyped(p)
    // The folder on screen is already listed: nothing loads, so there is no move to wait for.
    pendingMove.current = p !== dir ? p : null
    // The folder on screen is refused: it is asked again, as Enter asks it again (its refusal may be over).
    if (p === dir && error) void refetch()
    setDir(p)
  }
  const pick = (p: string) => {
    onPick(p)
    onOpenChange(false)
  }
  // The words for a refusal of the server, by the code it names, so each refusal says its own reason.
  const refusalText = (err: unknown) => {
    if (!(err instanceof ApiError)) return errorMessage(err)
    switch (err.code) {
      case 'missing':
        return t('folderPicker.missing')
      case 'unreadable':
        return t('folderPicker.noAccess')
      case 'not-folder':
        return t('folderPicker.notFolder')
      case 'relative':
        return t('folderPicker.notAbsolute')
      case 'loop':
        return t('folderPicker.loop')
      case 'too-long':
        return t('folderPicker.tooLong')
      case 'control-character':
        return t('folderPicker.controlCharacter')
      case 'invalid-name':
        return t('folderPicker.badName')
      case 'exists':
        return t('folderPicker.exists')
      case 'not-writable':
        return t('folderPicker.noWrite')
      default:
        return errorMessage(err)
    }
  }
  const create = useMutation({
    mutationFn: (name: string) =>
      post<{ path: string }>('/api/fs/dirs', { parent: listing?.path ?? '', name }),
    onSuccess: (made) => {
      qc.invalidateQueries({ queryKey: ['fs-dirs'] })
      setCreating(false)
      setNewName('')
      setCreateError('')
      openedFromList.current = true
      focusFilterAfterCreate.current = true
      goTo(made.path)
    },
    onError: (err) => setCreateError(refusalText(err)),
  })

  // Up and Down move between the folders of the list; Home and End go to its first and last.
  const focusEntry = (index: number) => {
    const items = listRef.current?.querySelectorAll<HTMLButtonElement>('button[data-entry]') ?? []
    if (items.length) items[Math.max(0, Math.min(items.length - 1, index))]?.focus()
  }
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button[data-entry]'))
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    if (at < 0) return
    if (e.key === 'ArrowDown') focusEntry(at + 1)
    else if (e.key === 'ArrowUp') focusEntry(at - 1)
    else if (e.key === 'Home') focusEntry(0)
    else if (e.key === 'End') focusEntry(items.length - 1)
    else return
    e.preventDefault()
  }

  // The crumbs of the folder on screen, kept while the next one loads; of the requested folder when it is
  // refused, unless the board names it relative (no place to start from, so no crumbs and no Up). The board
  // decides what is relative: its own platform, not this page.
  const relative = error instanceof ApiError && error.code === 'relative'
  const crumbs = data ? crumbsOf(data.path) : error && !relative ? crumbsOf(dir) : []
  // Up goes to the folder above the one on screen, or above the requested one when it is refused.
  const refusedUp = error ? crumbs[crumbs.length - 2]?.path : undefined
  const up = data?.parent ?? refusedUp ?? null
  const title = mode === 'folder' ? t('folderPicker.titleFolder') : t('folderPicker.title')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialogRef}
        className="max-sm:inset-0 max-sm:flex max-sm:h-dvh max-sm:flex-col max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:overflow-y-auto sm:max-w-xl focus-visible:outline-solid focus-visible:outline-2 max-sm:outline-offset-[-2px] focus-visible:outline-ring"
        // The picker takes the focus itself on open: not the filter, whose field would raise a phone's keyboard,
        // nor Up or Home, whose tooltips would open with it. Tab from there reaches Up, then the rest.
        initialFocus={() => dialogRef.current}
      >
        <DialogHeader>
          <div className="flex items-center gap-1.5">
            <DialogTitle>{title}</DialogTitle>
            <InfoTip
              label={t('infoTip.about', { name: title })}
              text={
                mode === 'folder' ? (
                  t('folderPicker.descriptionFolder')
                ) : (
                  <Trans
                    i18nKey="folderPicker.description"
                    components={{ repo: <FolderGit2 className="inline size-3.5" /> }}
                  />
                )
              }
            />
          </div>
        </DialogHeader>
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            e.stopPropagation()
            // A path the human submits is the one asked for: a refusal of it shows, and no fallback replaces it.
            fallbacks.current = []
            // Enter opens what is typed: the text is the human's again, and the listing that answers takes the field.
            humanTyped.current = false
            // A move still loading gives way to what is typed: its listing does not take the field.
            pendingMove.current = null
            // The folder on screen is the one typed: nothing is listed again, so Enter is handled here: the field
            // takes the listed path now. A refusal on screen is asked again (the folder may exist now); a listing
            // still loading takes the field when it arrives, unless the human has typed since.
            if (typed === dir && (listing || error)) {
              if (listing) {
                submitted.current = false
                setTyped(listing.path)
              } else {
                submitted.current = true
                void refetch()
              }
              return
            }
            submitted.current = true
            setDir(typed)
          }}
        >
          {/* On a wrapper: at the top folder the button is disabled, and a disabled button gets no hover. */}
          <Tip content={t('folderPicker.up')}>
            <span className="inline-flex">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                aria-label={t('folderPicker.up')}
                disabled={!up}
                onClick={() => {
                  if (!up) return
                  // The folder above takes the focus once listed: Up is disabled at the top, and a disabled button drops it.
                  openedFromList.current = true
                  goTo(up)
                }}
              >
                <ArrowUp />
              </Button>
            </span>
          </Tip>
          <Tip content={t('folderPicker.home')}>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={t('folderPicker.home')}
              onClick={() => {
                // Home may be on screen already (no listing change): the field goes back to the folder on screen.
                setTyped(data?.path ?? '')
                goTo('')
              }}
            >
              <Home />
            </Button>
          </Tip>
          <PathInput
            value={typed}
            onChange={(e) => {
              humanTyped.current = true
              setTyped(e.target.value)
            }}
            className="h-7 flex-1 text-xs"
            aria-label={t('folderPicker.path')}
          />
        </form>
        {crumbs.length > 0 && (
          <nav aria-label={t('folderPicker.crumbs')}>
            <ol className="flex flex-wrap items-center gap-0.5 text-xs">
              {crumbs.map((c, i) => (
                <li key={c.path} className="flex min-w-0 items-center gap-0.5">
                  {i > 0 && <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />}
                  <button
                    type="button"
                    aria-current={i === crumbs.length - 1 ? 'page' : undefined}
                    onClick={() => {
                      // A crumb opens its folder: the focus goes to its listing, as after an entry.
                      if (c.path !== dir) openedFromList.current = true
                      goTo(c.path)
                    }}
                    className="max-w-40 truncate rounded px-1 py-0.5 font-mono hover:bg-muted aria-[current=page]:font-semibold"
                  >
                    {c.label}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
        )}
        <div className="flex items-center gap-2">
          <Input
            ref={filterRef}
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && !composing(e)) {
                e.preventDefault()
                focusEntry(0)
              }
            }}
            placeholder={t('folderPicker.filterPlaceholder')}
            aria-label={t('folderPicker.filter')}
            className="h-7 min-w-0 flex-1 text-xs"
          />
          <label className="flex shrink-0 items-center gap-1.5 text-xs">
            <Checkbox checked={hidden} onCheckedChange={(v) => setHidden(v)} />
            {t('folderPicker.showHidden')}
          </label>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {refusalText(error)}
          </p>
        )}
        <ul
          ref={listRef}
          onKeyDown={onListKey}
          // On a phone the window is the whole screen, and the list takes what the rest leaves.
          className={`h-72 overflow-y-auto max-sm:h-auto max-sm:min-h-48 max-sm:flex-1 rounded-md border p-1 ${isFetching ? 'opacity-60' : ''}`}
          aria-label={t('folderPicker.folders')}
        >
          {isPending && !error && (
            <DelayedLoading label={t('loading.folders')} className="space-y-1">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="flex items-center gap-2 px-2 py-1">
                  <Skeleton className="size-4 shrink-0" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              ))}
            </DelayedLoading>
          )}
          {!error && data && entries.length === 0 && (
            <li className="p-2 text-sm text-muted-foreground">{t('folderPicker.none')}</li>
          )}
          {!error && data && entries.length > 0 && shown.length === 0 && (
            <li className="p-2 text-sm text-muted-foreground">{t('folderPicker.noMatch')}</li>
          )}
          {shown.map((e) => (
            <li key={e.path}>
              <button
                type="button"
                data-entry
                onClick={() => {
                  openedFromList.current = true
                  goTo(e.path)
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                {e.isRepo ? (
                  <FolderGit2 className="size-4 shrink-0 text-primary" />
                ) : (
                  <Folder className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{e.name}</span>
                {e.isRepo && (
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {t('folderPicker.git')}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
        {!error && data?.truncated && (
          <p className="text-xs text-muted-foreground">{t('folderPicker.truncated')}</p>
        )}
        <div className="space-y-2">
          {creating ? (
            <form
              className="flex items-start gap-1.5"
              onSubmit={(e) => {
                e.preventDefault()
                e.stopPropagation()
                if (listing && !create.isPending) create.mutate(newName.trim())
              }}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <Input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  aria-label={t('folderPicker.newFolderName')}
                  placeholder={t('folderPicker.newFolderName')}
                  aria-invalid={!!createError}
                  aria-describedby={createError ? 'new-folder-error' : undefined}
                  className="h-7 text-xs"
                />
                {createError && (
                  <p id="new-folder-error" role="alert" className="text-xs text-destructive">
                    {createError}
                  </p>
                )}
              </div>
              <Button type="submit" size="sm" disabled={!newName.trim() || !listing || create.isPending}>
                {t('folderPicker.create')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  returnToNewFolder.current = true
                  setCreating(false)
                  setCreateError('')
                }}
              >
                {t('common.cancel')}
              </Button>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                ref={newFolderButton}
                type="button"
                variant="outline"
                size="sm"
                disabled={!listing?.writable}
                onClick={() => setCreating(true)}
              >
                <FolderPlus /> {t('folderPicker.newFolder')}
              </Button>
              {listing && !listing.writable && (
                <span className="text-xs text-muted-foreground">{t('folderPicker.readOnly')}</span>
              )}
            </div>
          )}
        </div>
        <DialogFooter className="max-sm:flex-col sm:items-center">
          <span className="mr-auto text-xs text-muted-foreground empty:hidden">
            {mode === 'checkout' &&
              listing &&
              (listing.isRepo ? t('folderPicker.isRepo') : t('folderPicker.notRepo'))}
          </span>
          {notOpened && (
            <span id="folder-open-hint" className="text-xs text-muted-foreground">
              {t('folderPicker.pressEnter')}
            </span>
          )}
          <Button
            type="button"
            disabled={!canChoose || notOpened}
            aria-describedby={notOpened ? 'folder-open-hint' : undefined}
            onClick={() => listing && pick(listing.path)}
          >
            {t('folderPicker.use')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * The Browse button beside a folder path field. In the desktop app (local mode) it opens the system's
 * folder dialog; a native failure says so and opens the in-app browser; cancelling does nothing. Elsewhere
 * it opens the in-app browser. Either way the chosen path is remembered as the last folder used.
 */
export function BrowseButton({
  mode,
  start,
  onPick,
}: {
  mode: PickMode
  /** The path in the field: where the picker opens when it is a folder. */
  start: string
  onPick: (path: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const choose = (path: string) => {
    rememberFolder(path)
    onPick(path)
  }
  const browse = async () => {
    const native = nativeFolderPicker()
    if (native) {
      try {
        const picked = await native(start)
        if (picked) choose(picked)
        return
      } catch {
        toast.error(t('folderPicker.nativeFailed'))
      }
    }
    setOpen(true)
  }
  return (
    <>
      <Button type="button" variant="outline" className="shrink-0" onClick={browse}>
        <FolderOpen data-icon="inline-start" /> {t('folderPicker.browse')}
      </Button>
      <FolderPicker open={open} onOpenChange={setOpen} start={start} mode={mode} onPick={choose} />
    </>
  )
}
