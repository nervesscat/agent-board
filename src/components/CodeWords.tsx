/** One line of the board's own words in which what is typed stands between backticks: that part is shown as code. */
export function CodeWords({ children }: { children: string | undefined }) {
  return children?.split(/`([^`]+)`/).map((part, i) => (i % 2 === 0 ? part : <code key={i}>{part}</code>))
}
