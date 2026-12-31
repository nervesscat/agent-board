/**
 * MADE-UP DATA for the clickable draft of the decision chart. Nothing here is read from or saved to the board: every
 * ticket shows this one chart, and an "agent's" answer is one of the canned ones below. The real thing replaces it.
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
  { id: 'questions', title: 'The AI asks a few questions' },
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

/** What an "agent" calls a box when it is asked to change it. */
export const REWORDED: Record<string, string> = {
  explain: 'You write down an idea',
  questions: 'You answer up to three questions',
  appear: 'You see the ticket and its chart',
  draft: 'You read the chart, the UI draft follows',
  question: 'Is everything right?',
  change: 'Say what should be different',
  approve: 'You approve both at once',
  build: 'You get the finished feature',
}
export const REWORDED_OTHER = 'The same step, said more simply'

/** The box an "agent" adds when it is asked to change the whole chart. */
export const ADDED = { id: 'message', title: 'You get a message when it is done' }

/** How long the pretended work takes. */
export const DRAFT_MS = 8000
export const ASK_MS = 1800
