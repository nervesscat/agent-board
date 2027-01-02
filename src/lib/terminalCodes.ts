/**
 * The colour and cursor codes a tool writes for a terminal (`ESC[33m`). The board shows a log as text, where only the
 * code's letters are left of them: `[33mwarning[0m`.
 */
// eslint-disable-next-line no-control-regex
const CODES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\^_])/g

export const withoutTerminalCodes = (text: string) =>
  text.includes('\u001b') ? text.replace(CODES, '') : text
