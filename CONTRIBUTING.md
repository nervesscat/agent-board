# Contributing to CrossBoard

Thanks for helping. Bug reports, ideas and pull requests are all welcome. For a large change, open an
issue first so we can agree on the shape before you build it.

By contributing you agree that your contribution is licensed under the MIT License (`LICENSE`), and to
follow the Code of Conduct (`CODE_OF_CONDUCT.md`). Security issues go through `SECURITY.md`, never a
public issue.

## Prerequisites

- **Node.js 24** (`node --version`).
- **pnpm**, the version in `package.json`'s `packageManager`, through Corepack: `corepack enable pnpm`.
- **git**.
- **gh**, the GitHub CLI, signed in (`gh auth login`): the board reads PRs and CI status through it.
- **claude** (Claude Code), optional: the board runs it to write reports. Everything else works without it.
- For the end-to-end tests, Playwright's Chromium once: `pnpm exec playwright install chromium`.

## Getting the code

```
git clone https://github.com/nervesscat/agent-board.git
cd agent-board
pnpm install
cp .env.example .env
```

Branches start from `dev`, GitHub's default branch, and pull requests go back into **`dev`**. `main`
is what a release is made from.

## Working on a change

If you also use a board from this checkout (`pnpm start`, the "live" board on port 47100 with your
real data in `data/`), keep that checkout on `main` and never edit code in it: `pnpm start` runs it with
hot reload, so what is saved there is live at once. Work in a git worktree instead:

```
git fetch origin
git worktree add ../agent-board-my-change -b my-change origin/dev
cd ../agent-board-my-change
pnpm install
pnpm dev
```

`pnpm dev` runs a copy of the board on the first free port from 47101, with its own data in
`data/dev` (a copy of the main checkout's `data/` on the first run, when it has one, else empty;
`pnpm dev --fresh` copies again), and prints `Preview: http://localhost:<port>`. `AUTH=off pnpm dev` runs it with sign-in
off, every request as the human (README: "Test mode"). `pnpm dev` refuses to run in the main checkout.
Remove the worktree (`git worktree remove`) once the branch is merged or dropped.

`src/routeTree.gen.ts` is generated from the route files under `src/routes/` and is not tracked:
`.gitignore` ignores it. `pnpm install` runs `pnpm generate-routes` (`tsr generate`) in its `postinstall`,
CI runs `pnpm generate-routes` after every install, and `pnpm dev` and `pnpm build` write it as needed.
Never commit it. Because the file is ignored, the router plugin's `declare module '@tanstack/react-start'`
block at the end of a build's copy leaves `git status` clean, and adding or removing a route file is
picked up by the next generate, install, dev or build.

`CLAUDE.md` has the project's working rules (storage, authentication files, benchmarks) and `README.md`
the reference for every feature and the REST API.

## Modules and the layout

A project's layout (`src/lib/layout.ts`) can hide its menu pages, and a hidden page's module does nothing
for that project: no alerts of its module are raised, no background job of its module runs (PR queue
refreshes, report reminders and retries, preview alerts, cleanup alerts and the like), its entries leave
summaries, the inbox and the feed, and its MCP tools refuse with a clear error. An explicit person's
action on the page (opened by its link) still works. All of that is decided in one place,
`moduleOn(projectId, module)` in `src/server/modules.ts`.

Adding a menu module or changing one:

- Add the page to `LAYOUT_ELEMENTS` in `src/lib/layout.ts` (locked pages never hide and need no registry
  entry) and its entry to `MODULE_WORK` in `src/server/moduleWork.ts`: the background jobs its module runs
  by itself (or `jobs: []` when it has none) and the alert types it raises (or `checks: []`). The tests
  fail when a hideable nav element has no entry, or a registry key is stale, and walk each entry against
  the real code to check hidden projects run nothing and shown projects run it.
- Every alert type declares `module` (its page's `nav.*` id, or `null` for a board-wide alert or a
  project alert that truly belongs to no single page). A new type that omits it fails typecheck.
- Gate a module's background work with `moduleOn(projectId, module)`, at the start and again before
  applying a result that was fetched while the page may have been hidden. Agent tools that do the page's
  work go in `TOOL_MODULE` in `src/server/mcp.ts` so they refuse while the page is hidden.
- Report work is off when reports are off (`cadence: 'off'`) as well as when Daily is hidden: report
  reminders, report alerts, `standingFailure` and agent report prompts follow both.

## Checks

Run all of them before you open a pull request:

```
pnpm typecheck && pnpm lint && pnpm test
pnpm check:migrations
pnpm check:i18n
pnpm test:e2e
pnpm check:scoped origin/dev
```

- `pnpm check:scoped <base>` runs the checks a change needs against everything changed since the
  merge-base with `<base>` (default `origin/dev`): whole-project typecheck, oxlint on the changed source
  files, prettier on the changed files it covers (`.prettierignore` leaves out drizzle snapshots and
  `.sql` files, `pnpm-lock.yaml`, shell scripts and generated or bundled files), and the unit tests
  related to the changed files (plus any changed test file itself). It stops at the first failure.

