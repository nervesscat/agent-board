/**
 * MADE-UP DATA for the clickable draft of the decision chart. Nothing here is read from or saved to the board: every
 * ticket shows this one chart. The real thing replaces it.
 */

export type ChartBox = {
  id: string
  title: string
  /** What an agent did to it since the person last looked. */
  mark?: 'new' | 'changed'
  /** A question splits in two: Yes goes on to the next box, No goes here and then back to the question. */
  no?: ChartBox
}

export type DraftState = 'making' | 'ready' | 'failed'

export const MAX_BOXES = 10
export const MAX_TITLE = 50

export const EXAMPLE_CHART: ChartBox[] = [
  { id: 'explain', title: 'You explain an idea' },
  { id: 'questions', title: 'The AI asks a few questions', mark: 'changed' },
  { id: 'appear', title: 'Ticket and chart appear' },
  { id: 'draft', title: 'A UI draft is made while you read the chart', mark: 'new' },
  {
    id: 'question',
    title: 'Is this what you want?',
    no: { id: 'change', title: 'Change the chart or the draft' },
  },
  { id: 'approve', title: 'You press Approve' },
  { id: 'build', title: 'The agent builds it' },
]

/** How long the pretended work takes. */
export const DRAFT_MS = 8000
