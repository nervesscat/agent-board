#!/usr/bin/env node
// Publishes the desktop app's installers to a GitHub Release from this machine, with or without
// GitHub Actions (docs/releasing.md):
//
//   pnpm release --dry-run      # what it would build, copy and upload, and the gh commands; changes nothing
//   pnpm release                # pnpm desktop:package, then create the release v<version> or add to it
//   pnpm release --skip-build   # the same with the installers already in desktop/dist
//   pnpm release --stage-only   # build and copy to desktop/dist/release only (the release workflow's step)
//
// It packages for the platform it runs on (the Windows installer on Windows, the Linux packages on
// Linux), copies each file to desktop/dist/release under its versioned name and under a stable,
// versionless one, so https://github.com/nervesscat/agent-board/releases/latest/download/<stable name>
// always reaches the newest, and uploads both, with the metadata electron-updater reads to update an
// installed app (METADATA: latest.yml on Windows, latest-linux.yml on Linux), which names the versioned
// files with their sha512, checked here against the files before anything is staged. The tag is v<version> of desktop/app/package.json, at
// the commit checked out here, which must be clean and on origin. The release is created by the first
// run (whichever platform), and the next run on the other platform uploads to the same release
// (`gh release upload --clobber`). A tag already on origin at another commit is refused unless
// --force. `gh` must be signed in with write access to the repo.
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = 'nervesscat/agent-board'

/**
 * Every file a platform's `pnpm desktop:package` makes, by its versioned name (desktop/package.mjs) and
 * the stable name it is also published under. The workflow (.github/workflows/release.yml) and
 * docs/releasing.md list the same stable names. desktop/package.mjs fails unless it made every one of
 * its platform's, so each is required here; an optional one would be published only when it was made.
 */
export const ASSETS = {
  win32: [
    {
      what: 'Windows installer',
      versioned: (v) => `agent-board-setup-${v}.exe`,
      stable: 'agent-board-setup-x64.exe',
      required: true,
    },
  ],
  linux: [
    {
      what: 'AppImage',
      versioned: (v) => `agent-board-${v}-x86_64.AppImage`,
      stable: 'agent-board-x86_64.AppImage',
      required: true,
    },
    {
      what: 'deb',
      versioned: (v) => `agent-board_${v}_amd64.deb`,
      stable: 'agent-board_amd64.deb',
      required: true,
    },
    {
      what: 'rpm',
      versioned: (v) => `agent-board-${v}.x86_64.rpm`,
      stable: 'agent-board.x86_64.rpm',
      required: true,
    },
    {
      what: 'pacman',
      versioned: (v) => `agent-board-${v}.pacman`,
      stable: 'agent-board.pacman',
      required: true,
    },
  ],
}

/**
 * The update metadata electron-builder writes beside a platform's packages (desktop/package.mjs) and
 * electron-updater reads from the release: each versioned file with its sha512, which every download
 * is checked against before it installs. Published under this name only.
 */
export const METADATA = { win32: 'latest.yml', linux: 'latest-linux.yml' }

/**
 * The version and the files of an update metadata file, as electron-builder writes it: `version:` and
 * a `files:` list of `- url:` entries with their `sha512:` (and `size:`).
 * @param {string} text
 */
