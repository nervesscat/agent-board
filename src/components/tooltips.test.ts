import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * Every hover tooltip in the app goes through the one shadcn Tooltip (`Tip` in `ui/tooltip.tsx`), never
 * the browser's own `title` tooltip. These read the source: a `title=` on an element or on a component
 * that hands it to the DOM, or a second way to show a tooltip, fails here.
 */

const SRC = path.join(import.meta.dirname, '..')

const files = (readdirSync(SRC, { recursive: true }) as string[])
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => f.split(path.sep).join('/'))
  .sort()

const parse = (file: string) =>
  ts.createSourceFile(
    file,
    readFileSync(path.join(SRC, file), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  )

/** Every JSX `title=` in a file: the element or component it is on, and where. */
function titles(file: string) {
  const source = parse(file)
  const found: { tag: string; attrs: string[]; line: number }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(source) === 'title') {
      const element = node.parent.parent as ts.JsxOpeningElement | ts.JsxSelfClosingElement
      found.push({
        tag: element.tagName.getText(source),
        attrs: element.attributes.properties.flatMap((p) =>
          ts.isJsxAttribute(p) ? [p.name.getText(source)] : [],
        ),
        line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/**
 * The `title`s that stay. Native ones: the PDF viewer's and the preview window's frames are named by
 * their title. The others are component props that only print a heading, never a tooltip.
 */
const ALLOWED: Record<string, (t: { tag: string; attrs: string[] }) => boolean> = {
  'components/Gallery.tsx': (t) => t.tag === 'iframe',
  // An iframe's title is what names it to a screen reader, never a tooltip.
  'components/PreviewWindow.tsx': (t) => t.tag === 'iframe',
  'components/Summary.tsx': (t) => ['Section', 'Row', 'TicketLink'].includes(t.tag),
}

const importsOf = (file: string) =>
  parse(file).statements.flatMap((s) =>
    ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) ? [s.moduleSpecifier.text] : [],
  )

describe('tooltips', () => {
  it('finds the source files', () => {
    expect(files).toContain('components/ui/tooltip.tsx')
    expect(files.length).toBeGreaterThan(50)
  })

  it('leaves no title tooltip outside the allowed ones', () => {
    const left = files.flatMap((file) =>
      titles(file)
        .filter((t) => !ALLOWED[file]?.(t))
        .map((t) => `${file}:${t.line} <${t.tag} title=…>`),
    )
    expect(left).toEqual([])
  })

  it('keeps the allowed titles where they are', () => {
    const kept = (file: string) => titles(file).map((t) => t.tag)
    expect(kept('components/Gallery.tsx')).toEqual(['iframe'])
    expect(kept('routes/projects.$id.agents.tsx')).not.toContain('Input')
  })

  it('shows tooltips only through the shared one', () => {
    const direct = files.filter(
      (file) =>
        file !== 'components/ui/tooltip.tsx' &&
        importsOf(file).some(
          (m) => m === '@base-ui/react/tooltip' || m.startsWith('@base-ui/react/tooltip/'),
        ),
    )
    expect(direct).toEqual([])
  })

  it('gives every component that had a title tooltip the shared one', () => {
    // These had a `title` (or a `tip`) tooltip; each now uses `Tip`, or ActionButton, which does.
    const had = [
      'components/Actor.tsx',
      'components/AgentPicker.tsx',
      'components/Attachments.tsx',
      'components/CommandPalette.tsx',
      'components/DailyView.tsx',
      'components/Devices.tsx',
      'components/FolderPicker.tsx',
      'components/NotificationCenter.tsx',
      'components/RunsSettings.tsx',
      'components/CopyButton.tsx',
      'components/Updates.tsx',
      'components/UpdateCard.tsx',
      'components/ui/dialog.tsx',
      'components/Gallery.tsx',
      'components/ListInput.tsx',
      'components/Markdown.tsx',
      'components/Needs.tsx',
      'components/PdfThumb.tsx',
      'components/EditableText.tsx',
      'components/PendingFiles.tsx',
      'components/Preview.tsx',
      'components/PostTools.tsx',
      'components/ProjectSwitcher.tsx',
      'components/PrState.tsx',
      'components/PushDot.tsx',
      'components/ReachBadge.tsx',
      'components/ReportDueBanner.tsx',
      'components/ReviewResult.tsx',
      'components/RichEditor.tsx',
      'components/StagesEditor.tsx',
      'components/Summary.tsx',
      'components/TagsInput.tsx',
      'components/Thread.tsx',
      'components/TicketBoard.tsx',
      'components/daily/GenerateReportButton.tsx',
      'components/daily/PushedToday.tsx',
      'components/daily/ReportCalendar.tsx',
      'components/daily/ReportCard.tsx',
      'components/daily/ReportPromptSettings.tsx',
      'components/daily/SettingsChangeDiff.tsx',
      'components/daily/SettingsChangeNotice.tsx',
      'components/daily/ShiftClock.tsx',
      'routes/__root.tsx',
      'routes/projects.$id.agents.tsx',
      'routes/projects.$id.cleanup.tsx',
      'routes/projects.$id.features.$ticketId.tsx',
      'routes/projects.$id.features.index.tsx',
      'routes/projects.$id.instructions.tsx',
      'routes/projects.$id.previews.tsx',
      'routes/projects.$id.prs.tsx',
    ]
    const without = had.filter((file) => {
      const source = readFileSync(path.join(SRC, file), 'utf8')
      const shared = importsOf(file).includes('#/components/ui/tooltip') && /<Tip\b/.test(source)
      const viaAction = importsOf(file).includes('#/components/PostTools') && /<ActionButton\b/.test(source)
      // A text that is edited by a click has its tooltip from EditableText, which is in the list itself.
      const viaText = importsOf(file).includes('#/components/EditableText') && /<EditableText\b/.test(source)
      return !shared && !viaAction && !viaText
    })
    expect(without).toEqual([])
  })

  it('keeps a close or dismiss control from taking the first Escape with its tooltip', () => {
    // A close or dismiss control shares its Escape with the surface it closes. A tooltip that opens on
    // keyboard focus takes that first Escape and leaves the surface open, so such a Tip is `hoverOnly`,
    // written as the literal true. A `hoverOnly` with any other value is refused on every Tip. The files
    // listed here are exempt, each with the reason it is not a problem.
    // Only the one control that is truly inline: its banner is drawn in the page's root layout, outside any
    // popover or dialog, so no Escape closes it (checked where it is rendered). A control inside a popover
    // or dialog is never exempt: it takes hoverOnly.
    const exempt: Record<string, string> = {
      'components/HostToolsBanner.tsx': 'an inline banner in the root layout, not inside a popover or dialog',
    }
    const flagged = files.flatMap((file) =>
      tipFindings(file)
        .filter((t) => t.problem !== null && !exempt[file])
        .map((t) => `${file}:${t.line} ${t.problem}`),
    )
    expect(flagged).toEqual([])
  })
})

/**
 * Whether a text names a close or a dismiss as a word of its own: `close`, `Close`, `closeTip` or
 * `common.close`, but not `dismissedAt` or `closed` (a time or a state, not a control).
 */
function closeWord(text: string) {
  return text.split(/[^A-Za-z]+|(?<=[a-z])(?=[A-Z])/).some((w) => /^(close|dismiss)$/i.test(w))
}

/** How a Tip's `hoverOnly` attribute is written: left out, the literal true (bare or `{true}`), or other. */
function hoverOnlyOf(opening: ts.JsxOpeningLikeElement, source: ts.SourceFile): 'absent' | 'true' | 'other' {
  const attr = opening.attributes.properties.find(
    (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === 'hoverOnly',
  )
  if (!attr) return 'absent'
  if (!attr.initializer) return 'true'
  if (
    ts.isJsxExpression(attr.initializer) &&
    attr.initializer.expression?.kind === ts.SyntaxKind.TrueKeyword
  ) {
    return 'true'
  }
  return 'other'
}

/** Every `Tip` in a file, and what is wrong with it (null when nothing is). */
function tipFindings(file: string) {
  const source = parse(file)
  // The identifiers and i18n keys written within `radius` lines of a line. Comments are not in the tree.
  const namesNear = (line: number, radius: number) => {
    const names: string[] = []
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) {
        const at = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1
        if (Math.abs(at - line) <= radius) names.push(n.text)
      }
      ts.forEachChild(n, walk)
    }
    walk(source)
    return names.join(' ')
  }
  // The words a control's own label or content carries: its aria-label, title and text.
  const labelOf = (node: ts.Node): string => {
    const parts: string[] = []
    const walk = (n: ts.Node) => {
      if (ts.isJsxAttribute(n)) {
        if (['aria-label', 'title'].includes(n.name.getText(source))) parts.push(n.getText(source))
        return
      }
      if (ts.isJsxText(n) || ts.isJsxExpression(n)) {
        parts.push(n.getText(source))
        return
      }
      ts.forEachChild(n, walk)
    }
    walk(node)
    return parts.join(' ')
  }
  // A label or title taken from a prop or a variable (an identifier, or a property of one), not a string or a call.
  const hasPropLabel = (opening: ts.JsxOpeningLikeElement) =>
    opening.attributes.properties.some(
      (p) =>
        ts.isJsxAttribute(p) &&
        ['aria-label', 'title'].includes(p.name.getText(source)) &&
        !!p.initializer &&
        ts.isJsxExpression(p.initializer) &&
        !!p.initializer.expression &&
        (ts.isIdentifier(p.initializer.expression) ||
          ts.isPropertyAccessExpression(p.initializer.expression)),
    )
  // The identifiers and i18n keys written in a node: what its text names, not the text a value carries.
  const namesIn = (node: ts.Node) => {
    const names: string[] = []
    const walk = (n: ts.Node) => {
      if (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n))
        names.push(n.text)
      ts.forEachChild(n, walk)
    }
    walk(node)
    return names.join(' ')
  }
  // The text of a label on the control written as an expression other than a plain string: `t(closeKey)`.
  const computedLabelOf = (node: ts.JsxElement | ts.JsxSelfClosingElement) =>
    (ts.isJsxElement(node) ? node.openingElement : node).attributes.properties
      .flatMap((p) =>
        ts.isJsxAttribute(p) &&
        ['aria-label', 'title'].includes(p.name.getText(source)) &&
        !!p.initializer &&
        ts.isJsxExpression(p.initializer) &&
        !!p.initializer.expression &&
        !ts.isStringLiteral(p.initializer.expression) &&
        !ts.isNoSubstitutionTemplateLiteral(p.initializer.expression)
          ? [p.initializer.expression.getText(source)]
          : [],
      )
      .join(' ')
  const found: { line: number; problem: string | null }[] = []
  const visit = (node: ts.Node) => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(source) === 'Tip') {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      const hover = hoverOnlyOf(node.openingElement, source)
      const child = node.children.find(
        (c): c is ts.JsxElement | ts.JsxSelfClosingElement =>
          ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c),
      )
      // A close or dismiss control: its own label or text says so, or the Tip's content does (a close
      // control may be a component with no label in this file), or its label is a prop and the file
      // names a close or dismiss right next to the Tip (an identifier such as onClose, or an i18n key).
      const contentAttr = node.openingElement.attributes.properties.find(
        (p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(source) === 'content',
      )
      const contentNames = contentAttr ? namesIn(contentAttr) : ''
      // The child's own label, when the Tip has an element child to read; a Tip that wraps a passed-in control (`{children}`)
      // is named by its content alone.
      const named = closeWord(`${child ? labelOf(child) : ''} ${contentNames}`)
      const byProp = !!child && hasPropLabel(ts.isJsxElement(child) ? child.openingElement : child)
      const nearby = byProp && /close|dismiss/i.test(namesNear(line, 12))
      // A label written as a call or a variable's name on the control itself, such as t(closeKey).
      const computed = !!child && /close|dismiss/i.test(computedLabelOf(child))
      const isClose = named || nearby || computed
      let problem: string | null = null
      if (hover === 'other') problem = 'hoverOnly is not the literal true'
      else if (isClose && hover !== 'true') {
        problem = named
          ? 'close or dismiss control without hoverOnly'
          : computed
            ? 'close or dismiss label written as a call, without hoverOnly'
            : 'label from a prop, next to close or dismiss, without hoverOnly'
      }
      found.push({ line, problem })
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}
