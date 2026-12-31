import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useDiscardChanges } from '#/components/DiscardChanges'
import { BrowseButton } from '#/components/FolderPicker'
import { CopyPath, PathText } from '#/components/PathText'
import { SubmitButton } from '#/components/SubmitButton'
import { TrashIcon } from '#/components/TrashIcon'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Tip } from '#/components/ui/tooltip'
import { del, errorMessage, patch, post, type Project } from '#/lib/api'
import { folderName } from '#/lib/folderPick'
import { useInlineForm } from '#/lib/inlineForm'

export type Folder = Project['folders'][number]

/**
 * The plain folders a project with no software kind keeps its work in, by name: a ticket names one of
 * them, and agents read the list in get_project. The project's Folders page shows it (a project with a
 * software kind has none: its repositories are its work). While there is none, `workFolder` is the one the board keeps
 * for the project, and the page says where it is: the files an agent makes are there.
 */
export function ProjectFolders({
  head,
  projectId,
  folders,
  workFolder,
}: {
  /** The page's title line, around the button that adds a folder. */
  head: (action: ReactNode) => ReactNode
  projectId: string
  folders: Folder[]
  workFolder: string | null
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [editing, setEditing] = useState<number | 'new' | null>(null)
  // The add form leaves the page's focus with the button that opened it, once it has closed.
  const addButton = useRef<HTMLButtonElement>(null)
  const [focusAdd, setFocusAdd] = useState(false)
  // The Edit button of each folder, so the focus goes back to the one whose form has closed.
  const editButtons = useRef(new Map<number, HTMLButtonElement>())
  const [focusEdit, setFocusEdit] = useState<number | null>(null)
  useEffect(() => {
    if (focusAdd && editing === null) {
      addButton.current?.focus()
      setFocusAdd(false)
    }
    if (focusEdit !== null && editing === null) {
      editButtons.current.get(focusEdit)?.focus()
      setFocusEdit(null)
    }
  }, [focusAdd, focusEdit, editing])
  const remove = useMutation({
    mutationFn: (folderId: number) => del(`/api/projects/${projectId}/folders/${folderId}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('projectSettings.folders.removed'))
      // The removed folder's row and its Delete button are gone: the focus goes to Add folder, which is always there.
      setFocusAdd(true)
    },
    onError: (err) => toast.error(errorMessage(err)),
  })
  return (
    <section aria-label={t('projectSettings.folders.title')} className="max-w-3xl space-y-4">
      {head(
        editing !== 'new' && (
          <Button ref={addButton} disabled={editing !== null} onClick={() => setEditing('new')}>
            <Plus data-icon="inline-start" /> {t('projectSettings.folders.add')}
          </Button>
        ),
      )}
      {editing === 'new' && (
        <FolderForm
          projectId={projectId}
          onDone={() => {
            setEditing(null)
            setFocusAdd(true)
          }}
        />
      )}
      {folders.length === 0 && editing !== 'new' && (
        <div>
          <p className="text-sm text-muted-foreground">{t('projectSettings.folders.empty')}</p>
          {workFolder && <CopyPath path={workFolder} />}
        </div>
      )}
      <ul className={folders.length ? 'divide-y rounded-lg border' : 'hidden'}>
        {folders.map((f) =>
          editing === f.id ? (
            <li key={f.id} className="p-2">
              <FolderForm
                projectId={projectId}
                folder={f}
                onDone={() => {
                  setEditing(null)
                  setFocusEdit(f.id)
                }}
              />
            </li>
          ) : (
            <li key={f.id} className="flex items-start gap-2 px-4 py-3 text-sm" aria-label={f.name}>
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="break-words font-medium">{f.name}</div>
                <PathText path={f.path} className="font-mono text-xs text-muted-foreground" />
              </div>
              <Tip content={t('projectSettings.folders.edit')}>
                <Button
                  ref={(el) => {
                    if (el) editButtons.current.set(f.id, el)
                    else editButtons.current.delete(f.id)
                  }}
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('projectSettings.folders.editFolder', { name: f.name })}
                  disabled={editing !== null}
                  onClick={() => setEditing(f.id)}
                >
                  <Pencil />
                </Button>
              </Tip>
              <AlertDialog>
                <Tip content={t('projectSettings.folders.delete')}>
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('projectSettings.folders.deleteFolder', { name: f.name })}
                      />
                    }
                  >
                    <TrashIcon />
                  </AlertDialogTrigger>
                </Tip>
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>
                      {t('projectSettings.folders.deleteTitle', { name: f.name })}
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                      {t('projectSettings.folders.deleteDescription')}
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" onClick={() => remove.mutate(f.id)}>
                      {t('projectSettings.folders.delete')}
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            </li>
          ),
        )}
      </ul>
    </section>
  )
}

/** A folder's name and absolute path, added (no folder) or changed; the server checks the path exists. */
function FolderForm({
  projectId,
  folder,
  onDone,
}: {
  projectId: string
  folder?: Folder
  onDone: () => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [name, setName] = useState(folder?.name ?? '')
  const [folderPath, setFolderPath] = useState(folder?.path ?? '')
  // What the server refused (a path that is not there, a name in use), under the fields until one of them changes.
  const [refused, setRefused] = useState('')
  useEffect(() => setRefused(''), [name, folderPath])
  const save = useMutation({
    mutationFn: () => {
      const body = { name, path: folderPath }
      return folder
        ? patch(`/api/projects/${projectId}/folders/${folder.id}`, body)
        : post(`/api/projects/${projectId}/folders`, body)
    },
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['project', projectId] })
      toast.success(t('common.saved'))
      onDone()
    },
    onError: (err) => setRefused(errorMessage(err)),
  })
  const changed = name !== (folder?.name ?? '') || folderPath !== (folder?.path ?? '')
  const { cancel, question } = useDiscardChanges(changed && !save.isPending, onDone, {
    why: t('discardChanges.form'),
  })
  const onKeyDown = useInlineForm(cancel)
  return (
    <form
      onKeyDown={onKeyDown}
      className="space-y-3 rounded-lg border p-3"
      onSubmit={(e) => {
        e.preventDefault()
        if (save.isPending) return
        setRefused('')
        save.mutate()
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="folder-name">{t('projectSettings.folders.name')}</Label>
          <Input
            id="folder-name"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('projectSettings.folders.namePlaceholder')}
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="folder-path">{t('projectSettings.folders.path')}</Label>
          <div className="flex gap-2">
            <Input
              id="folder-path"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              placeholder={t('projectSettings.folders.pathPlaceholder')}
              className="min-w-0 font-mono"
              required
            />
            <BrowseButton
              mode="folder"
              start={folderPath}
              onPick={(picked) => {
                setFolderPath(picked)
                // The name comes from the folder only when the human has not typed one.
                setName((current) => current.trim() || folderName(picked))
              }}
            />
          </div>
        </div>
      </div>
      {refused && (
        <p role="alert" className="text-xs text-destructive [overflow-wrap:anywhere]">
          {refused}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={cancel}>
          {t('common.cancel')}
        </Button>
        <SubmitButton
          size="sm"
          missing={[
            !name.trim() && { label: t('projectSettings.folders.name'), field: 'folder-name' },
            !folderPath.trim() && { label: t('projectSettings.folders.path'), field: 'folder-path' },
          ]}
          disabled={save.isPending || (!!folder && !changed)}
        >
          {save.isPending
            ? t('projectSettings.saving')
            : folder
              ? t('projectSettings.save')
              : t('projectSettings.folders.add')}
        </SubmitButton>
      </div>
      {question}
    </form>
  )
}
