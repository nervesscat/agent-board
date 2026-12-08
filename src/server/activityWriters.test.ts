import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// A static check over the server source: the text of an activity line is markdown that the client reads back
// as plain text, so a name or a title that a writer puts into it must go through escapeMarkdown at the write.
// The check reads every activity text the server writes (the `text` of a logActivity call, a `did` value, the
// argument of a `log` helper, a `changes` entry, and the `on` and `what` lines the writers build from them) and
// flags each interpolation that is neither escaped, nor an id, a number, a count or an enum-like field.

const HERE = path.dirname(fileURLToPath(import.meta.url))

/** Interpolations that carry no free text: ids, numbers, counts, keys, enum-like fields, and pre-escaped lines. */
const SAFE_NAME =
  /^(id|ids|[a-zA-Z]*Id|[a-zA-Z]*Ids|number|prNumber|length|count|total|n|size|at|of|key|kind|state|status|how|verdict|severity|role|done|blocked|color|port|pids|sha|listeners|held|tagged|mark|article|cadence|parentType|runType|on|what|did|projectId|plural|days|installed|oldest|remote|branches|workspaces|worktrees|previews|phase|breaks)$/

function serverSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return serverSources(full)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : []
  })
}

/** Helpers whose result is a time, size, date, count or fixed phrase (see the alerts that use them). */
const SAFE_HELPER =
  /^(span|clock|when|dayOf|percent|gigabytes|capital|reportOf|periodLabel|leftoverReason|article)$/

const lastName = (e: ts.Expression): string | null => {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return null
}

/** The declared initializers of each name in a file: an identifier is checked through what it holds. */
function declarationsOf(file: ts.SourceFile): Map<string, ts.Expression[]> {
  const decls = new Map<string, ts.Expression[]>()
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      decls.set(node.name.text, [...(decls.get(node.name.text) ?? []), node.initializer])
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return decls
}

/**
 * The interpolations in `e` that are not safe: the leaves of its text are looked into, through ternaries, joins,
 * concatenations, plural's words and the values a variable holds; anything else is reported as it is written.
 */
function unsafeParts(
  e: ts.Expression,
  out: string[],
  decls: Map<string, ts.Expression[]>,
  seen = new Set<string>(),
): void {
  const again = (x: ts.Expression) => unsafeParts(x, out, decls, seen)
  if (ts.isParenthesizedExpression(e)) return again(e.expression)
  if (ts.isStringLiteral(e) || ts.isNumericLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return
  if (ts.isCallExpression(e)) {
    const callee = e.expression
    // Helpers that return a time, a size, a date, a count or a fixed phrase: no free text in them.
    if (ts.isIdentifier(callee) && SAFE_HELPER.test(callee.text)) return
    // lines(list, n) is a list cut to n: its items are the text.
    if (ts.isIdentifier(callee) && callee.text === 'lines') return e.arguments.forEach((x) => again(x))
    if (ts.isIdentifier(callee) && (callee.text === 'escapeMarkdown' || callee.text === 'boardNote')) return
    // plural(count, word): the count is a number; the words after it are text, checked like any other.
    if (ts.isIdentifier(callee) && callee.text === 'plural')
      return e.arguments.slice(1).forEach((a) => again(a))
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'map') {
      const cb = e.arguments[0]
      // A callback that is not a function literal is read as text, except escapeMarkdown itself.
      if (cb && ts.isIdentifier(cb) && cb.text === 'escapeMarkdown') return
      if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
        const body = ts.isArrowFunction(cb) && !ts.isBlock(cb.body) ? cb.body : null
        if (body) again(body)
        return
      }
      out.push(e.getText())
      return
    }
    if (ts.isPropertyAccessExpression(callee)) return again(callee.expression)
    out.push(e.getText())
    return
  }
  if (
    e.kind === ts.SyntaxKind.NullKeyword ||
    e.kind === ts.SyntaxKind.TrueKeyword ||
    e.kind === ts.SyntaxKind.FalseKeyword
  )
    return
  if (ts.isIdentifier(e) && e.text === 'undefined') return
  // A spread list reads its items: [...a, ...b] is the text of both.
  if (ts.isSpreadElement(e)) return again(e.expression)
  // A list is as safe as its items: a joined list reads its items.
  if (ts.isArrayLiteralExpression(e)) return e.elements.forEach((x) => again(x))
  if (ts.isConditionalExpression(e)) {
    again(e.whenTrue)
    return again(e.whenFalse)
  }
  if (ts.isBinaryExpression(e)) {
    again(e.left)
    return again(e.right)
  }
  if (ts.isTemplateExpression(e)) {
    for (const span of e.templateSpans) again(span.expression)
    return
  }
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
    const name = lastName(e)
    if (name && SAFE_NAME.test(name)) return
    if (ts.isIdentifier(e) && decls.has(e.text) && !seen.has(e.text)) {
      seen.add(e.text)
      for (const init of decls.get(e.text)!) again(init)
      return
    }
    out.push(e.getText())
    return
  }
  out.push(e.getText())
}