export function parseMetadata(text) {
  /** @type {{ url: string, sha512: string }[]} */
  const files = []
  let version = ''
  let inFiles = false
  const value = (/** @type {string} */ v) => v.trim().replace(/^(['"])(.*)\1$/, '$2')
  for (const line of text.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      inFiles = /^files:\s*$/.test(line)
      const v = /^version:(.*)$/.exec(line)
      if (v) version = value(v[1])
      continue
    }
    if (!inFiles) continue
    const url = /^\s*-\s+url:(.*)$/.exec(line)
    if (url) files.push({ url: value(url[1]), sha512: '' })
    const sha = /^\s+sha512:(.*)$/.exec(line)
    const last = files[files.length - 1]
    if (sha && last) last.sha512 = value(sha[1])
  }
  return { version, files }
}

/** A file's sha512 as the metadata gives it (base64). @param {string} file */
export const sha512File = (file) => crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')

/**
 * What is wrong with a platform's update metadata, none when nothing is: it must be for `version`, and
 * list each of the platform's versioned files (so every package type finds its own, the Linux updaters
 * by extension) and no other, each with the sha512 the file has (`sha512Of`, by file name).
 * @param {string} text
 * @param {{ platform: string, version: string, sha512Of: (file: string) => string }} o
 * @returns {string[]}
 */
export function metadataProblems(text, { platform, version, sha512Of }) {
  const name = METADATA[/** @type {keyof typeof METADATA} */ (platform)]
  const assets = ASSETS[/** @type {keyof typeof ASSETS} */ (platform)]
  if (!name || !assets) throw new Error(`the app is packaged on Windows or Linux, not ${platform}`)
  const meta = parseMetadata(text)
  const problems = []
  if (meta.version !== version)
    problems.push(`${name} is for version ${meta.version || 'none'}, not ${version}`)
  const expected = assets.map((a) => a.versioned(version))
  for (const file of expected)
    if (!meta.files.some((f) => f.url === file)) problems.push(`${name} does not list ${file}`)
  for (const f of meta.files) {
    if (!expected.includes(f.url)) problems.push(`${name} lists ${f.url}, which is not published`)
    else if (f.sha512 !== sha512Of(f.url))
      problems.push(`${name} has another sha512 for ${f.url} than the file has`)
  }
  return problems
}

/**
 * The files to publish for a platform and version: each made file under both names. `exists` says
 * whether a versioned file is in the dist folder; a required one that is not is listed in `missing`.
 * @param {string} platform
 * @param {string} version
 * @param {(file: string) => boolean} exists
 */
export function releaseFiles(platform, version, exists) {
  const assets = ASSETS[/** @type {keyof typeof ASSETS} */ (platform)]
  if (!assets) throw new Error(`the app is packaged on Windows or Linux, not ${platform}`)
  const files = []
  const missing = []
  for (const a of assets) {
    const versioned = a.versioned(version)
    if (exists(versioned)) files.push({ what: a.what, versioned, stable: a.stable })
    else if (a.required) missing.push(versioned)
  }
  return { files, missing }
}

/**
 * The gh commands that publish `uploads` (file paths) to the release of `tag`: create it at `sha` when
 * it does not exist yet (a pre-release when the version has a suffix), else add to it, replacing files of
 * the same name.
 * @param {{ tag: string, version: string, sha: string, exists: boolean, uploads: string[] }} o
 */
export function ghCommands({ tag, version, sha, exists, uploads }) {
  if (exists) return [['release', 'upload', tag, ...uploads, '--clobber', '--repo', REPO]]
  return [
    [
      'release',
      'create',
      tag,
      ...uploads,
      '--repo',
      REPO,
      '--target',
      sha,
      '--title',
      `CrossBoard ${version}`,
      '--generate-notes',
      // 0.2.0-beta.1 and the like: a pre-release, so releases/latest stays on the newest stable one.
      ...(version.includes('-') ? ['--prerelease'] : []),
    ],
  ]
}

/**
 * Files the build rewrites that an older checkout still tracks: `vite build` regenerates
 * src/routeTree.gen.ts and appends its `declare module '@tanstack/react-start'` block. Current
 * checkouts ignore the tree, so it never appears in git status; the list stays for one that still
 * tracks it, and a change to one of these is never the release's, whatever it is.
 */
export const BUILD_OUTPUTS = ['src/routeTree.gen.ts']

/**
 * The working tree's changes (`git status --porcelain` entries), less two kinds the build makes:
 * a build output (BUILD_OUTPUTS) changed in the working tree only, and a file whose only change is its
 * line endings (on Windows with core.autocrlf a rewrite with LF is the same content to `git diff`).
 * Unless `keep`, those files are checked out again so the tree is clean (scripts/bench/bench.mjs does
 * the same after its build). Untracked files count whatever `status.showUntrackedFiles` says.
 * @param {string} cwd @param {{ keep?: boolean }} [o]
 * @returns {{ ok: true, changes: string[], eolOnly: string[], buildOutputs: string[] } | { ok: false, err: string }}
 */
export function treeChanges(cwd, { keep = false } = {}) {
  const res = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=normal'], {
    cwd,
    encoding: 'utf8',
  })
  if (res.error || res.status !== 0)
    return { ok: false, err: res.error?.message ?? (res.stderr ?? '').trim() }
  const entries = (res.stdout ?? '').split('\0')
  const changes = []
  const eolOnly = []
  const buildOutputs = []
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]
    if (!entry) continue
    // A rename or copy is followed by its source path.
    if (/^[RC]/.test(entry)) i++
    const file = entry.slice(3)
    // Changed in the working tree only (nothing staged): what a build leaves.
    const unstaged = entry.startsWith(' M ')
    const kind = !unstaged
      ? null
      : BUILD_OUTPUTS.includes(file)
        ? buildOutputs
        : spawnSync('git', ['diff', '--quiet', '--', file], { cwd }).status === 0
          ? eolOnly
          : null
    if (!kind) {
      changes.push(entry)
      continue
    }
    kind.push(file)
    if (!keep) spawnSync('git', ['checkout', '--', file], { cwd })
  }
  return { ok: true, changes, eolOnly, buildOutputs }
}

