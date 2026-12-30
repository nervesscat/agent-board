/**
 * What a pasted plain text is, so the editor keeps it as it was copied: `markdown` is formatted, `code` (a stack
 * trace, a diff, a program) becomes a code block, and any other `text` goes in letter by letter, `__init__` with its
 * underscores. Judged from the text alone: a wrong guess is undone with Ctrl+Z, and Ctrl+Shift+V always means `text`.
 */
export type Pasted = 'markdown' | 'code' | 'text'

/** A fence settles it: code and all, it is markdown. */
const FENCE = /^ {0,3}(```|~~~)/m

/** What only a machine writes, whatever else is in the text. */
const CODE = [
  // A line of a stack trace: JavaScript and Java, then Python.
  /^\s+at .*(\((<anonymous>|native|Native Method|Unknown Source|[^)]*:\d+[^)]*)\)|\S:\d+(:\d+)?)\s*$/m,
  /^Traceback \(most recent call last\):/m,
  /^\s*File "[^"]+", line \d+/m,
  // A diff, a script, a prompt with its command.
  /^(diff --git |@@ -\d+(,\d+)? \+\d+|--- a\/|\+\+\+ b\/)/m,
  /^#!\//,
  /^\$ [a-z./~]/m,
]

/** Lines that say what they are: one of a program, of a log. Two of them make the text one. */
const CODE_LINE = [
  /[{}]\s*$|[=(.'"\]].*;\s*$|^\s*[}\])]+[;,]?\s*$|=>\s*$/,
  /^\s*<\/?[a-z][^>]*>.*$/i,
  /^\s*(SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|FROM|WHERE|JOIN)\b/,
  /^\[?(\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d/,
]

/** Marks nobody writes by accident in a letter or a note. */
const MARKDOWN = [
  /^#{2,6} \S/m,
  /^# \S.*\n\s*\n/m,
  // The rule under a table's head.
  /^ {0,3}\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)+\|?[ \t]*$/m,
  /^\s*[-*+] \[[ xX]\] \S/m,
  /\[[^\]\n]+\]\((https?:\/\/|mailto:|[/#])[^)\s]*\)/,
  // Bold and code as words of a sentence: not the stars of `src/**/*.ts`, nor `f(**args)`.
  /(^|[\s(])\*\*[^\s*][^*\n]*\*\*(?=$|[\s).,;:!?])/m,
  /(^|[\s(])`[^`\n]+`(?=$|[\s).,;:!?])/m,
]

const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+\S/
/** What tells the lines set in of a program from those of a poem: a call, an operator, a word of the language. */
const CODE_WORDS =
  /\w\(|[{}\\|$]|\w ?[=!<>]=? ?[\w"'([{]|<\/?\w|^\s*(def|class|return|import|const|let|var|function|else|elif|while)\b/m
/** `key: value`, as in a settings file. */
const KEY_LINE = /^\s*(- )?[\w.-]+:(\s|$)/

/** Whether a line is set in from the edge with no list above it to belong to. */
function setIn(lines: string[]): boolean {
  let list = false
  for (const line of lines) {
    if (!line.trim()) continue
    const indented = /^( {2,}|\t)/.test(line)
    if (indented && !list) return true
    if (!indented) list = LIST_ITEM.test(line)
  }
  return false
}

export function kindOfPaste(text: string): Pasted {
  if (FENCE.test(text)) return 'markdown'
  const lines = text.split('\n').filter((line) => line.trim())
  if (lines.length > 1) {
    if (CODE.some((sign) => sign.test(text))) return 'code'
    const said = lines.filter((line) => CODE_LINE.some((sign) => sign.test(line))).length
    if (said >= 2 && said >= lines.length / 4) return 'code'
  }
  if (MARKDOWN.some((sign) => sign.test(text))) return 'markdown'
  if (lines.length > 1) {
    const keys = lines.filter((line) => KEY_LINE.test(line)).length
    if (setIn(lines) && (CODE_WORDS.test(text) || keys > 1)) return 'code'
    if (lines.filter((line) => LIST_ITEM.test(line)).length > 1) return 'markdown'
  }
  return 'text'
}

/**
 * The language of the editor a text was copied from, '' when it does not say, null when it was not copied from one.
 * VS Code says it outright; others leave a page of their own colours, set in one unbreakable block.
 */
export function editorLanguage(html: string, vscode: string): string | null {
  if (vscode) {
    try {
      return String((JSON.parse(vscode) as { mode?: unknown }).mode ?? '')
    } catch {
      return ''
    }
  }
  return /^\s*(<meta[^>]*>)?\s*<div[^>]*style="[^"]*white-space:\s*pre\b/i.test(html) ? '' : null
}

/** Whether a copied page has formatting of its own to keep, not only the letters in a wrapper. */
export const hasFormatting = (html: string) =>
  /data-pm-slice|<(p|div|ul|ol|li|table|h[1-6]|pre|blockquote|a|b|strong|i|em|u|s|del|code|br|img|hr)[\s>/]/i.test(
    html,
  )

/**
 * A page as Word and Outlook copy it, its lists as lists. They write each item as a paragraph that notes its level
 * and has its bullet or number in letters, and pasted as they are the items were lines that start with a "·" and a
 * gap. Other programs copy a list as one.
 */
export function withWordLists(html: string): string {
  if (!/mso-list:\s*l\d/i.test(html)) return html
  const page = new DOMParser().parseFromString(html, 'text/html')
  // The lists open at this point, the outermost first.
  const open: HTMLElement[] = []
  for (const item of page.querySelectorAll<HTMLElement>('p[style*="mso-list"]')) {
    const level = Number(/mso-list:[^;]*\blevel(\d+)/i.exec(item.getAttribute('style')!)?.[1])
    if (!level) continue
    const mark = item.querySelector('[style*="mso-list:Ignore" i]')
    const sign = mark?.textContent?.trim() ?? ''
    mark?.remove()
    const kind = /^\(?([\da-z]{1,5})[.)]$/i.test(sign) ? 'ol' : 'ul'
    // Another paragraph since the last item ends the lists; so does another kind of list at this level.
    if (item.previousElementSibling !== open[0]) open.length = 0
    open.length = Math.min(open.length, level)
    if (open.length === level && open.at(-1)!.localName !== kind) open.length = level - 1
    while (open.length < level) {
      const list = page.createElement(open.length === level - 1 ? kind : 'ul')
      const start = parseInt(sign.replace('(', ''), 10)
      if (kind === 'ol' && start > 1) list.setAttribute('start', String(start))
      const outer = open.at(-1)
      if (outer) (outer.lastElementChild ?? outer.appendChild(page.createElement('li'))).append(list)
      else item.before(list)
      open.push(list)
    }
    const entry = page.createElement('li')
    entry.append(...item.childNodes)
    open.at(-1)!.append(entry)
    item.remove()
  }
  return page.body.innerHTML
}

/** The web addresses in a text and what stands between them, in order. */
export function withAddresses(text: string): { text: string; href?: string }[] {
  const parts: { text: string; href?: string }[] = []
  let at = 0
  for (const m of text.matchAll(/https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)\]}]/g)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index) })
    parts.push({ text: m[0], href: m[0] })
    at = m.index + m[0].length
  }
  if (at < text.length) parts.push({ text: text.slice(at) })
  return parts
}
