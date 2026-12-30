import { createFileRoute } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { isCombined } from '#/lib/combined'
import { layoutLabel } from '#/lib/layout'

import { PAGE_TITLE } from '#/components/PageTitle'
import { Summary } from '#/components/Summary'

export const Route = createFileRoute('/projects/$id/')({ component: Overview })

function Overview() {
  const { t } = useTranslation()
  const { id } = Route.useParams()
  return (
    <div className="space-y-4">
      <h1 className={PAGE_TITLE}>{layoutLabel('nav.overview', t)}</h1>
      {isCombined(id) ? <Summary scope={id} /> : <Summary projectId={Number(id)} />}
    </div>
  )
}
