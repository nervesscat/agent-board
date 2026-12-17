/**
 * The words a project's kind gives its board. A project's lead kind (`principalOf`: the kind it names as
 * lead, else the first of its kinds) decides them, so a project keeps the vocabulary of its lead whatever
 * its other kinds are. Software keeps the words the board has always had. The board's name is translated
 * in every language (`kindWords.board.<kind>`); the tag a project offers for a fault is data, written in
 * English like every tag, and it is the one tag the board treats as urgent, so a project's fault tag is
 * the one its lead kind gives.
 */

import type { TFunction } from 'i18next'

import { type Kind, principalOf } from './kinds'

/** The lead kind of a project: the kind whose words its board uses. */
export const leadKindOf = (
  kinds: readonly string[] | null | undefined,
  principal: string | null | undefined,
): Kind => principalOf(kinds, principal)

/** The name of the board in the language shown: the menu, the page title, the layout editor and the breadcrumb. */
export const boardLabel = (lead: Kind, t: TFunction): string => t(`kindWords.board.${lead}`)

/**
 * The tag a project offers for a ticket about a fault (a bug in software, a revision in art). Software keeps
 * `Bug`, the tag Needs you has always treated as urgent in To do.
 */
const FAULT_TAG: Record<Kind, string> = {
  software: 'Bug',
  music: 'Revision',
  art: 'Revision',
  writing: 'Revision',
  video: 'Revision',
  research: 'Issue',
  lawyer: 'Issue',
  accountant: 'Discrepancy',
  cybersecurity: 'Finding',
  life: 'Problem',
}

/** The fault tag of a lead kind. */
export const faultTagOf = (lead: Kind): string => FAULT_TAG[lead]

/**
 * The tags a new project is offered: the built-in four (`DEFAULT_TAG_SUGGESTIONS`), with its fault tag in
 * the place of `Bug`. Software gets the built-in list as it is.
 */
export const defaultTagSuggestionsFor = (lead: Kind, builtIn: readonly string[]): string[] =>
  builtIn.map((tag) => (tag === 'Bug' ? faultTagOf(lead) : tag))

/**
 * A sentence that names the board. Software reads the sentence it always had (`software`, its own key, left as it
 * is); every other kind reads its own (`kind`), with the board's name in `{{board}}`.
 */
export function boardSentence(
  lead: Kind,
  t: TFunction,
  software: 'ticketPage.archiveTip' | 'stagesEditor.description',
  kind: 'kindWords.archiveTip' | 'kindWords.stagesDescription',
): string {
  return lead === 'software' ? t(software) : t(kind, { board: boardLabel(lead, t) })
}
