import type { TFunction } from 'i18next'

/** What a wait is for, in words, the same in the chart as in the story under it: its reason, or for `other` the note that says what (`spec`). */
export function waitTarget(reason: string, note: string, tr: TFunction): string {
  switch (reason) {
    case 'other':
      return note || tr('workTimeline.story.somethingElse')
    case 'lock':
      return note ? tr('workTimeline.story.lockNote', { note }) : tr('workTimeline.story.lock')
    case 'human':
      return tr('workTimeline.story.you')
    case 'mcp':
      return tr('workTimeline.story.mcp')
    default:
      return reason || tr('workTimeline.story.somethingElse')
  }
}