- `pnpm test` is vitest (`src/**/*.test.ts`, `scripts/**/*.test.mjs`, `desktop/**/*.test.mjs`).
- `pnpm check:i18n` (also run by `pnpm test`): every text of the interface is in every language file under
  `src/i18n/locales`, and no English is left in a component. A new text goes in `en.json` and in the nineteen
  other files (translated, with the plural forms each language needs, and in `desktop/app/strings/` when it is
  the desktop app's) with a key (README: "Language"; `docs/translating.md`); never hard-code it in JSX.
- `pnpm test:e2e` builds the board into `.output-e2e` and runs the Playwright suite against it in test
  mode, on a free loopback port above 47140 with throwaway data, so it is safe beside a running board.
  Give it files or options to run only those: `pnpm test:e2e e2e/phone.spec.ts` and
  `pnpm test:e2e -- e2e/phone.spec.ts` both run that one file (`scripts/test-e2e.mjs` strips the leading
  `--` pnpm forwards).
- `pnpm test:probe <file>` runs vitest with `vitest.probe.config.ts`, which leaves console output
  unswallowed and reports each test verbosely: use it for a probe or a debug test whose first run has to
  show what it logs.
- `pnpm test:base <sha> <test>` runs one test file at `<sha>` in a temporary detached worktree sharing
  this checkout's `node_modules`, and removes the worktree afterwards. Use it to show that a failure is
  pre-existing instead of calling it one.
- Prettier needs `--end-of-line auto`: without it, it flags every file checked out with CRLF line
  endings (Windows). `.prettierignore` lists what prettier does not cover (drizzle snapshots and `.sql`,
  `pnpm-lock.yaml`, shell scripts, generated or bundled files); `pnpm check:scoped` filters to those.
- A change made for speed comes with numbers: `pnpm bench` before and after, then
  `pnpm bench compare <before.json> <after.json>` (README: "Benchmark").

A change comes with tests for what it changes: a unit test where the logic lives, an e2e test for what
a person does in the browser. Do not skip, delete or loosen a test to make it pass.

## Database changes

Edit `src/db/schema.ts`, then `pnpm db:generate`. It writes `drizzle/YYYYMMDDHHMMSS_slug.sql` (the UTC
time, then a slug such as `add_x`), a journal entry with the same tag and a snapshot in `drizzle/meta/`.
Commit all of them. Do not rename the file or give it a number: the name is what keeps two branches from
picking the same one. `pnpm check:migrations` runs before the PR. It refuses a name that is not that form
(a new `NNNN_` file included), a `when` used twice in the journal, a tag listed twice, a journal entry without
its file or the reverse, and two snapshots that follow the same one. After a merge, keep both entries in
journal order. Their `idx` values may match: the loader never reads `idx`, so a merge needs no renumbering.
Migrations run when the server starts, each once, in journal order.

If two branches each generated a migration from the same parent, the merge forks the snapshot chain:
`pnpm check:migrations` reports two snapshots that follow one, and `pnpm db:generate` reports a snapshot
collision. To repair it, delete the later branch's migration file, its journal entry and its snapshot (the
one whose journal entry comes last), keep its `schema.ts` change, run `pnpm db:generate` again (it writes the
migration on top of the merged chain under a new name), check, and commit.

The repair is only safe before the migration has run on any database. Your own `data/dev` or a preview copy
(`data/preview`) that ran it: reset it (`pnpm dev --fresh` resets `data/dev`; restart the preview for a fresh
`data/preview` copy of the board's data), then repair. Any other database that ran it (a desktop install's
data, the live board): do not delete the migration; stop and ask the person who runs that database.

## Pull requests

- Target **`dev`**.
- One change per pull request, with a title that says what it does.
- Say what changed and why, how you tested it (the checks above, and what you tried by hand), and add a
  screenshot for anything visible. The pull request template lists this.
- Commit messages say what changed and why.
- Keep personal data out of the repository: no real names of private projects, local paths, machine or
  tailnet names, tokens or email addresses in code, tests, docs or screenshots.

### Branch protection

`dev` and `main` only take changes through a pull request. A direct push is refused, admins included, and so
are a force-push and a branch deletion. The three checks `check`, `desktop` and `desktop-linux` run on
GitHub's hosted runners, and a pull request merges only when all three are green on its head and its
branch is up to date with its base (`dev` for a normal change, `main` for a release).

Because each pull request must be up to date with its base, pull requests merge one at a time. To merge
one, merge its base into its branch, push, and wait for the three checks to go green again on the new
head; then merge. A pull request that is behind or red cannot merge, so the next one waits its turn.
No approval is required, since pull requests are often pushed with the maintainer's own account: the
checks are the gate.

`dev` is the default branch and everything lands through it, so a change that reaches it with a red CI
leaves every pull request after it to inherit the failure.

Only in an emergency, when `dev` is broken and there is no green way out, may a repository admin turn the
rule off on the branch's protection settings, land the fix through a normal pull request with green
checks, and turn the rule back on at once, saying in that pull request why it was bypassed.

## Releases

Maintainers publish the desktop installers as described in `docs/releasing.md`.
