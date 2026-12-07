// better-sqlite3 for Electron's ABI on Linux, built in a container whose glibc is old enough for the floor
// (glibcFloor.mjs: GLIBC_FLOOR, the newest symbol version the packaged app may need).
//
// The GitHub prebuild that prebuild-install downloads is built on a newer glibc: it is the one that failed
// on Ubuntu 20.04 with `GLIBC_2.33 not found`. So on Linux the driver is compiled here instead, in
// manylinux_2_28 (glibc 2.28, a GCC new enough for Electron's headers), and its symbols are checked
// against the floor before it is packed. The sqlite amalgamation is built without large-file mode:
// its `_FILE_OFFSET_BITS=64` makes fcntl resolve to fcntl64@GLIBC_2.28. On x86-64 off_t is already 64 bits, so
// the ABI is the same, and the addon's highest symbol becomes GLIBC_2.14.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { checkFloor } from './glibcFloor.mjs'

/** The build image, pinned by digest: manylinux_2_28 (AlmaLinux 8, glibc 2.28, gcc-toolset 14). */
export const BUILD_IMAGE =
  'quay.io/pypa/manylinux_2_28_x86_64@sha256:d325f4e0a9735c2dd2f37e20ebd5e3c062ad21de0f33cdb8b932d094662f0c05'
/** The Node that runs node-gyp in the container (the CI's Node major), and node-gyp's version. */
export const BUILD_NODE = '24.19.0'
export const BUILD_NODE_GYP = '12.4.0'
/** Where the source is mounted in the container. */
const IN_CONTAINER = '/work'

/**
 * Edits a better-sqlite3 source copy so its sqlite amalgamation is built without large-file mode (see the
 * header). Fails rather than building the unpatched source when the expected line is not there.
 * @param {string} src the copy's folder
 * @param {string} [inContainer] where that folder is in the build container (`IN_CONTAINER` by default)
 */
export function patchSqliteForFloor(src, inContainer = IN_CONTAINER) {
  const gyp = path.join(src, 'deps', 'sqlite3.gyp')
  const before = "'cflags': ['-std=c99', '-w'],"
  const text = fs.readFileSync(gyp, 'utf8')
  if (text.split(before).length !== 2)
    throw new Error(
      `deps/sqlite3.gyp has no single "${before}" to patch: better-sqlite3 changed, update linuxDriver.mjs`,
    )
  fs.writeFileSync(
    gyp,
    text.replace(before, `'cflags': ['-std=c99', '-w', '-include', '${inContainer}/deps/nolfs.h'],`),
  )
  fs.writeFileSync(
    path.join(src, 'deps', 'nolfs.h'),
    '/* Built by desktop/linuxDriver.mjs: large-file mode off, so glibc symbols stay at the floor. */\n' +
      '#undef _FILE_OFFSET_BITS\n#undef _LARGEFILE_SOURCE\n#define SQLITE_DISABLE_LFS 1\n',
  )
}

/**
 * The shell the container runs: its toolchain, Node for node-gyp (checked against nodejs.org's hashes).
 * @param {string} electronVersion
 * @param {string} [dir] the folder holding the patched source, in the container
 * @returns {string}
 */
export function containerScript(electronVersion, dir = IN_CONTAINER) {
  return [
    'set -eu',
    'source /opt/rh/gcc-toolset-14/enable',
    'export HOME=/tmp/home && mkdir -p "$HOME"',
    `cd /tmp && curl -fsSLO https://nodejs.org/dist/v${BUILD_NODE}/SHASUMS256.txt --speed-limit 1000 --speed-time 120`,
    `curl -fsSLO https://nodejs.org/dist/v${BUILD_NODE}/node-v${BUILD_NODE}-linux-x64.tar.xz --speed-limit 1000 --speed-time 120`,
    `grep " node-v${BUILD_NODE}-linux-x64.tar.xz\\$" SHASUMS256.txt | sha256sum -c -`,
    `tar -xJf node-v${BUILD_NODE}-linux-x64.tar.xz -C /tmp`,
    `export PATH=/tmp/node-v${BUILD_NODE}-linux-x64/bin:$PATH`,
    `npm install --prefix /tmp/gyp node-gyp@${BUILD_NODE_GYP} >/dev/null`,
    `cd ${dir}`,
    `node /tmp/gyp/node_modules/node-gyp/bin/node-gyp.js rebuild --release --runtime=electron --target=${electronVersion} --arch=x64 --dist-url=https://electronjs.org/headers`,
  ].join('\n')
}

/**
 * A docker command that must succeed.
 * @param {string} docker
 * @param {string[]} args
 */
function docker2(docker, args) {
  const res = spawnSync(docker, args, { encoding: 'utf8' })
  if (res.error) throw new Error(`docker is needed to build the Linux driver: ${res.error.message}`)
  if (res.status !== 0) throw new Error(`docker ${args[0]} failed: ${(res.stderr || res.stdout).trim()}`)
  return res.stdout
}

