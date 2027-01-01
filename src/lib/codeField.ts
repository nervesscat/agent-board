/**
 * For a field that takes a path, a branch, a command or a name kept as it is typed: no red line under it, and a
 * phone's keyboard neither starts it with a capital letter nor corrects it.
 */
export const CODE_FIELD = {
  spellCheck: false,
  autoCapitalize: 'none',
  autoCorrect: 'off',
  autoComplete: 'off',
} as const
