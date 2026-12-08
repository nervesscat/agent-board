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
  /^(id|ids|[a-zA-Z]*Id|[a-zA-Z]*Ids|number|prNumber|length|count|total|n|size|at|of|key|kind|state|status|how|verdict|severity|role|done|blocked|color|port|pids|listeners|held|tagged|mark|article|changes|cadence|parentType|runType|on|what|did|projectId|plural)$/

function serverSources(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return serverSources(full)
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [full] : []
  })
}

const lastName = (e: ts.Expression): string | null => {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return null
}

/** The interpolations in `e` that are not safe: the leaves of its text, ternaries and joins looked into. */
function unsafeParts(e: ts.Expression, out: string[]): void {
  if (ts.isParenthesizedExpression(e)) return unsafeParts(e.expression, out)
  if (ts.isStringLiteral(e) || ts.isNumericLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return
  if (ts.isCallExpression(e)) {
    const callee = e.expression
    if (ts.isIdentifier(callee) && (callee.text === 'escapeMarkdown' || callee.text === 'plural')) return
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'map') {
      const cb = e.arguments[0]
      if (cb && (ts.isArrowFunction(cb) || ts.isFunctionExpression(cb))) {
        const body = ts.isArrowFunction(cb) && !ts.isBlock(cb.body) ? cb.body : null
        if (body) unsafeParts(body, out)
      }
      return
    }
    if (ts.isPropertyAccessExpression(callee)) return unsafeParts(callee.expression, out)
    out.push(e.getText())
    return
  }
  if (ts.isConditionalExpression(e)) {
    unsafeParts(e.whenTrue, out)
    return unsafeParts(e.whenFalse, out)
  }
  if (ts.isBinaryExpression(e)) {
    unsafeParts(e.left, out)
    return unsafeParts(e.right, out)
  }
  if (ts.isTemplateExpression(e)) {
    for (const span of e.templateSpans) unsafeParts(span.expression, out)
    return
  }
  if (ts.isIdentifier(e) || ts.isPropertyAccessExpression(e)) {
    const name = lastName(e)
    if (name && SAFE_NAME.test(name)) return
    out.push(e.getText())
    return
  }
  out.push(e.getText())
}

/** The activity text values of one file: each with the place it is written, for the message. */
function activityTexts(file: ts.SourceFile): { where: string; value: ts.Expression }[] {
  const found: { where: string; value: ts.Expression }[] = []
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
              found.push({ where: where(p), value: p.initializer })
      }
      if (ts.isIdentifier(callee) && callee.text === 'log' && !logEscapes)
        for (const a of node.arguments)
          if (!ts.isIdentifier(a) && !ts.isPropertyAccessExpression(a) && !ts.isNumericLiteral(a))
            found.push({ where: where(a), value: a })
      if (
        ts.isPropertyAccessExpression(callee) &&
        callee.name.text === 'push' &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === 'changes'
      )
        for (const a of node.arguments)
          if (!ts.isObjectLiteralExpression(a)) found.push({ where: where(a), value: a })
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'did')
      found.push({ where: where(node), value: node.initializer })
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      ['on', 'what'].includes(node.name.text) &&
      node.initializer &&
      ts.isTemplateExpression(node.initializer)
    )
      found.push({ where: where(node), value: node.initializer })
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

describe('activity writers', () => {
  it('escapes every name, title and label it interpolates into an activity text', () => {
    const flagged: string[] = []
    for (const full of serverSources(HERE)) {
      const text = fs.readFileSync(full, 'utf8')
      const file = ts.createSourceFile(full, text, ts.ScriptTarget.Latest, true)
      for (const { where: place, value } of activityTexts(file)) {
        const parts: string[] = []
        unsafeParts(value, parts)
        for (const part of parts) flagged.push(`${place}  \${${part}}`)
      }
    }
    expect(flagged).toEqual([])
  })
})
