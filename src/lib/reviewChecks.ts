/** The three questions every review answers (the review skill's), by the name it posts them under. */
const KNOWN = {
  reliable: 'reviewResult.check.reliable',
  works: 'reviewResult.check.works',
  base_issue: 'reviewResult.check.base',
} as const

export interface ReviewCheck {
  /** The text of a question this page knows; undefined for another check, shown as it was posted. */
  label?: (typeof KNOWN)[keyof typeof KNOWN]
  name: string
  value: string
  /** Whether it is a good answer; null for a word that is neither a yes nor a no. */
  good: boolean | null
}

const YES = /^(yes|pass(ed)?|ok|green|true)$/i
const NO = /^(no|fail(ed)?|red|false)$/i

/** The checks of a review as the page shows them. */
export function reviewChecks(checks: Record<string, string>): ReviewCheck[] {
  return Object.entries(checks).map(([name, value]) => {
    const said = YES.test(value) ? true : NO.test(value) ? false : null
    return {
      label: Object.hasOwn(KNOWN, name) ? KNOWN[name as keyof typeof KNOWN] : undefined,
      name,
      value,
      // "Will this have any issue with the latest version of the base branch?" is the one whose good answer is no.
      good: name === 'base_issue' && said !== null ? !said : said,
    }
  })
}
