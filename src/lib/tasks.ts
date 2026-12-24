/**
 * Tasks as the board shapes them: the tree a ticket's tasks make, the step it works next, and the words
 * a task composer adds at the end.
 */

/**
 * `tasks` with the tasks in `text` added at the end: one per line, trimmed, blank lines left out.
 * Repeats are kept, as the server keeps them: two tasks may read the same.
 */
export function addTasks(tasks: string[], text: string): string[] {
  const added = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean)
  return added.length ? [...tasks, ...added] : tasks
}

type TaskLike = { id: number; parentId: number | null; position: number; done: boolean }

/**
 * The ticket's tasks as one flat list in tree order: each top-level task, then its subtasks, by
 * ascending position (id breaks a tie) — the order the ticket page hands them out in.
 */
export function treeTasks<T extends TaskLike>(tasks: T[]): T[] {
  const rank = (a: T, b: T) => a.position - b.position || a.id - b.id
  return tasks
    .filter((task) => task.parentId === null)
    .sort(rank)
    .flatMap((task) => [task, ...tasks.filter((sub) => sub.parentId === task.id).sort(rank)])
}

type TickedTask = TaskLike & { auto?: boolean; blocked: boolean; blockedReason: string }

/**
 * `tasks` with one of them ticked or unticked as the board does it (`updateTask` in src/server/features.ts), to draw
 * a tick before the answer: its subtasks follow it, a task with subtasks is done once all of them are, and a done
 * one waits on nobody. A phase the board ticks by its own fact (`auto`) does not follow its subtasks.
 */
export function tickTask<T extends TickedTask>(tasks: T[], id: number, done: boolean): T[] {
  const tick = (task: T, to: boolean): T =>
    to ? { ...task, done: true, blocked: false, blockedReason: '' } : { ...task, done: false }
  const parentId = tasks.find((task) => task.id === id)?.parentId ?? null
  const next = tasks.map((task) => (task.id === id || task.parentId === id ? tick(task, done) : task))
  if (parentId === null) return next
  const all = next.every((task) => task.parentId !== parentId || task.done)
  return next.map((task) => (task.id === parentId && !task.auto ? tick(task, all) : task))
}

/**
 * The task a ticket works next: the first open one in tree order that is no container. An open parent
 * with open subtasks is skipped in favour of its subtasks (its last one ticked settles it done), so a
 * blocked parent surfaces only once it is its own first open task. Null when every task is done.
 */
export function nextTask<T extends TaskLike>(tasks: T[]): T | null {
  const openParents = new Set(
    tasks.flatMap((task) => (!task.done && task.parentId !== null ? [task.parentId] : [])),
  )
  return treeTasks(tasks).find((task) => !task.done && !openParents.has(task.id)) ?? null
}
