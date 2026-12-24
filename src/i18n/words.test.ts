import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Other words a language has for a ticket, an agent or a project, which its glossary (docs/translations) does not
 * use. One thing called two names in one interface reads as two things.
 */
const NOT_OURS: Record<string, RegExp> = {
  bn: /টিকিট|টিকেট|প্রকল্প/,
  hi: /टिकट|परियोजना/,
  mr: /तिकीट|तिकिट|प्रकल्प/,
  ta: /முகவர்|டிக்கெட்/,
  te: /టికెట్|టిక్కెట్/,
  tr: /bilet/i,
  vi: /tác nhân/i,
  zh: /工单|代理/,
}

const texts = (node: unknown, key = ''): [string, string][] =>
  typeof node === 'string'
    ? [[key, node]]
    : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => texts(v, key ? `${key}.${k}` : k))

describe('the words of each language', () => {
  for (const [language, other] of Object.entries(NOT_OURS))
    it(`call a ticket, an agent and a project by one name in ${language}`, () => {
      const file = fileURLToPath(new URL(`./locales/${language}.json`, import.meta.url))
      const found = texts(JSON.parse(fs.readFileSync(file, 'utf8'))).filter(([, text]) => other.test(text))
      expect(found).toEqual([])
    })
})

describe('texts still in English', () => {
  const read = (language: string) =>
    texts(
      JSON.parse(
        fs.readFileSync(fileURLToPath(new URL(`./locales/${language}.json`, import.meta.url)), 'utf8'),
      ),
    )
  const english = new Map(read('en'))
  const others = fs
    .readdirSync(fileURLToPath(new URL('./locales', import.meta.url)))
    .map((file) => file.replace('.json', ''))
    .filter((language) => language !== 'en')

  // A name, a path or two technical words are the same in every language; a sentence is not.
  const wordsOf = (text: string) =>
    text.replace(/<code>.*?<\/code>|\{\{.*?\}\}|<[^>]*>/g, ' ').match(/[A-Za-z]{2,}/g) ?? []

  it('are none: a sentence is written in each language', () => {
    expect(others.length).toBeGreaterThan(15)
    const left = others.flatMap((language) =>
      read(language)
        .filter(([key, text]) => text === english.get(key) && wordsOf(text).length >= 4)
        .filter(([key]) => !key.endsWith('.keywords') && !key.endsWith('Placeholder'))
        .map(([key]) => `${language} ${key}`),
    )
    expect(left).toEqual([])
  })
})