/** The activity text values of one file: each with the place it is written, for the message. */
function activityTexts(
  file: ts.SourceFile,
): { where: string; value: ts.Expression; decls: Map<string, ts.Expression[]> }[] {
  const decls = declarationsOf(file)
  const found: { where: string; value: ts.Expression; decls: Map<string, ts.Expression[]> }[] = []
  // A file whose `log` helper escapes the whole text it is given (the helper's own text holds the escape): its
  // callers pass the raw text, so the text of a `log` call is not checked again.
  let logEscapes = false
  const findHelper = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'log' &&
      node.initializer
    )
      logEscapes = node.initializer.getText().includes('escapeMarkdown(')
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'log')
      logEscapes = node.getText().includes('escapeMarkdown(')
    ts.forEachChild(node, findHelper)
  }
  findHelper(file)
  const where = (n: ts.Node) =>
    `${path.basename(file.fileName)}:${file.getLineAndCharacterOfPosition(n.getStart()).line + 1}`
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      if (ts.isIdentifier(callee) && callee.text === 'logActivity') {
        const arg = node.arguments[0]
        if (arg && ts.isObjectLiteralExpression(arg))
          for (const p of arg.properties)
            if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'text')
              found.push({ where: where(p), value: p.initializer, decls })
      }
      if (ts.isIdentifier(callee) && callee.text === 'log' && !logEscapes)
        for (const a of node.arguments)
          if (!ts.isIdentifier(a) && !ts.isPropertyAccessExpression(a) && !ts.isNumericLiteral(a))
            found.push({ where: where(a), value: a, decls })
      if (ts.isIdentifier(callee) && (callee.text === 'note' || callee.text === 'logWrite'))
        for (const a of node.arguments)
          if (!ts.isIdentifier(a) && !ts.isPropertyAccessExpression(a) && !ts.isNumericLiteral(a))
            found.push({ where: where(a), value: a, decls })
      if (ts.isIdentifier(callee) && callee.text === 'noteBoardEvent')
        for (const a of node.arguments)
          if (ts.isObjectLiteralExpression(a))
            for (const p of a.properties)
              if (ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && p.name.text === 'note')
                found.push({ where: where(p), value: p.initializer, decls })
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'push' &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'changes'
      )
        for (const a of node.arguments)
          if (!ts.isObjectLiteralExpression(a)) found.push({ where: where(a), value: a, decls })
    }
    // An alert's body and details are shown as plain text: in the alerts folder they are read the same way.
    if (
      ts.isPropertyAssignment(node) &&
      ts.isIdentifier(node.name) &&
      ['body', 'details'].includes(node.name.text) &&
      file.fileName.includes('/alerts/') &&
      // evaluate.ts and feed.ts pass on what the writers stored: the client reads those as markdown, as written.
      !/\/alerts\/(evaluate|feed)\.ts$/.test(file.fileName) &&
      !STRIPPED_REASON_EXEMPTIONS.some(
        (x) => file.fileName.endsWith(x.file) && node.initializer.getText() === x.expression,
      )
    )
      found.push({ where: where(node), value: node.initializer, decls })
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'did')
      found.push({ where: where(node), value: node.initializer, decls })
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ['on', 'what'].includes(node.name.text) &&
      node.initializer &&
      ts.isTemplateExpression(node.initializer)
    )
      found.push({ where: where(node), value: node.initializer, decls })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

/** The interpolations of an activity text in `source` that are not safe, each as `where  ${expression}`. */
export function flaggedIn(source: string, fileName = 'source.ts'): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true)
  const flagged: string[] = []
  for (const { where: place, value, decls } of activityTexts(file)) {
    const parts: string[] = []
    unsafeParts(value, parts, decls)
    for (const part of parts) flagged.push(`${place}  \${${part}}`)
  }
  return flagged
}

describe('activity writers', () => {
  it('escapes every name, title and label it interpolates into an activity text', () => {
    const flagged: string[] = []
    for (const full of serverSources(HERE)) {
      flagged.push(...flaggedIn(fs.readFileSync(full, 'utf8'), full))
    }
    expect(flagged).toEqual([])
  })
})

// Each source is a small writer. A bad one interpolates a name the guard must catch; a good one escapes it, or
// interpolates only an id, a count or a fixed word.
/**
 * Alert body values the guard lets through, each named with its reason. An exemption is one exact expression in one
 * file: any other interpolation in an alert body that is not escaped still fails.
 */
const STRIPPED_REASON_EXEMPTIONS: { file: string; expression: string; why: string }[] = [
  {
    file: 'alerts/work.ts',
    expression: 'b.reason || escapeMarkdown(b.text)',
    why: 'a blocked task reason is markdown the reader strips (plainText), not a name: it is kept as written; only the task text that stands in for it is escaped',
  },
]

/** The file a case is written as: an alert's body is read only in the alerts folder. */
const fileOf = (label: string) => (label.includes('alert') ? 'src/server/alerts/case.ts' : 'source.ts')

