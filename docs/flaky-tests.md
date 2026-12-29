# Flaky tests

A flaky end-to-end test fails, then passes when CI retries it. CI keeps a record of those tests, so a test
that flakes again and again is moved out of the blocking run until someone fixes it. The record is the
flake ledger, `scripts/flake-ledger.mjs`; the moved tests are the quarantine, `e2e/quarantine.json`.

## The lifecycle

1. A test fails in CI. Playwright retries it once (`retries` in `playwright.config.ts` is 1 on CI and 0
   locally), so a test that then passes is **flaky**; a test that fails both times **failed**.
2. CI runs the suite in parts on several machines, and the `check` job brings their results together: it writes
   the flaky and failed tests of all of them to the `e2e-flakes` artifact (kept 14 days). When one part has no
   report, the artifact says the run is not complete. The quarantine job writes the same to `e2e-quarantine-flakes`.
3. The ledger reads the last 20 completed CI runs. A test flaky in 3 of them is added to the quarantine
   list, by a person, with `quarantine --write`.
4. A quarantined test runs in the `e2e-quarantine` job, not in the parts, so it cannot block a merge.
5. When the test is fixed, its entry is removed (see below).

## Reading the ledger

```
node scripts/flake-ledger.mjs ledger            # the last 20 completed CI runs
node scripts/flake-ledger.mjs ledger --runs 50  # a longer window
```

Each line shows a test with how many runs it was flaky in, how many it failed in outright, how many runs
it was flaky or failed in (its `runs` column: a run counts once, if the test was flaky or failed in it, and
only runs with data count), and whether it is quarantined. The window line says how many runs had an artifact: a run
from before this change has none, and a run whose report was cut short or records errors (it did not finish) counts as no data.
The command only reads GitHub, through `gh` (`gh repo view`, `gh run list`, `gh run download`). `--from <dir>`
reads a folder of downloaded run folders instead, and `--repo owner/name` names the repository.

## The quarantine list

`e2e/quarantine.json` is an array. Each entry names one test:

```json
{
  "file": "e2e/example.spec.ts",
  "title": "describe title › test title",
  "added": "2026-11-27",
  "flakes": 3,
  "runs": 3,
  "note": "flaked in 3 of the 3 CI runs with a report among the last 20"
}
```

`flakes` is the runs the test was flaky in, `runs` the runs with a report that were read, and `note` says
both in words.

`title` is the describe titles and the test title, each separated from the next by a space, a `›` and a
space. An empty list (`[]`) is valid. When a quarantined test file is renamed or deleted, its entry is stale:
the unit tests name the file as missing, and `quarantine --write` refuses to write until the entry is removed
or its file updated.

An entry matches its test by the file and by its title with each `›` read as a space: the space-joined text
Playwright's grep matches, so the entry "Outer › X" also covers a top-level test "Outer X" in the same file, and
the ledger shows both as quarantined. A test whose space-joined text is the same as another test's in its file
cannot be quarantined on its own: an entry for one also covers the other, so rename one of them. A describe or
test title that contains " › " (with spaces) cannot be quarantined either: rename it.

An entry's title also matches a test whose literal title carries a tag (such as "H @tag", or a describe
"Outer @tag" beside a describe "Outer", each with a test "X"), because Playwright's grep text puts tags after any
title segment. `quarantine` skips such a candidate with a line and writes nothing for it; rename one of the two
tests. A list edited by hand is not checked for this, so
rename one of them before adding such an entry by hand.

```
node scripts/flake-ledger.mjs quarantine            # dry run: names the tests it would add
node scripts/flake-ledger.mjs quarantine --write    # adds them to e2e/quarantine.json
```

A test is added when it was flaky in 3 of the last 20 runs (`--flakes N` and `--runs M` change that). A
test that failed outright never counts, and a test already in the list is not added twice. A candidate
is added only when its file is still there and it names exactly one test in the current suite (as `playwright test --list`
lists it); otherwise it is skipped, with a line saying why: its file is gone, it is not in the current suite, it is
ambiguous with another test in its file, or a title contains " › " (with spaces).
If the suite cannot be listed, the command exits 1 and writes nothing. Adding is a
change to the repository: commit it in a pull request like any other. `quarantine --write` reads every completed
`ci.yml` run on any branch, so a branch that changes the workflow can upload its own `e2e-flakes` artifacts; read
the dry run before `--write`.

The tests in the list are excluded from the `e2e` and `board-runs` projects of `playwright.config.ts`, and
run only in the `quarantine` project, which exists only when `E2E_QUARANTINE` is set.

## The quarantine job

The `e2e-quarantine` job in `.github/workflows/ci.yml` runs on the same events as `check`, with an
install and a build of its own. It runs `pnpm test:e2e --project=quarantine` with `continue-on-error: true`, and nothing
needs it: `check`, `desktop` and `desktop-linux` do not change.

- Its step summary lists each quarantined test and what this run saw of it: passed, flaky, failed, not run
  in this run (no test in the run matches the entry: a deleted or renamed test), or not known when the run
  did not finish (its report is missing, cut short or records errors). With an empty list it says "No quarantined tests."
- A red `e2e-quarantine` job means a quarantined test failed (or the job itself broke). It is a signal to
  look at the test, not a block: the pull request can still merge on `check`.
- Its flakes are in the `e2e-quarantine-flakes` artifact, which the ledger reads too.

To run the quarantined tests on your own machine, as the job does, after a build:

```
BOARD_BUILD_DIR=.output-e2e pnpm build
E2E_QUARANTINE=1 E2E_SKIP_BUILD=1 pnpm test:e2e --project=quarantine --pass-with-no-tests
```

Without `E2E_QUARANTINE=1` the project does not exist. With it set, a quarantined test tagged `@board-runs`
runs locally beside the other projects, so run the quarantine project on its own, as the command does.

## Removing a test from quarantine once it is fixed

1. Make the test pass reliably. The fix is a change to the test or the code it covers, in its own commit.
2. Delete its entry from `e2e/quarantine.json`.
3. Run `pnpm test:e2e` locally. The test now runs in the `e2e` project, the same as CI's parts run it.
4. Open the pull request and watch the first `check` run on it. It must pass.
5. After the merge, read the ledger for the next window (`node scripts/flake-ledger.mjs ledger`, after 20
   more CI runs). Call the test fixed only when it shows no flaky runs there. If it flakes 3 times again,
   `quarantine --write` adds it back.

A fixed test stays in the list until someone deletes its entry: nothing removes entries automatically.
