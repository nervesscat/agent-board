import { createFileRoute } from '@tanstack/react-router'
import { FolderGit2, Pencil, Plus } from 'lucide-react'
import { useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'

import { Empty } from '#/components/Empty'
import { DelayedLoading } from '#/components/Loading'
import { RepoDialog } from '#/components/RepoDialog'
import { Button } from '#/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#/components/ui/card'
import { Skeleton } from '#/components/ui/skeleton'
import type { Repo } from '#/lib/api'
import { useProject } from '#/lib/project'
import { useHydrated } from '#/lib/useHydrated'

export const Route = createFileRoute('/projects/$id/repositories')({ component: Repositories })

function Repositories() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  const { data: project, isLoading } = useProject(id)
  const hydrated = useHydrated()
  const [editing, setEditing] = useState<Repo | null>(null)
  const [editOpen, setEditOpen] = useState(false)
  const [adding, setAdding] = useState(false)
  // Only this project's repos; one moved to another project (edit dialog) leaves the list.
  const repos = project?.repos ?? []
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{t('repositories.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('repositories.description')}</p>
        </div>
        <Button className="w-full sm:w-auto" onClick={() => setAdding(true)}>
          <Plus data-icon="inline-start" /> {t('repositories.new')}
        </Button>
      </div>
      {!hydrated || isLoading ? (
        <DelayedLoading label={t('loading.repositories')}>
          <div aria-hidden className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
        </DelayedLoading>
      ) : repos.length ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {repos.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => {
                setEditing(r)
                setEditOpen(true)
              }}
              className="group min-w-0 text-left"
            >
              {/* The whole card opens the repository's window: the pencil says so, and the card answers the pointer. */}
              <Card className="h-full transition-shadow group-hover:ring-foreground/30">
                <CardHeader>
                  <CardTitle className="flex items-center gap-2">
                    <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 wrap-anywhere">{r.name}</span>
                    <Pencil
                      aria-hidden
                      className="ml-auto size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground"
                    />
                  </CardTitle>
                  {r.githubRepo && (
                    <CardDescription className="truncate font-mono text-xs">{r.githubRepo}</CardDescription>
                  )}
                </CardHeader>
                {/* The whole path, on as many lines as it takes: its end is what names the folder. */}
                <CardContent className="text-xs [overflow-wrap:anywhere] text-muted-foreground">
                  <Trans
                    i18nKey="repositories.baseLine"
                    values={{ branch: r.baseBranch, path: r.repoPath }}
                    components={{ path: <span className="font-mono" /> }}
                  />
                </CardContent>
              </Card>
            </button>
          ))}
        </div>
      ) : (
        <Empty>{t('repositories.empty')}</Empty>
      )}
      <RepoDialog open={adding} onOpenChange={setAdding} defaultProjectId={Number(id)} />
      {/* The repo stays set while the dialog animates closed, so its title does not flip. */}
      {editing && <RepoDialog open={editOpen} onOpenChange={setEditOpen} repo={editing} />}
    </div>
  )
}
