import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/**
 * Other words a language has for a ticket, an agent, a project, the board, a skill, a token, an orchestrator, a
 * worker, a tag, a repository or a review, which its glossary (docs/translations) does not use. One thing called two names in one interface reads as two things, and a text
 * that points to "Agent tokens" in Settings has to name it as Settings does.
 */
const NOT_OURS: Record<string, RegExp> = {
  bn: /টিকিট|টিকেট|প্রকল্প|স্কিল|টোকেন/,
  es: /\bboard\b/i,
  fr: /\bboard\b|\bjetons?\b|étiquette/i,
  hi: /टिकट|परियोजना|स्किल|टोकन/,
  id: /\bworkers?\b/i,
  it: /\bboard\b/i,
  mr: /तिकीट|तिकिट|प्रकल्प|स्किल|टोकन/,
  pl: /umiejętnoś/i,
  pt: /\bboard\b|\bworkers?\b|\betiqueta/i,
  ru: /навык/i,
  ta: /முகவர்|டிக்கெட்|போர்ட[ுி]|ஸ்கில்|திறன்க|டோக்க|ஒருங்கிணைப்பாள/,
  te: /టికెట్|టిక్కెట్|బోర్డు|స్కిల్|టోకెన్/,
  tr: /bilet|beceri|belirte[cç]|\btahtanın\b|orkestrat|işçi|\bdepo(lar|da|su|)\b/i,
  vi: /tác (nhân|tử)|kỹ năng|phiếu|(của|trên|nơi|do|mà) bảng/i,
  zh: /工单|代理|技能|工作者|指令|审核|审查/,
}

const texts = (node: unknown, key = ''): [string, string][] =>
  typeof node === 'string'
    ? [[key, node]]
    : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => texts(v, key ? `${key}.${k}` : k))

/** A text as it reads: what the board fills in and what is code are not its words. */
const said = (text: string) => text.replace(/<code>.*?<\/code>|\{\{.*?\}\}/g, ' ')

describe('the words of each language', () => {
  for (const [language, other] of Object.entries(NOT_OURS))
    it(`call each thing by one name in ${language}`, () => {
      const file = fileURLToPath(new URL(`./locales/${language}.json`, import.meta.url))
      const found = texts(JSON.parse(fs.readFileSync(file, 'utf8')))
        // What the search window also finds a page by may be any word for it, and a look is described by real
        // things: a blackboard, the labels of a drawing.
        .filter(([key]) => !key.endsWith('.keywords') && !key.startsWith('lookText.'))
        .filter(([, text]) => other.test(said(text)))
      expect(found).toEqual([])
    })
})

describe('a field of a ticket', () => {
  const read = (language: string) =>
    new Map(
      texts(
        JSON.parse(
          fs.readFileSync(fileURLToPath(new URL(`./locales/${language}.json`, import.meta.url)), 'utf8'),
        ),
      ),
    )
  const english = read('en')
  const languages = fs
    .readdirSync(fileURLToPath(new URL('./locales', import.meta.url)))
    .map((file) => file.replace('.json', ''))

  // The Roadmap's filters once called a stage by the word for a phase, in four languages.
  it.each(['Stage', 'Assignee', 'Complexity', 'Repository', 'Tag'])(
    'has one name on every page: %s',
    (label) => {
      const keys = [...english].filter(([, text]) => text === label).map(([key]) => key)
      expect(keys.length).toBeGreaterThan(1)
      for (const language of languages) {
        const words = read(language)
        const named = keys.map((key) => [key, words.get(key)!.toLowerCase()] as const)
        expect(
          named.filter(([, word]) => word !== named[0]![1]),
          `${language}: ${named[0]!.join(' ')}`,
        ).toEqual([])
      }
    },
  )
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
    said(text)
      .replace(/<[^>]*>/g, ' ')
      .match(/[A-Za-z]{2,}/g) ?? []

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

/** The form of address a language's glossary (docs/translations) leaves out: one interface speaks one way. */
const NOT_OUR_ADDRESS: Record<string, RegExp> = {
  de: /[a-zäöüß]en Sie\b/,
  es: /\busted(es)?\b|\b(Instale|Elija|Escriba|Abra|Compruebe|Seleccione|Descargue)\b/,
  id: /\bkamu\b|\p{L}+-?\p{L}*katamu\b/iu,
  ko: /(?<!감사합)니다/,
  ta: /ுங்கள்/,
  tr: /\b(siz(in|i|e)?|açın|kurun|seçin|yazın|verin|indirin|bağlayın|kullanın)\b/i,
}

describe('the reader is addressed one way', () => {
  it.each(Object.keys(NOT_OUR_ADDRESS))('in %s, on the board and in the desktop app', async (language) => {
    const here = (file: string) => fileURLToPath(new URL(file, import.meta.url))
    const board = texts(JSON.parse(fs.readFileSync(here(`./locales/${language}.json`), 'utf8')))
    const desktop = texts(
      ((await import(here(`../../desktop/app/strings/${language}.mjs`))) as { default: unknown }).default,
    )
    // A placeholder that shows how to brief an agent speaks to the agent.
    const found = [...board, ...desktop].filter(
      ([key, text]) => !key.endsWith('Placeholder') && NOT_OUR_ADDRESS[language]!.test(said(text)),
    )
    expect(found).toEqual([])
  })
})
