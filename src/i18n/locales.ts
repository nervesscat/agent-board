import { DEFAULT_LANGUAGE, LANGUAGES, type Language } from './languages'
import en from './locales/en.json' with { type: 'json' }

/** The texts of one language: the shape of `locales/en.json`, the model every file follows. */
export type Translation = typeof en

// One JSON file per language, each its own chunk: a browser fetches only the language it shows. Vite lists the
// files itself. Plain Node (the end-to-end specs load this module there) wants every import to say it is JSON,
// which a browser must not be told: `vite dev` answers one with a script, and the browser refuses that.
const files: Record<string, () => Promise<{ default: unknown }>> = import.meta.env
  ? import.meta.glob<{ default: unknown }>(['./locales/*.json', '!./locales/en.json'])
  : Object.fromEntries(
      LANGUAGES.map((language) => {
        const file = `./locales/${language}.json`
        return [file, () => import(/* @vite-ignore */ file, { with: { type: 'json' } })]
      }),
    )

const loaded = new Map<Language, Translation>([[DEFAULT_LANGUAGE, en]])

/** The texts of a language, once loaded (English always is). */
export const translationOf = (language: Language): Translation | undefined => loaded.get(language)

/** Loads the texts of `language`; the same answer again once they are in. */
export async function loadTranslation(language: Language): Promise<Translation> {
  const have = loaded.get(language)
  if (have) return have
  const file = files[`./locales/${language}.json`]
  if (!file) throw new Error(`no translation file for ${language}`)
  // The files follow en.json's keys; their plural forms differ by language, which the type does not tell apart.
  const tree = (await file()).default as Translation
  loaded.set(language, tree)
  return tree
}

// The server draws any request in any language, so it has them all before it serves one; the browser loads
// the language it starts in (src/i18n/index.ts) and the next one when it is picked.
if (typeof window === 'undefined') await Promise.all(LANGUAGES.map(loadTranslation))