/**
 * Why publishing `tag` at `sha` is refused because of the tag on origin, or null: when origin cannot
 * be asked (`git ls-remote` fails; `force` does not skip this), or when the tag is there at another
 * commit, unless `force`. An annotated tag is compared by the commit it points to
 * (`refs/tags/<tag>^{}`), not by its own id.
 * @param {string} cwd @param {{ tag: string, sha: string, force?: boolean }} o
 * @returns {string | null}
 */
export function remoteTagProblem(cwd, { tag, sha, force = false }) {
  const ref = `refs/tags/${tag}`
  const res = spawnSync('git', ['ls-remote', '--tags', 'origin', ref, `${ref}^{}`], {
    cwd,
    encoding: 'utf8',
  })
  if (res.error || res.status !== 0) {
    // git's stderr runs over several lines: one line, so the refusal stays one.
    const why = res.error?.message ?? ((res.stderr ?? '').trim().replace(/\s+/g, ' ') || `exit ${res.status}`)
    return `git ls-remote origin failed, so ${tag} on origin could not be checked: ${why}`
  }
  /** @type {Record<string, string>} */
  const ids = {}
  for (const line of (res.stdout ?? '').split('\n')) {
    const [id, name] = line.trim().split(/\s+/)
    if (id && name) ids[name] = id
  }
  const tagSha = ids[`${ref}^{}`] ?? ids[ref]
  if (!tagSha || tagSha === sha || force) return null
  return `${tag} is on origin at ${tagSha.slice(0, 7)}, not ${sha.slice(0, 7)} (--force to upload anyway)`
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const known = new Set(['--dry-run', '--skip-build', '--stage-only', '--force', '--help'])
  for (const a of argv) if (!known.has(a)) throw new Error(`unknown argument ${a}`)
  return {
    dryRun: argv.includes('--dry-run'),
    skipBuild: argv.includes('--skip-build'),
    stageOnly: argv.includes('--stage-only'),
    force: argv.includes('--force'),
    help: argv.includes('--help'),
  }
}

/** @param {string} message @returns {never} */
function fail(message) {
  console.error(`release: ${message}`)
  process.exit(1)
}

/** A shell-style line for a command, to print. @param {string} cmd @param {string[]} args */
const show = (cmd, args) => [cmd, ...args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a))].join(' ')

/**
 * Runs a command and returns its output; with `inherit`, on this terminal.
 * @param {string} cmd @param {string[]} args @param {{ cwd: string, inherit?: boolean }} o
 */
function run(cmd, args, { cwd, inherit = false }) {
  const res = spawnSync(cmd, args, { cwd, encoding: 'utf8', stdio: inherit ? 'inherit' : 'pipe' })
  if (res.error) return { ok: false, out: '', err: res.error.message }
  return { ok: res.status === 0, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() }
}