const BAD: [string, string][] = [
  ['a bare name with no wrapper in a board note', "noteBoardEvent(id, 'preview', { note: `${e.runName}` })"],
  ['a name in a template', "logActivity({ projectId, actor, kind: 'x', text: `renamed ${row.name}` })"],
  [
    'a template built in a variable',
    "const msg = `renamed ${row.name}`\nlogActivity({ projectId, actor, kind: 'x', text: msg })",
  ],
  [
    'a helper call that returns a raw name',
    "function label(r) { return r.name }\nlogActivity({ projectId, actor, kind: 'x', text: `for ${label(row)}` })",
  ],
  [
    'a plural call with a raw name',
    "logActivity({ projectId, actor, kind: 'x', text: `${plural(2, row.name)} gone` })",
  ],
  ['a string concatenation', "logActivity({ projectId, actor, kind: 'x', text: 'renamed ' + row.name })"],
  [
    'a ternary branch',
    "logActivity({ projectId, actor, kind: 'x', text: ok ? `renamed ${row.name}` : 'kept' })",
  ],
  [
    'a name in a variable that is not safe',
    "const tookOver = ' from ' + before.assignee\nlogActivity({ projectId, actor, kind: 'x', text: `took over${tookOver}` })",
  ],
  ['a name passed to a note writer', 'note(projectId, who.name, `changed ${custom.name}`)'],
  ['a name passed to a workflow change writer', 'logWrite(projectId, who, before, `made ${custom.name}`)'],
  ['a name in a board event note', "noteBoardEvent(id, 'preview', { note: `${e.runName} stopped` })"],
  [
    'a name in a log helper that does not escape',
    "const log = (text) => logActivity({ projectId, actor, kind: 'x', text })\nlog(`renamed ${row.name}`)",
  ],
  [
    'a joined list of raw names',
    "const changes = [name !== before.name ? `renamed folder ${before.name} to ${name}` : null].filter(Boolean)\nlogActivity({ projectId, actor, kind: 'project', text: changes.join('; ') })",
  ],
  [
    'an alert body with a raw name (alerts/ files)',
    'export const alert = { body: `The token for ${t.name} expires.` }',
  ],
  ['a decision label in a did value', 'const extra = { did: `decided ${picked.label}` }'],
]

const GOOD: [string, string][] = [
  [
    'an escaped name',
    "logActivity({ projectId, actor, kind: 'x', text: `renamed ${escapeMarkdown(row.name)}` })",
  ],
  [
    'a variable that holds an escaped name',
    "const msg = `renamed ${escapeMarkdown(row.name)}`\nlogActivity({ projectId, actor, kind: 'x', text: msg })",
  ],
  [
    'an id and a count',
    "logActivity({ projectId, actor, kind: 'x', text: `moved #${t.id} ${plural(rows.length, 'task')}` })",
  ],
  [
    'a ternary of escaped and fixed text',
    "logActivity({ projectId, actor, kind: 'x', text: ok ? `renamed ${escapeMarkdown(row.name)}` : 'kept' })",
  ],
  [
    'a board note cut and escaped by its helper',
    "noteBoardEvent(id, 'preview', { note: boardNote(`${e.runName} stopped`) })",
  ],
  [
    'a ternary inside a board note cut and escaped by its helper',
    "noteBoardEvent(id, 'preview', { note: boardNote(ok ? `${e.runName} stopped` : `${what}`) })",
  ],
  [
    'a note writer with an escaped name',
    'note(projectId, who.name, `changed ${escapeMarkdown(custom.name)}`)',
  ],
]

describe('the guard catches each variant of a raw name', () => {
  it.each(BAD)('flags %s', (label, source) => {
    expect(flaggedIn(source, fileOf(label)).length).toBeGreaterThan(0)
  })
  it.each(GOOD)('passes %s', (label, source) => {
    expect(flaggedIn(source, fileOf(label))).toEqual([])
  })
})

describe('the exemption for a stripped reason is narrow', () => {
  it('lets the stripped reason through in its own file', () => {
    expect(
      flaggedIn('const alert = { body: b.reason || escapeMarkdown(b.text) }', 'src/server/alerts/work.ts'),
    ).toEqual([])
  })
  it('still flags the same expression in another alert file', () => {
    expect(
      flaggedIn('const alert = { body: b.reason || escapeMarkdown(b.text) }', 'src/server/alerts/setup.ts')
        .length,
    ).toBeGreaterThan(0)
  })
  it('still flags a task text with no escape in an alert body, in the exempt file', () => {
    expect(
      flaggedIn('const alert = { body: b.reason || b.text }', 'src/server/alerts/work.ts').length,
    ).toBeGreaterThan(0)
  })
  it('still flags a name in an alert body in the exempt file', () => {
    expect(
      flaggedIn('const alert = { body: `The token for ${t.name}` }', 'src/server/alerts/work.ts').length,
    ).toBeGreaterThan(0)
  })
})
