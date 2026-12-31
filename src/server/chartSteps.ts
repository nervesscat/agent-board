import { MAX_BOXES, MAX_TITLE } from '#/lib/decisionChart'
import { MAX_MAP } from './projectMap'

/** The fixed, ordered steps of the agents that draw a chart, make a UI draft or write a project's map (skill/steps). */
export const STEP_JOBS = ['chart', 'ui-draft', 'project-map'] as const
export type StepJob = (typeof STEP_JOBS)[number]

const files = import.meta.glob<string>('./skill/steps/*.md', {
  query: '?raw',
  import: 'default',
  eager: true,
})

export function jobSteps(job: StepJob): string {
  const text = files[`./skill/steps/${job}.md`]
  if (text === undefined) throw new Error(`no steps file for ${job}`)
  return text
    .replace(/\r\n/g, '\n')
    .replaceAll('{{MAX_TITLE}}', String(MAX_TITLE))
    .replaceAll('{{MAX_BOXES}}', String(MAX_BOXES))
    .replaceAll('{{MAX_MAP}}', String(MAX_MAP))
    .trim()
}
