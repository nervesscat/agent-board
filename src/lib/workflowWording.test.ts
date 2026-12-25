import fs from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { levelDef, RETIRED_KIND_PRESET_IDS, WORKFLOW_PRESETS } from './workflow'

// The same names of the default Team agents the preset and step text may not use (see workflow.test.ts). The
// locale files are scanned for their Latin spellings; a translation is read by a person, not matched here.
const AGENT_NAMES =
  /\b(builders?|makers?|reviewers?|environments?|env|verif(?:y|ies)|hunts?|refutes?|merges?|runners?)\b|spec agent|intent agent/i

const LOCALES = path.join(import.meta.dirname, '..', 'i18n', 'locales')

/** The strings the Workflow page shows for a preset, its line on when the review stops, its Team agent select and its chips, by key path. */
const KEYS = [
  ['workflowPresets', 'light', 'description'],
  ['workflowPresets', 'standard', 'description'],
  ['workflowPresets', 'thorough', 'description'],
  ['workflowPresets', 'maximum', 'description'],
  ['workflowPresets', 'content', 'description'],
  ['workflowPresets', 'noCode', 'light'],
  ['workflowPresets', 'noCode', 'standard'],
  ['workflowPresets', 'noCode', 'thorough'],
  ['workflowPresets', 'noCode', 'maximum'],
  ['kinds', 'principal', 'hint'],
  ['workflowPanel', 'survival'],
  ['complexity', 'workflowHint'],
  // The page's Team agent select and chips: they name the pick or nothing, never a default agent.
  ['workflowPanel', 'team', 'default'],
  ['workflowPanel', 'team', 'runsAs'],
  ['workflowPanel', 'team', 'runsAsDefault'],
  ['workflowChips', 'agentTip', 'picked'],
  ['workflowChips', 'missingTip'],
] as const

const valueAt = (locale: Record<string, unknown>, keys: readonly string[]) =>
  keys.reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], locale)

const localeFiles = fs
  .readdirSync(LOCALES)
  .filter((f) => f.endsWith('.json'))
  .sort()

describe('the Workflow page strings name no Team agent (criteria 3 and 4)', () => {
  it('has the English preset descriptions and survival line, and they name no Team agent', () => {
    const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8')) as Record<string, unknown>
    for (const keys of KEYS) {
      const text = valueAt(en, keys)
      expect(typeof text, keys.join('.')).toBe('string')
      expect(AGENT_NAMES.exec(text as string)?.[0] ?? null, keys.join('.')).toBeNull()
    }
    for (const id of WORKFLOW_PRESETS)
      expect(valueAt(en, ['workflowPresets', id, 'description']), id).toBeDefined()
  })

  it("names no Team agent in the text of a kind's own levels, which the server serves in English", () => {
    for (const kind of RETIRED_KIND_PRESET_IDS)
      for (const level of ['light', 'standard', 'thorough', 'maximum'] as const) {
        const def = levelDef(kind, level)
        const texts = [
          def.description,
          ...Object.values(def.text).flatMap((words) => [words?.what, words?.handoff]),
        ]
        for (const text of texts)
          if (text !== undefined)
            expect(AGENT_NAMES.exec(text)?.[0] ?? null, `${kind} ${level}: ${text}`).toBeNull()
      }
  })

  it('has every key in every locale file, and no locale file names a Team agent in those keys', () => {
    expect(localeFiles.length).toBeGreaterThan(1)
    for (const file of localeFiles) {
      const locale = JSON.parse(fs.readFileSync(path.join(LOCALES, file), 'utf8')) as Record<string, unknown>
      for (const keys of KEYS) {
        const text = valueAt(locale, keys)
        expect(typeof text, `${file} ${keys.join('.')}`).toBe('string')
        expect(text, `${file} ${keys.join('.')}`).not.toBe('')
        expect(AGENT_NAMES.exec(text as string)?.[0] ?? null, `${file} ${keys.join('.')}`).toBeNull()
      }
    }
  })
})

describe('the principal kind hint says the software case (C3)', () => {
  it('says a software lead keeps Standard and only a lead that is not software takes in its other kinds', () => {
    const en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8')) as {
      kinds: { principal: { hint: string } }
    }
    const hint = en.kinds.principal.hint
    expect(hint).toContain("A lead kind that is not software adds its other kinds' steps to its defaults")
    expect(hint).toContain("a software lead's default stays Standard")
  })
})
