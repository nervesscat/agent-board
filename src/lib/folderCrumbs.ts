/** A Windows path: a drive letter and a separator (`C:\` or `C:/`), or a UNC prefix (`\\`). */
export const windowsPath = (p: string) => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(p)

/** The folder's path as breadcrumbs, from the root, each with the path it opens. A `\` in a POSIX name is a character. */
export function crumbsOf(dir: string) {
  if (!windowsPath(dir)) {
    const names = dir.split('/').filter(Boolean)
    const crumbs = names.map((label, i) => ({ label, path: `/${names.slice(0, i + 1).join('/')}` }))
    return [{ label: '/', path: '/' }, ...crumbs]
  }
  const names = dir.split(/[\\/]/).filter(Boolean)
  // A UNC path's root is its server and share (`\\server\share`), one crumb; a drive's root is `C:\`.
  const unc = dir.startsWith('\\\\')
  const rootSize = Math.min(unc ? 2 : 1, names.length)
  if (rootSize === 0) return []
  const root = unc ? `\\\\${names.slice(0, rootSize).join('\\')}` : `${names[0]}\\`
  const crumbs: { label: string; path: string }[] = [{ label: unc ? root : names[0], path: root }]
  names.slice(rootSize).forEach((label, j) => {
    const below = names.slice(rootSize, rootSize + j + 1).join('\\')
    crumbs.push({ label, path: `${root.replace(/\\$/, '')}\\${below}` })
  })
  return crumbs
}
