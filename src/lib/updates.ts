/**
 * The board's updates as GET /api/updates answers them (src/server/updates.ts). Under the desktop app, the
 * state its main process keeps (desktop/app/updates.mjs, UpdatesState there); any other board (on a
 * server, from a checkout) has no updater: it checks the releases itself (src/server/releaseCheck.ts),
 * says what it found and how it is updated, and installs nothing.
 */

/**
 * The releases list, for a desktop copy whose check failed (the feed names no page then). It shows every release,
 * newest first, pre-releases too: /releases/latest is the newest stable one, so with pre-releases on it could name an older page.
 */
export const RELEASES_PAGE = 'https://github.com/nervesscat/agent-board/releases'

export type UpdateStatus =
  /** This copy of the app cannot update itself (run unpacked, not from its installer or package). */
  | 'unsupported'
  /** Not checked yet. */
  | 'idle'
  | 'checking'
  /** No newer release is offered. */
  | 'none'
  /** `newest` is offered: Download and install. */
  | 'available'
  | 'downloading'
  /** Downloaded and checked; installing, then the app starts again as the new version. */
  | 'installing'
  /** Downloaded, but polkit could not install it: `manual` is the command to run. */
  | 'manual'
  | 'error'

export interface UpdateSettings {
  /** Check at start and every few hours. */
  autoCheck: boolean
  /** Offer pre-releases (`0.3.0-beta.1`) too. */
  prereleases: boolean
}

export interface DesktopUpdates {
  mode: 'desktop'
  /** The app's version. */
  installed: string
  packageType: 'nsis' | 'appimage' | 'deb' | 'rpm' | 'pacman' | null
  /**
   * Whether the app installs an update to this copy itself. False for a copy that did not come from a
   * package (unpacked) or sits in a folder it cannot write to: it still checks, and offers `newest.download`.
   */
  canInstall: boolean
  status: UpdateStatus
  /**
   * The newer release offered, its notes as plain text and as markdown; null when none is. `download` is
   * the file for this platform (the release page when the feed names none).
   */
  newest: {
    version: string
    notes: string
    notesMarkdown: string
    date: string | null
    download: string
  } | null
  progress: { percent: number; transferred: number; total: number } | null
  error: string | null
  /**
   * Whether `error` is from a failed check, not from a download or an install: a release found by an
   * earlier check stays in `newest` through a failed check, so only this tells the two apart.
   */
  checkFailed: boolean
  /** The command that installs the downloaded package, and that file's absolute path. */
  manual: { command: string; file: string } | null
  checkedAt: string | null
  settings: UpdateSettings
}

export interface CheckoutUpdates {
  mode: 'checkout'
  /** The version this board was built as. */
  installed: string
  /**
   * The release check's state: `off` when it does not run (AGENT_BOARD_UPDATE_CHECK=off, or a test or
   * development board without AGENT_BOARD_UPDATE_FEED).
   */
  status: 'off' | 'idle' | 'checking' | 'none' | 'available' | 'error'
  /** The newer release found, with its page; null when none is (or none was found yet). */
  newest: { version: string; date: string | null; link: string } | null
  checkedAt: string | null
  /** Why the last check failed. */
  error: string | null
}

export type UpdatesState = DesktopUpdates | CheckoutUpdates

/** What the badge in the top bar goes by: a newer release known, under the app or not. */
export const updateOffered = <S extends UpdatesState>(
  s: S | undefined,
): s is S & { newest: NonNullable<S['newest']> } => !!s && s.newest !== null

/** The statuses the Updates section follows by reading the state again, about every second. */
export const UPDATE_IN_PROGRESS: UpdateStatus[] = ['checking', 'downloading', 'installing']