/**
 * Builds better-sqlite3 for Electron's ABI in the container and puts the binary where the packaged server
 * loads it (`<driver>/build/Release/better_sqlite3.node`). The source comes from the package in the repo's
 * node_modules (`source`, which has deps/ and binding.gyp; the packed server's copy has only the traced
 * runtime files), so the build never writes into either.
 * @param {{ source: string, driver: string, electronVersion: string, docker?: string }} options
 */
export function buildDriverInContainer({ source, driver, electronVersion, docker = 'docker' }) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-board-driver-'))
  try {
    const src = prepareDriverSource(source, path.join(work, 'better-sqlite3'))
    // The source goes in and the binary comes out with docker cp, not a bind mount: the daemon then needs no
    // path of ours. The Docker socket is needed only here, from the host's own process: nothing that runs
    // pnpm install is ever given it (docker-test.sh builds the driver in a step of its own, see below).
    const name = `agent-board-driver-${process.pid}-${Date.now()}`
    try {
      docker2(docker, ['create', '--name', name, BUILD_IMAGE, 'bash', '-c', containerScript(electronVersion)])
      docker2(docker, ['cp', `${src}/.`, `${name}:${IN_CONTAINER}`])
      const run = spawnSync(docker, ['start', '-a', name], { stdio: 'inherit' })
      if (run.error) throw new Error(`docker is needed to build the Linux driver: ${run.error.message}`)
      if (run.status !== 0) throw new Error(`the driver build in ${BUILD_IMAGE} exited with ${run.status}`)
      docker2(docker, ['cp', `${name}:${IN_CONTAINER}/build/Release/better_sqlite3.node`, work])
    } finally {
      spawnSync(docker, ['rm', '-f', name], { stdio: 'ignore' })
    }
    const built = path.join(work, 'better_sqlite3.node')
    if (!fs.existsSync(built)) throw new Error('the driver build left no better_sqlite3.node')
    return placeDriver(built, driver)
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
}

/**
 * A copy of better-sqlite3's source, patched for the floor (see patchSqliteForFloor), ready for the container.
 * Nothing runs in it: it is only copied and edited, so it is safe to make wherever the package is.
 * @param {string} source the package's folder (its deps/ and binding.gyp)
 * @param {string} dest the copy's folder, which must not exist
 * @param {string} [inContainer] where `dest` is in the build container
 * @returns {string} dest
 */
export function prepareDriverSource(source, dest, inContainer = IN_CONTAINER) {
  fs.cpSync(source, dest, { recursive: true, dereference: true })
  fs.rmSync(path.join(dest, 'build'), { recursive: true, force: true })
  patchSqliteForFloor(dest, inContainer)
  return dest
}

/**
 * Puts a built driver where the packaged server loads it, after checking it against the floor and the ceiling.
 * Used for the container build and for a driver built elsewhere (AGENT_BOARD_LINUX_DRIVER, desktop/package.mjs).
 * @param {string} built the .node file
 * @param {string} driver the staged better-sqlite3 folder
 * @returns {string} where the file was placed
 */
export function placeDriver(built, driver) {
  if (!fs.existsSync(built)) throw new Error(`no driver at ${built}`)
  const floor = checkFloor([built])
  if (floor.checked.length === 0) throw new Error(`${built} is not an ELF file: no driver to place`)
  if (floor.offenders.length > 0)
    throw new Error(
      `the built driver needs ${floor.offenders.map((o) => `${o.lib}_${o.version} (${o.symbol}), above ${o.limit}`).join('; ')}`,
    )
  const out = path.join(driver, 'build', 'Release')
  fs.mkdirSync(out, { recursive: true })
  fs.copyFileSync(built, path.join(out, 'better_sqlite3.node'))
  return path.join(out, 'better_sqlite3.node')
}

// The command line, for docker-test.sh (it runs no node on the host): `prepare <dir>` writes, in the build
// container's folder `dir`, the patched source (dir/better-sqlite3) and the script that builds it
// (dir/driver-build.sh), for Electron's version in this repo. Another container runs that script with no Docker
// socket in it; the package then takes the binary through AGENT_BOARD_LINUX_DRIVER.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const [command, dir] = process.argv.slice(2)
  if (command !== 'prepare' || !dir) {
    console.error('usage: node desktop/linuxDriver.mjs prepare <dir>')
    process.exit(2)
  }
  const require = createRequire(import.meta.url)
  const electronVersion = require('electron/package.json').version
  const source = path.dirname(fs.realpathSync(require.resolve('better-sqlite3/package.json')))
  const src = path.join(dir, 'better-sqlite3')
  fs.rmSync(src, { recursive: true, force: true })
  prepareDriverSource(source, src, src)
  fs.writeFileSync(path.join(dir, 'driver-build.sh'), `${containerScript(electronVersion, src)}\n`)
  console.log(
    `prepared ${src} for Electron ${electronVersion}; its build script is ${path.join(dir, 'driver-build.sh')}`,
  )
}