function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (err) {
    fail(`${err instanceof Error ? err.message : err} (--help lists the flags)`)
  }
  if (opts.help) {
    console.log(
      'usage: pnpm release [--dry-run] [--skip-build] [--stage-only] [--force]\n' +
        '  --dry-run     print what it would build, copy and upload, and the gh commands; change nothing\n' +
        '  --skip-build  use the installers already in desktop/dist instead of running pnpm desktop:package\n' +
        '  --stage-only  build and copy to desktop/dist/release, publish nothing\n' +
        '  --force       upload even when the tag is already on origin at another commit',
    )
    return
  }

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const dist = path.join(root, 'desktop', 'dist')
  const out = path.join(dist, 'release')
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'desktop', 'app', 'package.json'), 'utf8'))
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? ''))
    fail(`desktop/app/package.json has no usable version (${version})`)
  const tag = `v${version}`
  if (!ASSETS[/** @type {keyof typeof ASSETS} */ (process.platform)])
    fail(`the app is packaged on Windows or Linux, not ${process.platform}`)
  const say = (/** @type {string} */ line) => console.log(opts.dryRun ? `[dry run] ${line}` : line)

  say(`release ${tag} (desktop/app/package.json ${version}) for ${process.platform}`)

  // What gets published: the commit checked out here, clean and on origin.
  const sha = run('git', ['rev-parse', 'HEAD'], { cwd: root }).out
  if (!opts.stageOnly) {
    const problems = []
    const tree = treeChanges(root, { keep: opts.dryRun })
    if (!tree.ok) problems.push(`git status failed: ${tree.err}`)
    else if (tree.changes.length) problems.push('the working tree has uncommitted changes')
    const onOrigin = run('git', ['branch', '-r', '--contains', sha], { cwd: root })
    if (!onOrigin.ok || !onOrigin.out)
      problems.push(`commit ${sha.slice(0, 7)} is not on origin (push it first)`)
    const tagProblem = remoteTagProblem(root, { tag, sha, force: opts.force })
    if (tagProblem) problems.push(tagProblem)
    if (problems.length) {
      if (!opts.dryRun) fail(problems.join('; '))
      for (const p of problems) say(`would refuse: ${p}`)
    }
  }

  // 1. The installers.
  const build = [path.join(root, 'desktop', 'package.mjs')]
  if (opts.skipBuild) say('build: skipped, using desktop/dist as it is')
  else if (opts.dryRun) say(`build: ${show('node', ['desktop/package.mjs'])} (pnpm desktop:package)`)
  else if (!run(process.execPath, build, { cwd: root, inherit: true }).ok) fail('pnpm desktop:package failed')
  // The build rewrites src/routeTree.gen.ts (BUILD_OUTPUTS): put back, with any line-ending-only change.
  else treeChanges(root)

  // 2. Each one under its versioned and its stable name, in desktop/dist/release.
  const exists = (/** @type {string} */ f) =>
    (opts.dryRun && !opts.skipBuild) || fs.existsSync(path.join(dist, f))
  const { files, missing } = releaseFiles(process.platform, version, exists)
  if (missing.length) {
    const message = `desktop/dist has no ${missing.join(', ')}`
    if (!opts.dryRun) fail(message)
    say(`would refuse: ${message}`)
  }
  if (!opts.dryRun) {
    fs.rmSync(out, { recursive: true, force: true })
    fs.mkdirSync(out, { recursive: true })
  }
  const uploads = []
  for (const f of files) {
    say(
      `${f.what}: ${f.versioned} -> desktop/dist/release/${f.versioned} and desktop/dist/release/${f.stable}`,
    )
    if (!opts.dryRun) {
      fs.copyFileSync(path.join(dist, f.versioned), path.join(out, f.versioned))
      fs.copyFileSync(path.join(dist, f.versioned), path.join(out, f.stable))
    }
    uploads.push(
      path.join('desktop', 'dist', 'release', f.versioned),
      path.join('desktop', 'dist', 'release', f.stable),
    )
  }
  // The update metadata, as electron-builder wrote it beside the packages: checked against them first.
  const metadata = METADATA[/** @type {keyof typeof METADATA} */ (process.platform)]
  const metadataPath = path.join(dist, metadata)
  if (exists(metadata)) {
    const problems = fs.existsSync(metadataPath)
      ? metadataProblems(fs.readFileSync(metadataPath, 'utf8'), {
          platform: process.platform,
          version,
          sha512Of: (f) => sha512File(path.join(dist, f)),
        })
      : []
    if (problems.length) {
      if (!opts.dryRun) fail(problems.join('; '))
      for (const p of problems) say(`would refuse: ${p}`)
    }
    say(`update metadata: ${metadata} -> desktop/dist/release/${metadata}`)
    if (!opts.dryRun) fs.copyFileSync(metadataPath, path.join(out, metadata))
    uploads.push(path.join('desktop', 'dist', 'release', metadata))
  } else {
    const message = `desktop/dist has no ${metadata}`
    if (!opts.dryRun) fail(message)
    say(`would refuse: ${message}`)
  }
  if (opts.stageOnly) {
    say(`staged in ${out}; nothing published (--stage-only)`)
    return
  }

  // 3. The release: created by the first run, added to by the next.
  const view = run('gh', ['release', 'view', tag, '--repo', REPO, '--json', 'tagName'], { cwd: root })
  if (!view.ok && !/not found/i.test(view.err)) {
    if (!opts.dryRun) fail(`gh release view ${tag} failed: ${view.err || 'is gh installed and signed in?'}`)
    say(`could not ask GitHub about ${tag} (${view.err || 'gh failed'}); assuming it does not exist yet`)
  }
  const commands = ghCommands({ tag, version, sha, exists: view.ok, uploads })
  for (const args of commands) {
    say(`gh: ${show('gh', args)}`)
    if (!opts.dryRun && !run('gh', args, { cwd: root, inherit: true }).ok) fail(`${show('gh', args)} failed`)
  }
  if (opts.dryRun) {
    say('nothing was built, copied, tagged or uploaded')
    return
  }
  console.log(`\nhttps://github.com/${REPO}/releases/tag/${tag}`)
  for (const f of files) console.log(`  https://github.com/${REPO}/releases/latest/download/${f.stable}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
