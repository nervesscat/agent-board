# CrossBoard

CrossBoard is a job board you run on your own machine, shared by you and your AI coding agents (Claude
Code, Codex, opencode, …). You write tickets and review; your agents pick them up through an MCP server,
split them into tasks and lanes, work in branches and worktrees, post updates with screenshots, ask you
when they need a decision, and hand the work off with its PR, CI status and a running preview. Around
that: the PR queue of every repo in a project, the PR reviews your agents record, and a day-by-day log
with the report each project asks for. It keeps everything in one SQLite file, signs you in with
passkeys, and reads GitHub and git without ever pushing on your behalf.

![The tickets of a project, by stage](docs/screenshots/board.png)

| A ticket: its tasks, branch and its state on origin                | A project at a glance: what needs you, what is in progress |
| ------------------------------------------------------------------ | ---------------------------------------------------------- |
| ![A ticket with its tasks and branch](docs/screenshots/ticket.png) | ![The project overview](docs/screenshots/overview.png)     |

## Install

### Download the app

The desktop app runs the board in a window of its own: no checkout, node or pnpm needed.

- **Windows** (x64):
  [agent-board-setup-x64.exe](https://github.com/nervesscat/agent-board/releases/latest/download/agent-board-setup-x64.exe).
  It installs for you alone, without admin rights. It is not code-signed yet, so SmartScreen may ask
  once (More info, Run anyway).
- **Linux** (x86_64):
  [AppImage](https://github.com/nervesscat/agent-board/releases/latest/download/agent-board-x86_64.AppImage),
  [.deb](https://github.com/nervesscat/agent-board/releases/latest/download/agent-board_amd64.deb),
  [.rpm](https://github.com/nervesscat/agent-board/releases/latest/download/agent-board.x86_64.rpm),
  [pacman](https://github.com/nervesscat/agent-board/releases/latest/download/agent-board.pacman).
  It needs Ubuntu 20.04 or newer, or another Linux with glibc 2.31 or newer (the Linux section, below,
  says what the app checks and what to do on an older system).
  The desktop app's Linux section, below, says how to install each on your distribution.

The [latest release](https://github.com/nervesscat/agent-board/releases/latest) has every package,
and [docs/releasing.md](docs/releasing.md) lists them and how a release is made. The app needs `git`,
`gh` (signed in with `gh auth login`) and, for generated reports, `claude` on your `PATH`. The desktop
app, below, has the details: where it keeps its data and settings, and what to do when it cannot start.

### From source

With Node.js 24, pnpm (`corepack enable pnpm`), `git` and `gh`:

```
git clone https://github.com/nervesscat/agent-board.git
cd agent-board
pnpm install
cp .env.example .env
pnpm start             # the board on http://localhost:47100, in the background; pnpm stop stops it
```

## Quick start

1. **Open the board**: the app opens it; from source, `http://localhost:47100/`.
2. **Create your account**: the first visit goes to `/setup`. Give your name and create a passkey.
3. **Create a project** from the project menu in the top bar, then **add a repository** (the path of
   a local checkout) on the project's **Repositories** page, in its menu. A project can hold several
   repos; editing one there moves it to another project.
4. **Connect your agents**: on Connect an agent (`/agents`) pick the CLI and press **Connect**: the board sets up its
   MCP server on this machine (Claude Code, Codex and OpenCode alike), with a token of its own. Command mode shows the
   line to run in your terminal instead
   (`claude mcp add --transport http --scope user board http://localhost:47100/api/mcp --header "Authorization: Bearer <token>"`).
   **Install skills** writes the board skill and the review skills on the board's machine; the copy lines
   stay for other machines, and carry a short-lived download token.
5. **Open a session and hand out work**: in your repo start your agent and type `/session`: it
   briefs you on the board and delegates the tickets you name. Write a ticket, or ask for one in the
   chat: the agent reads the code first, asks up to four questions about what is still open, and
   saves your answers on the ticket. Then say "start ticket N"; the agent it starts claims it, posts its progress on the ticket, and hands it off with
   its PR for you to review. `AGENTS.md` is what agents follow.
   What they build and review for people follows the golden rules skill (`/golden-rules`): the review
   skills carry it for Claude Code, and its own line installs it for any CLI (Connect an agent shows it
   for each CLI and shell):
   `mkdir -p ~/.claude/skills/golden-rules && curl -fsS -H "Authorization: Bearer <token>" "http://localhost:47100/api/agent-setup/golden-rules-skill" -o ~/.claude/skills/golden-rules/SKILL.md`

## Contributing, security and license

- [CONTRIBUTING.md](CONTRIBUTING.md): set up a checkout, the checks, and pull requests (into `dev`).
- [SECURITY.md](SECURITY.md): report a vulnerability privately, never in a public issue.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md): the Contributor Covenant.
- [LICENSE](LICENSE): MIT.

The rest of this README is the reference: how the board runs, signing in, the desktop app, other
devices, test mode, previews, storage, the REST API, development and testing.

## Overview

A local job board shared by one developer and their AI agents (claude, codex, opencode, …).
Per project (one or more repos): the PR queue of what you review and what you opened, by review
state, and **All PRs**, every open PR of the repos (the 100 most recent per repo, plus the ones that
involve you) — each choice's counter says how many of its PRs still wait on someone (pending or on
hold), and To review narrows to **Involving me** (every PR by someone else that involves you:
review requested, reviewed or assigned) or just the ones whose review GitHub still asks of you
(**Just me as reviewer**), a choice this browser remembers — each PR with its own ticket unless a feature ticket names it; the features
in flight (tickets → lanes for parallel work → tasks → branches and workspaces → updates with
screenshots and recordings → threads); the project's notes, short shared facts (a command, a path, a
rule, a reminder) the human and every agent read and add to; the PR reviews your agents record; and a day-by-day log with
the report each project asks for: one per period (each workday or each week, due at the end of the
project's shift), written by hand, by an agent or by claude from the project's prompt and template,
tracked period by period. GitHub is **read-only**, and so is git, but for what the human
deletes from the Cleanup page (closed tickets' worktrees and branches, here and on GitHub, where an open
PR of one is closed with it), and the landed local branches agents delete with MCP `cleanup_delete`
(everything else stays the human's).

- TanStack Start (Router + Query + server routes), shadcn (base-nova), Tailwind 4
- SQLite via Drizzle in `data/board.db`; uploads in `data/uploads/`, and the
  smaller copies of pictures made from them in `data/pictures/` (safe to delete: they are made again)
- Its own sign-in: passkeys (WebAuthn) for the human, one account, made on first boot; a
  `Bearer <token>` agent token for each agent (Signing in, below). No other service is needed.
- REST under `/api/*` and an MCP server at `/api/mcp` for the agents. `AGENTS.md` is what they read.

The port is deliberately unusual so nothing collides with a project you are running: **47100**,
overridable in `.env`.

## First run

```powershell
cp .env.example .env
pnpm start             # starts the board on http://localhost:47100 (hot reload)
```

Open `http://localhost:47100/` on this machine: with no account yet the board sends you to `/setup`.
Give your name (filled in with the name the board knew you by, if any) and create a passkey; you are
signed in. Setup works once, and only on this machine.

Home then shows **Getting started**, four steps, each with the button or link that does it and
ticked by itself once the board sees it done:

1. **Tools on this machine**: `git`, `gh` (signed in) and `claude` on the board's PATH (`node` and
   `pnpm` only for previews), each missing one with its fix and **Check again**.
2. **Create a project and add its first repository**: **New project**, then **Add repository** on
   its Repositories page (the checkout's folder, its GitHub repo, its base branch).
3. **Connect an agent**: **Connect** on Connect an agent (or copy its line and run it in your terminal), and
   press **Install skills** there to write the skills on this machine.
4. **Write a first ticket and hand it to the agent**: a ticket on the project's Ongoing features page, then
   in your repo run `claude` and say `/board pick up the next ticket`.

Until every step has been done once or you dismiss it, the top bar keeps a **Getting started · 2/4**
button that opens the list (on a phone, an item of the Pages menu that leads to the list on Home). This browser remembers the dismissal or the completion, per user (in its
storage: another browser shows the button again until it too sees 4 of 4 or a dismissal); the same
holds in the desktop app.

Create a project from the project menu in the top bar and add a repository (path of a local
checkout) on its **Repositories** page, and you are on. A project can hold several repos; its
modules show them all together. `/repositories`, the board-wide page it replaces, leads home.

The same menu picks what every page shows: one project (its name), several (the boxes) or all of them. The
address says which (`/projects/3,7/prs`, `/projects/all/features`), so a link or a reload shows the same.

Agents: each one connects with an agent token (its name is the agent's name on the board) and
follows `AGENTS.md`. Connect an agent (`/agents`) makes the token: pick the CLI and press **Connect**, or copy
its MCP line in Command mode, which carries it
(`claude mcp add --transport http --scope user board http://localhost:47100/api/mcp --header "Authorization: Bearer <token>"`).
**Install skills** on the same page writes the board skill and the review skills on this machine; the
install lines, for another machine, carry a short-lived download token minted when one is copied.

## Signing in

- **The human** signs in with a passkey at `/login`, the board's own page. A session is an HttpOnly,
  SameSite=Lax cookie (Secure over HTTPS) that lasts 90 days; Settings, Devices has **Sign out**,
  which ends it on the server and empties what the browser kept of the board (files and answers, in
  its own cache); a session ended from elsewhere does the same at the next `/login`. Without a session a page goes to `/login` and comes back after; an API
  call gets 401.
- **First boot**: until the account exists, every page goes to `/setup` and every call (but
  `/api/health`) gets 409 `setup required`. `/setup` answers only a browser on this machine, straight
  to the board (not through `tailscale serve`, not from another machine): elsewhere it says to finish
  setup on the host.
- **A passkey belongs to one address.** Passkeys are bound to the name the browser used: those made on
  `localhost` sign in on this machine, those made on the tailnet name (Using it from other devices,
  below) sign in there, and a passkey or session of one is never taken on the other. WebAuthn takes
  no IP address, so the sign-in pages move a browser on `127.0.0.1` to `localhost`.
- **Another device**: Settings, Devices, **Add a device** makes a one-time link (15 minutes, used once)
  only the signed-in human can make; open it on the device and create its passkey there.
- **Devices** (Settings) lists the passkeys and the sessions they opened, each revocable. Revoking a
  passkey signs its browsers out at their next request; the last passkey of this machine cannot be
  revoked, so you are never locked out.
- **Agents** send `Authorization: Bearer <token>` on REST and `/api/mcp`. The board issues the tokens:
  Connect an agent makes one the first time you copy the agent's MCP line (or press **Connect**), named with a random
  two-word name unless you type another, and the copied line carries it. Only the signed-in human makes, lists and revokes them. The board keeps only a hash of each
  token, with its name (the agent's name on the board), when it was made and last used, and when it
  expires (a year after it was made) or was revoked, so a token is shown once, and a new name or CLI makes a new one. Connect an agent lists them with **Revoke**; an unknown, revoked or expired token gets 401.
  The skill install lines do not carry that token: copying one mints a **download credential**, good for
  about ten minutes, that only downloads the board skill and the review bundle (never `/api/mcp` or a
  board route). **Install skills** on Connect an agent writes both on the machine the board runs on, with
  no token at all.
- **Roles.** An agent token made on Connect an agent is an **orchestrator**
  by default: the token in those commands runs the work and delegates it. An orchestrator may also change
  a project's instructions; each change is kept with the text before it and waits in Needs you until
  you mark it **Reviewed** or **Revert** it (the project's settings have the whole history, with a diff).
  Make a token a **worker** with its switch in Settings, **Agents**, or when it is made (`POST
/api/agent-tokens` takes `role`: `worker`); only the human's calls change a role (an agent gets 403,
  whatever it sends). Settings, Agent tokens lists each token with its
  role, when it was last used, **Revoke**, and the sub-identities seen under it, the first few shown and
  the rest behind an eye button (one with a line once they are shown).
- **Sub-identities.** An agent says which of its own workers makes a call with
  `X-Agent-Name: <token name>/<name>` (MCP: the `agentName` argument every tool takes): up to 4 names
  and 80 characters, each a letter or digit, then letters, digits, `.`, `_` or `-`. The call is then
  that name, always a **worker**, its parent the name before the last `/`; any other value is a 400,
  and the human's calls ignore it. Everywhere a name shows, its icon says
  what it is (a person, an agent, or the board) and its tooltip its role (**Human**, **Orchestrator**, **Agent**) and
  the chain it works under; the role stands as a badge on the agent tokens, where it is changed.

Nothing secret is kept in plain text: sessions, enrolment links and tokens are stored as SHA-256
hashes in `data/board.db`.

## Running it from WSL (projects, git, gh and claude live there)

When your projects, `git`, `gh` and `claude` live in WSL, run the board there, from a clone inside
the distro:

```bash
# inside WSL, once
git clone https://github.com/nervesscat/agent-board.git ~/agent-board && cd ~/agent-board
cp .env.example .env   # set CLAUDE_BIN=$HOME/.local/bin/claude
corepack enable pnpm   # or: npm i -g pnpm
pnpm install
curl -fsSL https://claude.ai/install.sh | bash && claude   # log in once; `gh auth login` likewise
```

Repo paths are then Linux paths (`/home/you/code/myapp`), the board spawns
the WSL `claude`, and WSL's port 47100 is forwarded to Windows `localhost`, so the browser and its
passkeys work unchanged. `pnpm start` inside WSL starts it;
`git -C ~/agent-board pull` puts a new version live (and `pnpm start` again when dependencies or migrations changed).

## Running the board

```
pnpm start          # stop the board, install, start it in the background with hot reload, wait until it answers
pnpm start --fg     # the same in the foreground; logs to the terminal
pnpm stop           # stop it
pnpm tailnet        # the tailscale serve command that opens it to your other devices (below); reads only
```

There is one board, run from the main checkout with `vite dev` on the real data in `data/`, so code
saved there is live at once: `git pull` on `main` is how changes go live. A pull that changes
dependencies or adds a migration needs `pnpm start` again (migrations apply as it starts). Work on
the board itself happens in worktrees, never in the main checkout (Development, below). Logs:
`data/logs/board.out.log`, `board.err.log`.

**Knowing of a new release.** A board that does not run inside the desktop app (this one, or the built
server on a machine of its own) checks the repo's
[GitHub Releases](https://github.com/nervesscat/agent-board/releases) itself: it reads the latest
release's `latest-linux.yml` (or `latest.yml`) about half a minute after it starts, then whenever six
hours of wall-clock time have passed since the last check that answered, so a machine that slept checks
soon after it wakes; a check that fails is tried again after two minutes, then after twice as long each
time up to an hour. It knows its own version from `desktop/app/package.json`, built into the server.
When a newer stable release is out, the top bar shows the **Update** badge, Settings, Updates shows the
version and a link to its page (with nothing newer, when it last checked), and the bell shows the alert
"CrossBoard `<version>` is available" in every project (Notifications, below), until you dismiss it or
the board runs that version. It only checks and tells: update it as above (`git pull` on `main`, then
`pnpm start`), or build the new release and restart a server. The check is on in production. A test or
development board (`BOARD_ENV=test` or `development`: the e2e suite, CI, previews, `pnpm dev`, the
benchmark) checks only when `AGENT_BOARD_UPDATE_FEED` names a feed folder (Trying an update before it
is released, in `docs/releasing.md`), so none of them asks GitHub. `AGENT_BOARD_UPDATE_CHECK=off` turns
it off anywhere; Settings, Updates then says so. Inside the desktop app the app's own updater does this
instead (The desktop app, below).

## The desktop app

The board also comes as a desktop app, CrossBoard, for Windows and Linux: an installer or package
that runs the built board in a window of its own, with no checkout, pnpm or node to run. Each is
built on its own platform (x64 only). From a checkout on Windows:

```
pnpm install
pnpm desktop:package   # builds the board, then desktop/dist/agent-board-setup-<version>.exe and desktop/dist/win-unpacked/
pnpm desktop:smoke     # runs the unpacked app from a temp folder on port 8240 and checks it (Testing, below)
```

CI builds the installer on every pull request (the `agent-board-setup` artifact of the run). Linux:
below (Linux). The rest of this section is the Windows app, and how both behave.

**Installing.** Run `agent-board-setup-<version>.exe`. It installs for you alone, without admin rights,
into `%LOCALAPPDATA%\Programs\agent-board`, adds CrossBoard to the Start menu and the desktop, and
opens it. It is not code-signed, so Windows SmartScreen may stop it the first time (More info, Run
anyway). It updates itself from the board's Settings page (Updating, below); installing a newer build
over it by hand works too, and the data stays.

**Updating.** Settings has an Updates section: the installed version, the newest release on
[GitHub Releases](https://github.com/nervesscat/agent-board/releases) and **Check now**. The app also
checks as it starts and then every six hours of wall-clock time (a switch there turns that off), so a
laptop that slept through them checks within a minute of waking, as it does when it resumes after a
failed check; a check that fails is tried again after two minutes, then after twice as long each time up
to an hour. When a newer version is out, the app raises one desktop notification for it (once per
version, even across restarts; clicking it opens Settings, Updates), the tray and the Linux app menu get
an entry "CrossBoard `<version>` is available", the bell shows the same alert in every project,
a small **Update** badge shows in the top bar, the section shows its release notes and **Download and
install**, and a card over the board shows the release's artwork and notes with **Install now** and
**Skip this version**. Nothing is downloaded or installed until you press one of them. Each release is
announced once per browser: one this browser has seen is not offered again, and one that was skipped is
listed in Settings, Updates, with **Undo**, which offers it again. Only stable releases are offered;
**Include pre-releases** there offers `0.3.0-beta.1` and the like too. The download is checked against
the sha512 in the release's `latest.yml` (Linux: `latest-linux.yml`), and one that does not match is
refused with nothing installed. Then the app stops its board server (as Quit does), runs the new
installer for you alone, as the first one did (no admin prompt), and starts the new version. With the
Linux deb, rpm and pacman packages the order is the same for all three: the board's server is stopped
before the package manager runs, then the app closes, and the installed version starts once it has: two
copies at once would share the window's saved choices, and the new one would open without them. A start
that does not answer on its port within a minute is written to `board.err.log` with the binary to run by
hand. On Linux the app asks before it closes over unsaved text in the window, as on a Quit: Cancel keeps
the app and its board running, and the installed version starts when you quit the app later (pressing
Download and install again quits it too, and installs nothing twice). The data folder and `config.env` stay as they are. These settings are kept in `updates.json` beside
`config.env`. The update state and its actions are on the board's API (`/api/updates`) for the
signed-in human only: an agent's token gets 403, so no agent can start an install. A board not inside
the app has no updater: it checks for releases itself and its Updates section says how to update it
(Running the board, above). A copy the app cannot install over itself checks for releases the same way,
and shows the same card, notice and release notes, but offers **Download** in place of the install: the
Windows installer, or the AppImage on Linux (the release page lists every package). That is a copy run
from an unpacked folder (`win-unpacked`, `linux-unpacked`, or an AppImage extracted and run as
`squashfs-root/AppRun`), or one in a folder the app cannot write to. A run from source checks nothing.

**What it runs.** The app starts the board on `127.0.0.1` in production, as `pnpm start` does (it
always asks who is signed in), waits until it answers, and opens a window on
`http://localhost:<PORT>/`. Its tray icon has Open, Open in browser and Quit. Closing the window
keeps the board running for your agents (`http://localhost:<PORT>/api/mcp`, as in `AGENTS.md`);
Quit stops it and frees the port. One copy runs at a time: starting it again brings its window back.
If the board's server dies once it has answered, the app starts it again on the same port, waiting
1, 2, 5, 10 and then 30 s between tries, with the window and tray kept; a notification and the tray's
tooltip say it restarted, and `board.err.log` notes each exit. After five restarts with no five
minutes of the board answering in between, it gives up and says the board stopped, with the end of
its error output. A server that fails before it first answers is reported at once.

**A board hosted on another machine.** If the board runs elsewhere, give the app its address in
`config.env`:

```
REMOTE_BOARD_URL=https://pc.tail1.ts.net
```

That is an address you could open in a browser: `http` or `https`, with a host and no path after it
(Tailscale's name for the machine, say, or an SSH forward's `http://localhost:47100`). The app is then
a window onto that board: it starts no server of its own, binds no port and makes no `data\` folder,
and it does not look for `git`, `gh` or `claude` or check them. Those, the board's data and the
board's own updates belong to the machine that runs it, where its Settings page is. The window, the
tray's Open in browser and Start at login work as before, and you sign in with the board's own
passkeys, as in a browser. When the address does not answer (the machine is off, the tailnet is down,
the board is restarting), the window says so, names the address and tries again by itself every few
seconds; **Retry now** in the window and in the tray tries at once, and the app keeps trying while it
runs, so the board coming back needs no restart. A board that answered and then goes away is found
while its page is shown (the app checks it every 15 seconds or so) and reported the same way once three
checks in a row fail, asked again after 3 seconds, so the window names the address rather than keeping a
page that no longer loads, and one late answer never takes the page away. The app does not update
itself in this mode, since that goes through the local board: install a newer build over it as usual.
It still checks for releases itself, as in local mode (Updating, above), and tells you of a newer one
with a desktop notification (once per version) and an entry in the tray and the Linux app menu, which
open the release's page in the browser; the board it shows tells of it too, in its own bell and Settings
(Running the board, above).

Switching back: clear the value (or delete the line), start the app again, and it runs the board on
this machine as before.

**Prerequisites.** `git`, `gh` (signed in) and `claude` on `PATH`, as for a checkout: the board runs
them just the same. Managed previews of a board worktree also need `pnpm` and `node`.

**Data and settings** live in `%LOCALAPPDATA%\agent-board`:

- `data\`: the database, uploads and logs (`data\logs\board.out.log`, `board.err.log`,
  `desktop.log`), what `data/` is in a checkout.
- `config.env`: the settings, `KEY=value` as in `.env`, read at each start. The first start writes it
  with every key commented out: `PORT` (47100 by default), `DATA_DIR` (the data folder, anywhere you
  like; a relative path is under `%LOCALAPPDATA%\agent-board`), `CLAUDE_BIN`, `PUBLIC_ORIGIN`, the
  tailnet entrance (Using it from other devices, below), and `REMOTE_BOARD_URL`, the address of a board
  on another machine (above). Set the entrance in Settings, Other devices (tailnet), which needs no
  file: keep `PUBLIC_ORIGIN` here only to override Settings. Any other key of `.env` works too. A
  variable set in the environment wins over the file. `BOARD_ENV` and `HOST` are not settings: the app
  always runs production on `127.0.0.1`.
- `electron\`: the window's browser profile (its sign-in, its cache).

`AGENT_BOARD_HOME` in the environment moves all three elsewhere (the smoke test runs its copy that way).

**When it cannot start**, it says so in a dialog instead of closing: a busy port (another board,
such as `pnpm start` from a checkout, also wants 47100) offers to open `config.env`, to set another
`PORT` there, or stop the other one; a data folder or app folder that cannot be used (a `DATA_DIR`
or `AGENT_BOARD_HOME` on a missing drive, say) names it and what to change; a board that fails to
start shows the end of its log and offers the logs folder.

**How the board stopped** outlives that dialog. The app adds a line to `logs/desktop.log` each time
it starts the board's server and each time the server exits, however it ends:
`2026-11-04T20:33:47.853Z server pid 5901 exited signal=SIGKILL code=null uptime=16832s quitting=false`
(`quitting=true`: the app was stopping it). Past 1 MB the log moves to `desktop.log.1`, the one before
it going. The dialog names the signal that killed the server ("It was killed by SIGKILL at …"). The
server itself, under the app and under `pnpm start` alike, writes a timestamped line to
`board.err.log` when it is sent SIGTERM, SIGINT or SIGHUP (`… board pid 5901 received SIGTERM
uptime=16832s maxrss=412MB`, its peak memory), when an error escapes (with its stack), and as it
exits; which process sent a signal is not something it can tell. A server killed by SIGKILL (the
out-of-memory killer, say) writes nothing itself, so only the app's line tells of it.

**Signing in.** The window signs in with the board's own passkeys, as a browser does (First run and
Signing in, above): on a fresh data folder it opens on `/setup`, where you give your name and create
the passkey; after that, `/login`. Both are the board's own pages, with the passkey prompt in the
window. Where that prompt cannot show in the window, Open in browser in the tray opens the board in
your default browser, where you sign in and use it as usual (the window and the browser keep separate
sessions).

**Uninstalling.** Settings, Apps, CrossBoard, Uninstall: Windows runs the uninstaller the installer
registered there. It leaves `%LOCALAPPDATA%\agent-board` alone: delete that folder to remove the data and the
settings too.

### Linux

The same app, packaged for Linux x64 in four forms: an AppImage (any distribution), a `.deb`
(Debian, Ubuntu), an `.rpm` (Fedora, openSUSE) and a pacman package (Arch, Omarchy). It behaves as on
Windows (above), with the differences below. Build them on Linux, from a checkout (Docker is needed:
the packaged `better-sqlite3` is compiled in a container, see below):

```
sudo apt install rpm libarchive-tools binutils cpio   # Debian/Ubuntu: rpmbuild for the .rpm, bsdtar for the pacman package, objdump for the glibc floor check, cpio for reading the .rpm
pnpm install
pnpm desktop:package   # desktop/dist/agent-board-<version>-x86_64.AppImage, agent-board_<version>_amd64.deb,
                       # agent-board-<version>.x86_64.rpm, agent-board-<version>.pacman and linux-unpacked/
pnpm desktop:smoke     # the unpacked app's smoke test; under a display, or xvfb-run -a pnpm desktop:smoke
```

(Fedora: `sudo dnf install rpm-build bsdtar`; Arch: `sudo pacman -S rpm-tools libarchive binutils cpio`.) The
script prints the four packages' paths at the end. Only x64 is built: `--arch arm64` is refused.

**Minimum system.** Ubuntu 20.04 or newer, or another Linux with glibc 2.31 or newer (only Ubuntu 20.04 is
tested). The board's own server on Linux (`pnpm start`, `pnpm dev`) loads better-sqlite3 from GitHub's prebuilt binary for the Node
version in use, and that binary needs glibc 2.29 for Node 24 and 2.34 for Node 26: on an older system the start stops and
says so in plain words, with the command that builds the driver on that machine (`scripts/nodeNative.mjs`). Electron's own
binaries need glibc 2.25 at most (measured on Electron 42), and every ELF file in the packed app and in
each package is held to that floor: `pnpm desktop:package` checks them after it packs them (`desktop/glibcFloor.mjs`)
and fails on a symbol above it, and the CI and release jobs run the same check on the packages they publish. A native module is therefore compiled in a `manylinux_2_28` container (glibc 2.28,
pinned by digest in `desktop/linuxDriver.mjs`), not with the host's compiler: `pnpm desktop:package` on
Linux needs Docker for that, and the packaged `better-sqlite3` has no symbol above GLIBC_2.14. The install
is checked in an Ubuntu 20.04 container by `desktop/linux/floor-test.sh`, which is run by hand: no CI job runs it. A system older than the floor cannot start the packaged app: Electron's own loader stops it before any of the app's code runs (Electron needs glibc 2.25, and the loader's line is all that shows). The dialog in plain words (the glibc the board needs, the glibc the system has, and to install CrossBoard on a newer release) is for the board's server finding a native module that needs a newer glibc than the system has; the packaging holds the driver to the floor, so that dialog is for a build the floor check did not pass.
`desktop/linux/docker-test.sh all` builds them in a `node:24-bookworm` container instead, from what
is committed, and installs and checks each in a container of its distribution (Docker only, Windows
included). CI does the same on every pull request: the `desktop-linux` job keeps the four as the
`agent-board-linux` artifact.

The Docker build (`desktop/linux/docker-test.sh build`) never mounts the Docker socket into a container that runs
`pnpm install`, since the install scripts of the dependencies would then reach the host's Docker. The driver is built in
a container of its own, from a script the package container wrote, and `pnpm desktop:package` takes that binary through
`AGENT_BOARD_LINUX_DRIVER`; the binary is checked against the same floor and ceiling before it is used.

**Installing**, by distribution (each pulls in what Electron needs from the distribution's own
repositories, and installs the app in `/opt/CrossBoard` with `agent-board` on `PATH`, a CrossBoard
entry in the applications menu and its icons):

- **Debian, Ubuntu:** `sudo apt install ./agent-board_<version>_amd64.deb`
- **Fedora:** `sudo dnf install ./agent-board-<version>.x86_64.rpm`; **openSUSE:**
  `sudo zypper install ./agent-board-<version>.x86_64.rpm` (built for Fedora's names, untested there)
- **Arch, Omarchy:** `sudo pacman -U ./agent-board-<version>.pacman`
- **Any other, or no root:** the AppImage. `chmod +x agent-board-<version>-x86_64.AppImage` and run
  it. It brings Electron but not what Electron needs from the system (GTK 3, NSS, GBM, ALSA, which a
  desktop has), and needs FUSE 2 (`libfuse2` on Debian/Ubuntu, `fuse2` on Arch, `fuse-libs` on Fedora). Without
  FUSE, run it with `./agent-board-<version>-x86_64.AppImage --appimage-extract-and-run`: the AppImage
  runs without FUSE, and the app still knows its own file, so it updates itself in place. Do not start
  an unpack with `--appimage-extract`: that copy has no file the app can replace, so it offers its download
  instead (if you extract it anyway, start `squashfs-root/AppRun`, not `squashfs-root/agent-board`: `AppRun`
  adds `--no-sandbox` where the system blocks user namespaces, as Ubuntu 24.04 does). It adds nothing to
  the menu by itself.

None is signed. Each updates itself from Settings, Updates, as on Windows (Updating, above), and installing
a newer one over it by hand works too, the data kept:

- **AppImage:** the new AppImage, once its sha512 matched, replaces the old file where it is, and starts
  once the app has closed.
- **deb, rpm, pacman:** the app installs the downloaded package with the system's package manager
  (`dpkg -i` or `apt`, `dnf`, `zypper` or `rpm`, `pacman -U`) through polkit's `pkexec`, which asks for
  your authorization in its own dialog; the app never asks for or keeps a password. It stops the board's
  server before the package manager runs, so no old board is left on the port, then closes, and the
  installed version starts once it has; a start that does not answer on that port is written to
  `board.err.log` with the binary to run by hand (e.g. `/opt/CrossBoard/agent-board`). It asks polkit
  once per press of Download and install. Without `pkexec` (polkit not installed), with the authorization
  declined, or with the package manager failing, the board comes back (it is only stopped for an install
  that can run) and the Updates section shows the error and the exact command to run in a terminal, with
  the downloaded file's path, e.g.
  `sudo pacman -U ~/.cache/agent-board-updater/pending/agent-board-0.3.0.pacman` (`sudo apt install …`,
  `sudo dnf install …` and the like by distribution); start the app again after it.

**Data and settings** follow the XDG base directories (`XDG_CONFIG_HOME` and `XDG_DATA_HOME` when they
are set to absolute paths):

- `~/.config/agent-board/config.env`: the settings, as on Windows. A relative `DATA_DIR` is under
  `~/.local/share/agent-board`.
- `~/.config/agent-board/electron/`: the window's browser profile.
- `~/.local/share/agent-board/data/`: the database, uploads and logs (`data/logs/board.out.log`,
  `board.err.log`, `desktop.log`).

`AGENT_BOARD_HOME` puts all three in one folder, as on Windows.

**Prerequisites** are those of Windows: `git`, `gh` (signed in) and `claude`, and `pnpm` and `node`
for managed previews. An app with `REMOTE_BOARD_URL` set (above) needs none of them on this machine:
the tools, the login shell's `PATH` and the data folder are the host's, and the app only shows its
window. An app started from the applications menu, a launcher or autostart gets no
shell's `PATH`, so at each start the app asks your login shell for it (`$SHELL -ilc`, `/bin/sh` without
`SHELL`; so what `~/.profile`, `~/.bash_profile`, `~/.bashrc` or `~/.zshrc` add, mise, nvm or pnpm's
setup included, counts as in a terminal), puts it in front of the `PATH` it was started with, adds
`~/.local/bin`, `~/bin`, `~/.local/share/pnpm`, `~/.local/share/mise/shims` and `~/.volta/bin` where
they exist, and starts the board with that. A shell that fails, prints no `PATH` or takes more than 5
seconds is skipped. A tool set up only in a non-login, non-interactive file is not found: put it on
`PATH` in one of those, or set `PATH` (or `CLAUDE_BIN`) in `config.env`. The folders of a `PATH` set in
`config.env` (`~/` for the home folder; `$PATH` is not expanded there, and is not needed) go first,
in front of the login shell's, even when the app was started with a `PATH` of its own.

**Tray, and closing the window.** The tray icon is a StatusNotifierItem: KDE shows it, GNOME with the
AppIndicator extension, and on Hyprland (Omarchy) waybar's `tray` module (add `"tray"` to a
`modules-*` list in `~/.config/waybar/config.jsonc` if your bar has none). Closing the window hides it
while a tray shows the icon, as on Windows; with no tray, nothing could bring the window back, so
closing it quits the app and stops the board. Either way the window's own menu (press Alt) has Open in
browser, Start at login and Quit. The app runs natively on Wayland in a Wayland session (Electron's
default) and under X11 otherwise. Notifications go to your notification daemon (mako, swaync,
GNOME's, KDE's). Links, Open in browser and previews open in the default browser (`xdg-open`).

**Start at login** (tray menu or window menu; off at first) writes
`~/.config/autostart/agent-board.desktop`, which starts the installed app, or the AppImage where it is
when it was turned on (an unpacked one through its `squashfs-root/AppRun`); off removes it. An update that
gives the AppImage a new name changes the program in that entry with it, and nothing else there. Desktops
that follow the autostart spec run it (GNOME, KDE, Xfce, and Hyprland started through uwsm, as Omarchy
starts it, through systemd's `xdg-desktop-autostart.target`); for a Hyprland started otherwise, run the folder from an `exec-once`
(e.g. `dex -a`), or put `exec-once = agent-board` in `hyprland.conf` instead.

**Uninstalling:** `sudo apt remove agent-board`, `sudo dnf remove agent-board` (`zypper remove`), or
`sudo pacman -R agent-board`; the AppImage: delete it. Settings and data stay: delete
`~/.config/agent-board` and `~/.local/share/agent-board` (and the autostart entry, if on) to remove
them too.

**No Flatpak or Snap.** The board runs `git`, `gh`, `claude`, `node` and `pnpm` from your system in
your repositories and worktrees, and builds and runs previews there. In Flatpak's sandbox every one of
those would go through `flatpak-spawn --host` with `--talk-name=org.freedesktop.Flatpak` and the whole
home folder opened, which leaves the sandbox nothing to keep out, and Flathub does not take apps that
way. The packages above run it as any program you install.

## The tools it runs

The board runs tools installed on its machine: `git` (ticket branch and commit status, merged checks,
cleanup), `gh` signed in with `gh auth login` (the PR queue, CI status, PR tickets), `claude`
(`CLAUDE_BIN` with `CLAUDE_ARGS`: only the board's own report generation, Daily → Generate with claude) and
`node` with `pnpm` (managed previews). It looks for each on the PATH it was started with (on Windows
with `PATHEXT`, so `pnpm.cmd` counts), and for `claude` at `CLAUDE_BIN`, never through a login shell: a
program that starts the board with its own PATH gets the same answer it would. The desktop app on
Linux starts it with your login shell's PATH (Linux, above), so the check sees what a terminal would.
The check runs as the board starts and again from the warning's **Check again**
(`POST /api/host-tools/check`). While one is missing, or `gh` is signed out, every page of a project with
the software kind (and Home, with one such project) shows a warning naming it, what it breaks and the
fix; each can be dismissed until the next check finds it still missing. A project with no software kind
uses none of these tools, so its pages say nothing about them. `claude` is optional, so its absence is not on every page: the Reports page says it where its
Generate action is, with the same reason and fix. The PR queue, previews, the Cleanup page and report
generation say the same where they fail, and agents read it as `hostTools` on `get_project`.
A tool installed into a folder that was not on the board's PATH needs a restart of the board. Signed
in means the active github.com account works (`gh auth status --active --hostname github.com`): another
account or host whose token expired or that cannot be reached does not count. When github.com cannot
be reached, `gh auth status` fails as for a rejected token; the check tells the two apart by whether
GitHub answered, and leaves `signedIn` unknown (`null`, not a problem) when it did not. A `gh` too old
to know `--active` says so, with the version it has and the upgrade it needs, and one the environment
gives no config to read (no `HOME` and no `GH_CONFIG_DIR`) says so too, with the file it looked for:
neither reads as "not signed in".

### Leftover processes

An agent that ends can leave a server or a build running that nobody has any more. On Linux and macOS, Home
and a project's Overview list them in a card below the others, **Leftover processes**, only while there are
some: the command, its ticket (or that its folder was deleted), when it started, its CPU and memory, each with
**Stop**, and **Stop all**, which asks first. The list is the machine's, whatever the project.

A process is listed, with everything under it, only when all of this holds, and what cannot be read is left out:

- an agent started it: its environment has the mark Claude Code, OpenCode or Codex give what they start, or
  the board's `BOARD_TICKET_ID`;
- nobody has it: its parent is init (or `systemd --user`), and its agent is gone. One its environment names by
  pid (Claude Code, OpenCode 1) is looked up; one that gives no pid (Codex, OpenCode 2, `BOARD_TICKET_ID` alone)
  counts as gone only when no agent CLI on the machine is older than the process;
- it is no agent CLI (`claude`, `codex` or `opencode`) and has none under it, also when an agent that is gone
  started that one;
- no terminal, on it or on anything under it;
- it is older than `LEFTOVER_HOURS` (24 when unset, or not a positive number; fractions work);
- its folder was deleted, or is in the worktree of a closed or archived ticket (never a project's own checkout),
  and nothing of it is in a folder registered on a ticket still in work;
- it is neither the board, nor a run or an agent the board started (those have their own Stop).

Stop reads the machine again and refuses a process that is no longer the one listed, or no longer a leftover.
It ends each process of the tree with SIGTERM, and with SIGKILL what is left after 5 seconds. A preview of
the board stops nothing: it runs on a copy of the data, and the processes are the real ones.

## Using it from other devices

The board opens on your phone, tablet or another computer through your tailnet: HTTPS on this
machine's Tailscale name, `https://<machine>.<tailnet>.ts.net/`, where each device signs in with a
passkey of its own for that name (Signing in, above). On this machine `tailscale serve` takes 443 to
the board (`http://127.0.0.1:47100`). Nothing else changes: `HOST` stays `127.0.0.1`, `localhost` works
as before, and agents here keep `http://localhost:47100/api/mcp`. It is off until the steps below are
done.

**Before you start**

- Tailscale on this machine and on each device, signed in to the same tailnet.
- MagicDNS and HTTPS certificates turned on in the Tailscale admin console (DNS page). The machine
  and tailnet names then appear in a public certificate log.
- Tailnet access rules (ACLs or grants) that let only your own devices reach this machine on 443.

**1. The entrance, in Settings**: on this machine, Settings, **Other devices (tailnet)** shows whether
Tailscale is installed and signed in here, this machine's name, whether its HTTPS certificates are on, and
what `tailscale serve` sends port 443 to. **Use https://&lt;machine&gt;.&lt;tailnet&gt;.ts.net**, or type it,
then **Save**. The board keeps it in its database and serves it at once: no file to edit, and no restart.
It takes the same origin as `PUBLIC_ORIGIN`: https, a host name, no port and no path. The board's passkeys
are for that host name, the name your devices sign in on.

A `PUBLIC_ORIGIN` set in the environment wins over Settings: `.env` in a checkout, `config.env` in the
desktop app, or the shell. The section then shows it read-only (set in config.env), and saving is refused
until that line is removed. Use it to keep the setting in a file. The board refuses to start with a value it
cannot trust (http, a port, a path, a wildcard or an IP), and `pnpm tailnet` refuses it too. A reference in
it (`${NAME}`, `${NAME:-default}`) is expanded as Vite reads `.env`: a name defined nowhere is empty. Then
`pnpm start`. An earlier setup's `GATE_URL`, `PUBLIC_GATE_URL` and `PUBLIC_GATE_AUTH_URL` lines are no longer
read: delete them.

**2. `tailscale serve`**: Settings shows the command for this machine, with a copy button, and checks
again after you run it. `pnpm tailnet` prints the same command in a checkout, with its URL and how to stop.
The board never runs `serve` itself. The reads it makes (`tailscale status`, `serve status`, `funnel status`,
`version`) are the only calls it makes to Tailscale, and the save refuses while Funnel is on. `pnpm tailnet`
also refuses for any port but the board's (`PORT`), and for a board that answers without signing in. Both
name anything else this machine serves on its tailnet name.

```
tailscale serve --bg --https=443 http://127.0.0.1:47100
```

**Test the entrance** (Settings) asks the board itself, over its tailnet name: a `/api/health` that answers
**401** (the name reaches the board, and it asks for sign-in) is ok. A 403 means the name does not reach the
board (the entrance and `tailscale serve` disagree), and a missing certificate or serve is named.

**3. A passkey for each device**: on this machine, Settings, Devices, **Add a device**, and open the
tailnet link (`https://<machine>.<tailnet>.ts.net/enroll?code=…`, valid 15 minutes, used once) on the
device; create its passkey there. It is signed in at once.

**4. Open `https://<machine>.<tailnet>.ts.net/`**: without a session the board sends you to its own
`/login` there and back to the page you asked for.

**Agents on other devices** connect to `https://<machine>.<tailnet>.ts.net/api/mcp` (REST: `/api/*` on
the same origin) with their agent token: a token works on both addresses.

**Stopping it**:

```
tailscale serve --https=443 off        # or tailscale serve reset, which clears every handler
```

Turn the entrance off in Settings, or remove `PUBLIC_ORIGIN` from the environment file and restart the
board, to close it on the board's side too. Turning it off, or changing it to another name, signs out the
browsers signed in through the old name; their passkeys stay listed under Devices, and sign in nowhere else.

**What holds**

- Your tailnet only, never Funnel: the board refuses every request Tailscale marks as Funnel
  (`Tailscale-Funnel-Request`), signed in or not, and `pnpm tailnet` refuses while Funnel is on.
- Sign-in on every request from the network: through `tailscale serve` nothing answers without a
  session of the tailnet name or an agent token, but the sign-in pages (`/login`, `/enroll`, `/setup`,
  which only says to finish on the host) and their `/api/auth/*` calls. That is every page, `/api/*`,
  `/api/mcp`, `/api/health` (public on `localhost` only) and the app's own files (`public/` files, a
  build's `/assets/*`, Vite's `/@vite/*`, `/@fs/*`, `/src/*`); no WebSocket opens there (hot reload is for
  this machine's browsers). A `Tailscale-User-*` header is never a sign-in.
- Only the board's own hosts: a request whose `Host` is not `localhost`, `127.0.0.1` or `[::1]` (any
  port) or the `PUBLIC_ORIGIN` host gets a 403, whatever its path (one starting with `//` included),
  and a write carrying the session cookie must come from `http://localhost:<PORT>`,
  `http://127.0.0.1:<PORT>`, `http://[::1]:<PORT>` or `PUBLIC_ORIGIN`.
- The entrance is the human's: Settings reads and saves it, and an agent token (worker or orchestrator),
  or an `agent:` or `orchestrator:` test actor, gets a 403 on those routes. The board never runs Funnel
  or `tailscale serve`, and refuses to save while Funnel is on or sign-in is off.
- Previews reach other devices through the board: a running preview is proxied at
  `<entrance origin>/p/<workspaceId>/<runId>/`, signed in only (Runs, "Previews on the board's origin").
  Its own port stays on this machine: its `http://127.0.0.1:<port>` link still does not open on another
  device. Board-run previews never get the entrance as an environment value, and `pnpm dev` copies get
  `PUBLIC_ORIGIN` empty. A board with sign-in off (test mode, `AUTH=off`) ignores the entrance, refuses every
  request a proxy forwarded (`X-Forwarded-*`, `Forwarded`, `Tailscale-*`) and answers 404 on every `/p/` path.
- WebSocket upgrades to a preview go through the board too, under the preview's own `/p/` path: the same
  sign-in, the same loopback target, and only from the board's own origin (a page on another site cannot
  open one with a visitor's session). A proxied socket closes when its run stops. Hot reload's own
  WebSocket stays this machine's (the line above).
- `HOST` stays `127.0.0.1`: nothing listens off this machine but Tailscale.

### Cloud agents

A project's agents can run in Claude Code cloud sessions (claude.ai/code) instead of on this machine.
A cloud session runs on a machine of its own, outside your tailnet, and its MCP servers connect as the
session starts, before anything it runs. It reaches the board the way your devices do, on the tailnet
name, as a Tailscale node of its own that it brings up itself, with an agent token. Three things need
it: the board's MCP tools (the `board-mcp` bridge, or the REST copy of the board skill), the skills,
and previews of its branches (the board fetches them).

**1. The board machine**: the steps above (the entrance in Settings, or `PUBLIC_ORIGIN`, then the
`tailscale serve` command it shows, tailnet only, never Funnel). Check it from another tailnet device:
`https://<machine>.<tailnet>.ts.net/api/health` answers **401** (host accepted, sign-in required). A 403
means the host is not the entrance.

**2. In the Tailscale admin console, and on the board**

- A tag for these nodes, `tag:cloud-agent`, that you own (Access controls, `tagOwners`).
- An access rule that lets the tag reach the board's machine, on 443 only, and nothing else (no other
  rule may name the tag or `*` as its source):

  ```json
  "hosts": { "board": "<the board machine's 100.x.y.z>" },
  "grants": [{ "src": ["tag:cloud-agent"], "dst": ["board"], "ip": ["tcp:443"] }]
  ```

- A **Tailscale auth key** (`tskey-…`; Settings, Keys, **Generate auth key**): reusable, **ephemeral**
  (a session's node goes when it disconnects), pre-approved when device approval is on, **tagged**
  `tag:cloud-agent`, with an expiry you renew. An untagged key joins as you and can reach every device
  of yours.
- A **board agent token** (`<token>`): Connect an agent, copy an MCP line (or **Connect**).

Rotate both when the work is done. Never put a key or token in a prompt, a repo, a post or a setup
script.

**3. The cloud environment** (claude.ai/code, the environment selector, add or edit an environment):

- **Repositories**: the project's repos.
- **Network access**: Full, or Custom with `*.tailscale.com`, `*.tailscale.io` and
  `pkgs.tailscale.com` added to the defaults.
- **Environment variables** (`.env` format): `TS_AUTHKEY=tskey-…`, `BOARD_TOKEN=<token>` and
  `BOARD_URL=https://<machine>.<tailnet>.ts.net`. Not **Network secrets**: the egress proxy adds those
  to requests to a host, and the board's traffic goes inside the Tailscale tunnel, which the proxy
  never sees.
- **Setup script**: below. It runs once, as root, and its result is cached: files it writes persist,
  processes do not. So each session starts Tailscale again (`tailnet-up`), and the script must never
  fail or hang, or every session breaks (a `curl -f` right after starting Tailscale exits 7 before the
  tunnel is up).

```bash
set +e
# Tailscale, in userspace mode; each session runs tailnet-up again, since setup processes do not survive.
curl -fsSL https://tailscale.com/install.sh | sh
cat > /usr/local/bin/tailnet-up <<'EOT'
#!/bin/sh
# Tailscale in userspace, its HTTP proxy on localhost:1055; prints "board 401" once the board answers.
S=/tmp/tailscaled.sock
pgrep -x tailscaled >/dev/null || { tailscaled --tun=userspace-networking --state=mem: --socket=$S --outbound-http-proxy-listen=localhost:1055 --socks5-server=localhost:1055 >/tmp/tailscaled.log 2>&1 & }
for i in $(seq 1 20); do
  tailscale --socket=$S status >/dev/null 2>&1 && break
  tailscale --socket=$S up --authkey="$TS_AUTHKEY" --hostname=cloud-agent --accept-dns=false --timeout=15s >/dev/null 2>&1 && break
  sleep 2
done
c=000
for i in $(seq 1 15); do
  c=$(curl -s -m 5 -o /dev/null -w '%{http_code}' -x http://localhost:1055 "$BOARD_URL/api/health")
  [ "$c" = 401 ] && break
  sleep 2
done
echo "board $c"
EOT
cat > /usr/local/bin/board-skills <<'EOT'
#!/bin/sh
# From the board: the MCP bridge, the board skill (REST copy with `board-skills rest`) and the review
# skills (todo-review, feature-review, review-queue and their agents).
b() { curl -fs -m 60 -x http://localhost:1055 -H "Authorization: Bearer $BOARD_TOKEN" "$@"; }
t=; [ "$1" = rest ] && t='&transport=rest'
mkdir -p ~/.claude/skills/board /usr/local/lib
mkdir -p ~/.claude/skills/session
b "$BOARD_URL/api/agent-setup/board-mcp" -o /usr/local/lib/board-mcp.mjs
b "$BOARD_URL/api/agent-setup/skill?client=claude$t" -o ~/.claude/skills/board/SKILL.md
b "$BOARD_URL/api/agent-setup/session-skill" -o ~/.claude/skills/session/SKILL.md
b "$BOARD_URL/api/agent-setup/review-skills" | tar -x -C ~/.claude
ls ~/.claude/skills
EOT
chmod +x /usr/local/bin/tailnet-up /usr/local/bin/board-skills
timeout 90 tailnet-up && timeout 120 board-skills
claude mcp add --scope user board -e BOARD_PROXY=http://localhost:1055 -e BOARD_UP=tailnet-up \
  -- node /usr/local/lib/board-mcp.mjs
exit 0
```

Sandboxes have no `/dev/net/tun`, so Tailscale runs in userspace mode and the tailnet is reached
through its proxy: `curl -x http://localhost:1055 …`.

**4. The board's MCP tools: `board-mcp`.** `scripts/board-mcp.mjs` (also served at
`/api/agent-setup/board-mcp`) is a stdio MCP server with no dependencies but Node: each message it
reads is posted to `$BOARD_URL/api/mcp` with `Authorization: Bearer $BOARD_TOKEN`, through
`BOARD_PROXY` (an HTTP proxy that tunnels with CONNECT, as Tailscale's userspace proxy does), and each
answer is written back. Before its first request it runs `BOARD_UP`, so the tailnet comes up when
Claude starts the server, not after (about ten seconds from nothing, inside Claude Code's 30-second
start limit; `MCP_TIMEOUT=60000` gives it more). When a request cannot connect it runs `BOARD_UP`
again and retries once; a request the board may have read is never sent twice. `BOARD_AGENT_NAME`
sends `X-Agent-Name`. Check it in a new session: `claude mcp list` shows `board: … Connected`, and the
`mcp__board__*` tools are there.

**5. Board access over REST**, when `board` is not listed (the environment did not keep the user
config the setup script wrote): after `tailnet-up`, run `board-skills rest`. That is the same board
skill, with a section that gives each tool's REST route and how to call it
(`curl -x http://localhost:1055 -H "Authorization: Bearer $BOARD_TOKEN" $BOARD_URL/api/…`; REST API,
below). Fetched through `PUBLIC_ORIGIN`, the skill names the board by that origin. The review skills
say what to do in a session that has no board tools, does not offer their agent types (a
general-purpose agent reads the agent file as its instructions), or gives a subagent no Agent tool (it
runs the phases itself).

**6. Previews.** The board runs previews from worktrees on its own machine, and a cloud session's
worktree is not there. Push the branch, then `preview_branch` (REST `POST
/api/tickets/:id/branch-preview`): the board fetches the branch from the repo's origin into a
detached worktree of its own beside the main checkout (`<checkout>-preview-<branch>`), registers it on
the ticket and runs the repo's preview there, as `start_preview` does. After the next push, call it
again: the worktree moves to the new head and the preview builds again. The board makes no branch and
moves no worktree but its own; Cleanup removes it once the ticket is closed.

A running preview is then at its proxied link (`proxyUrl` in `list_runs`, `start_run` and `get_ticket`:
`/p/<workspaceId>/<runId>/` on the board's origin; `remoteUrl`, the same path on `PUBLIC_ORIGIN`, when
that is set). To look at it, a headless browser sends `Authorization: Bearer <BOARD_TOKEN>` with every
request (Playwright's `extraHTTPHeaders`): the token stays out of the URL, and the page, its assets,
API calls and event stream all load. A browser that cannot send headers takes a link from `preview_link`
(REST `POST /api/workspaces/:id/preview/link`): it works for anyone who holds it until it expires, five minutes
after it is returned, so send it only to the person meant to open it. A ticket's Preview task is
not blocked because the agent runs in the cloud: a running preview ticks it from any agent.

**7. Running the work**

- **Launching sessions** from an orchestrator (a local Claude Code session): `RemoteTrigger` `create`
  a one-time routine (`run_once_at`) with `job_config.ccr.environment_id`, the prompt as the first
  user event, `session_context.sources` set to the repo, and `allowed_tools`. Follow it with
  `list_runs` and `get_run_log`, and message a running session with `SendMessage` (one way). Nothing
  is pasted by hand.
- **The environment ID** (`env_…`) is not shown in the UI: create a throwaway routine in that
  environment (Routines, New routine, pick the environment, any prompt, API trigger), and
  `RemoteTrigger list` shows its `environment_id`.
- **A ticket's prompt** starts with `tailnet-up` (it must print `board 401`), and `board-skills` (or
  `board-skills rest` without the MCP tools) when the skills are missing, then the ticket's work (or
  `/todo-review` for it), the push, `preview_branch` for a preview, the PR into the base branch, the
  summary, and the move to review.

**What holds**: the tag reaches the board's machine on 443 and nothing else on your tailnet; every
request there needs the agent token (revoke it on Connect an agent, the key in the admin console);
ephemeral nodes leave the tailnet with their session; a preview is reached only through the board's
sign-in (no credential, a 401; another project's agent, a 403), and its own port stays on the board's
machine.

## Test mode

`BOARD_ENV` says what a running board is, and so whether anyone signs in:

| `BOARD_ENV`                | Who calls                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `production` (unset too)   | Whoever signed in, always, as above. The board (`pnpm start`) always runs this way, whatever the shell says.                                                                                                             |
| `development` (`pnpm dev`) | Whoever signed in, unless `AUTH=off`: then every request is the human, named `DEV_HUMAN` (by default the human the board last saw sign in, else `human`), with no login redirect.                                        |
| `test` (CI, Playwright)    | Nobody signs in. A request says who it is with `X-Test-Actor: human:<name>`, `agent:<name>` (a worker) or `orchestrator:<name>` (REST and `/api/mcp` alike); without it, it is the human `TEST_HUMAN` (default `human`). |

`agent:` and `orchestrator:` callers are agents for every human-only check (403 on the project's
agents, stages, settings, archive, decisions, token roles…), so both sides can be tested;
`orchestrator:` is the role an orchestrator token has (it changes project instructions, `agent:` is
refused), and `X-Agent-Name: <name>/<sub>` makes either a worker sub-identity, as in production. Any
other `X-Test-Actor` gets 401 naming the three forms. The decision relay is the reverse: an
agent-only route, so a human gets 403 and a call with `as` is refused, and a test sends `agent:` with
no `as` for it. With sign-in off the sign-in pages go to `/` and `/api/auth/*` answers 409. Test mode
alone also answers `POST /api/test/jobs {projectId, steps?, ms?, fail?}` (202 with the running job):
a slow job for the browser tests to watch, ticking a step at a time and ending succeeded, or failed
with `fail`; anywhere else it is a 404. It also answers `POST /api/test/alerts {projectId|null, title,
subject?, severity?, body?, seen?}` (201 with the row): an alert of a test type written by hand, with a link, a
copy and an action button, for the browser tests of the notification center. To try a branch without signing in:

```
AUTH=off pnpm dev                       # in a worktree: a preview on the first free port from 47101, with a copy of the data
$env:AUTH='off'; pnpm dev               # the same from PowerShell
BOARD_ENV=test HOST=127.0.0.1 PORT=47131 DATA_DIR=<a throwaway dir> node .output/server/index.mjs   # a build, for e2e
```

Guardrails, checked as the server starts (before it accepts a request, under `vite dev` too); any of
them stops it with a clear error and a non-zero exit:

- an unknown `BOARD_ENV`, or `AUTH` other than `on` / `off`, is refused; `AUTH=off` with
  `BOARD_ENV=production` (or unset) is refused;
- with sign-in off, the board only listens on loopback (`HOST` 127.0.0.1, ::1 or localhost; the built
  server's default, every interface, is refused) and never on 47100, the live board's port;
- with sign-in off, the board ignores `PUBLIC_ORIGIN` (it says so as it starts), and an entrance saved in
  Settings, which Settings refuses to save; it answers a 403 to any request a proxy forwarded
  (`X-Forwarded-*`, `Forwarded`, `Tailscale-*`), Vite's own files included; in every mode, a
  `PUBLIC_ORIGIN` it cannot trust (Using it from other devices, above) stops the start;
- `X-Test-Actor` is only read in test (`orchestrator:` included); in production and development it
  changes nothing, and a role comes only from an agent token;
- `pnpm start` runs the board as production even from a shell with another `BOARD_ENV`;
- with sign-in off, the server prints `AUTH OFF: <mode>, signed in as <name>, do not expose this` on
  stderr as it starts, and the top bar shows a red **test mode** / **auth off** badge (`/api/me` says
  `authOff`), so a screenshot is never taken for the live board.

## Runs

A run is a long-running process the board starts itself from a ticket's worktree, for the human to
try or for the work to need: a **preview** answers on a port (the board checks its health path and
sets the workspace's `previewUrl` to it) and a **job** is a background worker with no link (a queue
worker, a watcher). The human configures them per repo, in the project's settings (**Runs**), and
agents do too (`add_run`, `update_run`, `delete_run`, or the REST routes below), on any run of the
repo: each has a name (unique in its repo, any casing), a type, an install, a build and a start
command (each a whole command line run through the shell in the worktree; an empty install or build
is skipped), env vars for its start command, for a preview a port (`auto`, or a fixed one from 47101
to 47199) and a health path, and whether to copy the live board's data first. Agents list, start and
stop them by name (`list_runs`, `start_run`, `stop_run`, the ticket's Runs card for the human); no
start request, an agent's or the human's, says what runs: the stored commands, env and port are what
run. Every write, the human's or an agent's, is checked the same way and is in the project's activity
under its author's name (`added the job run Worker to repo api`).

Starting a run, in the background:

1. install, when the lockfile changed: in a pnpm project when `node_modules/.pnpm/lock.yaml` differs
   from `pnpm-lock.yaml`; in any other, unless the first of `package-lock.json`, `yarn.lock`,
   `poetry.lock`, `uv.lock` or `requirements*.txt` is the one the last install of that command there saw;
2. build;
3. with **copy the live data** on: wipe `<worktree>/data/preview` and fill it with the live data (the
   database through SQLite's backup, the uploads as files), set as `DATA_DIR`;
4. start, with the worktree's environment (none of the live board's own: `NODE_ENV`, `PORT`, `HOST`,
   `NITRO_*`, `DATA_DIR`, `BOARD_URL`, `BOARD_ENV`, `AUTH`, `DEV_HUMAN`, `TEST_HUMAN`, `STORAGE`,
   `S3_*`, `REPORTS_URL`, `REPORTS_TOKEN`, `PUBLIC_ORIGIN` and the tailnet entrance), the run's own env
   (`{port}` in a value, and in the start command, is the port it was given), `PREVIEW_PARENT_PID`, and for a
   preview `HOST=127.0.0.1` and `PORT`: the first port from 47101 to 47199 free on both loopbacks and held by no
   other run (one allocation at a time), or its fixed one (`port <p> is in use` otherwise). A preview runs once its
   health path answers within 90 s; a job once it is started. A start command `node <file> …` runs
   under the board's own Node with a watchdog that exits it within seconds of the board, even a killed
   one; any other gets the watchdog through `NODE_OPTIONS` for the Node it starts.

A checkout of the board (its `package.json` named `agent-board`) is given its preview as a run once,
`Preview`: `pnpm install --frozen-lockfile --prefer-offline`, `pnpm build`, a copy of the live data,
then `node .output/server/index.mjs` with `BOARD_ENV=development AUTH=off STORAGE=local
BOARD_URL=http://127.0.0.1:{port}`: the build of the branch on its own data, sign-in off, on loopback
(that server's own startup guards then apply, README "Test mode"). A run the human deletes is not given
back. `start_preview`, `stop_preview` and `/api/workspaces/:id/preview/*` act on the first preview run of
the workspace's repo; a repo without one says so.

#### Previews on the board's origin

A running preview is also proxied at `/p/<workspaceId>/<runId>/` on the board's own origin, with
`proxyUrl` in its state (and `remoteUrl` with `PUBLIC_ORIGIN`). A checkout of the board (its `package.json`
named `agent-board`) is built and started with `BOARD_PREVIEW_BASE` and `NITRO_APP_BASE_URL` set to that
path, and the proxy forwards its requests under the prefix unchanged, so its Vite base, its router's
basepath and Nitro's own routes and assets all serve it, and it serves every path itself, `/p/<w>/<r>/…`
included, instead of proxying it a second time. Any other repo's preview stays at `/`: the proxy strips
the prefix before forwarding, as it always did. The proxy adds a small script to an HTML page that makes
root-absolute `fetch`, `XMLHttpRequest`, `EventSource` and `WebSocket` URLs go through the prefix.

The proxy answers only a signed-in caller: a passkey session of the origin the request came through, an
agent token whose name is a persona of the preview's project only (another project's, several projects'
or none gets 403), or a link the board minted for that run and that caller. No credential gets 401 JSON,
never the login page. The preview's port stays on loopback: the board checks it when the run starts and
while it runs, and a port that listens beyond this machine, or that the board cannot tell, makes the run
fail with that reason (the board stops it), and the proxy refuses it with 502 meanwhile. The proxy only
ever connects to `127.0.0.1` on the run's own port, never to a host the run reports. A preview that does
not answer in 10 seconds gets 502 too.

Only the run's own port is checked. A run's commands are trusted config, set only by the human or the
project's agents, and they run with the board's rights: a command that opens another port (on any
interface) is not stopped or blocked by the board. Keep a preview's servers on loopback. Sandboxing
previews is a follow-up, not part of the proxy.
A stopped or never-started run gets 404 with the start hint. Event streams pass through as they are sent.
A WebSocket upgrade under the same prefix is proxied too, after the same sign-in and only to the run's
loopback port; its `Origin` must be the board's own entrance (it is rewritten to the preview's own origin
before the preview sees it), and the socket closes when the run stops. Cookies and `Authorization` from the
board never reach the preview, and its own cookies are kept on the run's path. With sign-in off every `/p/`
path answers 404.

#### A preview inside the board

**Open** on a running preview (a ticket's Runs card, the Previews page) shows it inside CrossBoard, in
a window over the board's pages, instead of a browser tab: the ticket and the run it is over it, then
reload, the URL, **Copy link**, **Open in browser**, maximize and close. Navigating the board leaves it
where it is (the window is independent of the ticket's page), opening another preview adds a tab, and
the window never starts or stops a run: one that is stopped, building or failed says so, with where its
Start is. On a phone it fills the screen, with its close button.

The web build frames the preview's path on the board's own origin (`/p/<workspaceId>/<runId>/`), which
carries the board's sign-in and never a loopback port, so there is nothing for the preview's own
`X-Frame-Options` to refuse: the proxy drops it and narrows any `Content-Security-Policy`
`frame-ancestors` to `'self'`, the board's origin the path is served at. An `https` board never mixes in
an `http` page. The desktop app frames it in a real embedded browser view (`<webview>`) with the same
toolbar. A link that is not the board's proxy is framed only on this machine, and only when it is a
loopback one; when its own headers refuse a frame, the window says why and offers **Open in browser**,
and a hosted page keeps that button alone. **Open in browser** opens the proxy link when there is one
(the same preview, and it reaches a phone or another device: off this machine it is the tailnet
entrance's link, never the board's own `localhost`), else the loopback link on this machine.

A browser that cannot send the `Authorization` header gets a link: `POST /api/workspaces/:id/preview/link`
(MCP `preview_link`) returns `url`, `/p/<w>/<r>/?pl=…`. The link works for anyone who holds it until it
expires, five minutes after it is returned, and it is not single-use: send it only to the person meant to
open it. Opening it sets a cookie for that run's path, `HttpOnly`, `SameSite=Lax`, valid for 15 minutes
(no renewal), and redirects to the path without the link. The cookie lasts 15 minutes, so it is as good as
the link for that long. The link carries no token, and it stops working once the run is restarted, the
caller's session ends or its token is revoked.

Logs: `<worktree>/data/runs/<name>/logs/` (kept out of git) for every run, copying the live data or not,
`build.log` (install, build) and `server.log` (the start command). The state (`building` with its step, `starting`, `running`, `failed` with the last
lines of the log it failed in, `stopped` with why) lives in the board's memory, with the last 30 lines
of the log it writes while it builds or runs; `previews.json` in the data dir only remembers it across a
restart. Stop kills the process tree (`taskkill /T /F` on Windows, the process group elsewhere), clears
the link it set and frees the port; restart is stop, then start again. Starting a run that is going is
a 409, as is stopping one that is not.

A run stops by itself when the ticket's PR is merged (the PR queue's refresh notices; on a ticket that
spans several repos, only that repo's runs), the ticket moves to a done or cancelled stage or is
archived (its lanes' too), its workspace, ticket, run, repo or project is deleted, the repo is taken
off the ticket, and when the board stops. Nothing is started again when the board starts; the ticket
says it was stopped when the board restarted. The cleanup report lists runs still going for closed
tickets; the project's Previews page (`GET /api/projects/:id/previews`) lists every workspace preview
of its tickets, running or not, one stage at a time: the stage picked is in the URL
(`?stage=<key>`, `?stage=_all` for every stage) and remembered in the browser for the project; none
picked, the project's first review stage.

A repo's runs run from the ticket's workspace of that repo (`repoId` on the workspace; none is the
ticket's primary repo) whose path is a git worktree of the repo next to its main checkout
(`../<repo>-<branch>`), never the main checkout or the board's own folder: the one on the ticket's
branch for the repo, else the newest. One instance per workspace and run, and one per worktree and
run; different runs of a worktree run side by side (but for two that copy the live data into the same
folder). A preview board (development) starts no runs of its own.

**Tickets that span several repos.** A ticket has a list of repos, each with its own branch, base
branch and PR; the first is the primary, whose values the ticket's own `repoId`, `branch`, `baseBranch`
and `prNumber` always are. Existing tickets have their one repo. The ticket page's Details pick the
others (with each one's branch), its Branch panel shows one block per repo, and its Runs card every run
of every repo, grouped by repo. A run started from one of the ticket's workspaces that still goes for a
repo the ticket no longer spans (one with no repo of its own whose fallback, the project's first repo,
changed) is listed as orphaned (`orphaned` in `GET /api/tickets/:id/runs` and `list_runs`), and Stop
all and `stop_run` reach it by name (from every workspace of the ticket it goes from), but it cannot
start or restart from the ticket. A run of one of its repos going from another of its worktrees than
the one its row shows (started there by workspace) is listed under `alsoRunning`, with that workspace,
its link and Stop; `stop_run` by name stops a run from every worktree of the ticket it goes from. A
name that several of the ticket's repos, or several repos it no longer spans, have a run of needs
`repoId`.

**The preview limit.** The board builds or runs at most as many runs at once, previews and jobs
alike, across every project, as the human's preview limit (`previewLimit` in `/api/settings`, 1 to 32,
8 by default; set on the Previews page or on Settings). A start beyond it, from the page, the Runs
card, REST, `start_run` or `start_preview`, is refused with a 409 that names the limit. Lowering it
stops nothing; restarting a run that runs is allowed at or over it (it adds none), restarting one that
does not is a start.

**Stopping a link.** A link an agent registered for a server it started itself (`pnpm dev` in its
worktree) can be stopped from the Previews page (human only), when the board can tell the server is
that worktree's: the link is on loopback, on a port that is neither the board's nor a preview the
board runs; the workspace's path is a git worktree of the ticket's repo next to its main checkout
(not the main checkout or the board's folder); and every process listening on the port (`netstat -ano`
on Windows, `ss -ltnp` or `lsof` elsewhere) runs from inside that worktree: its executable, an
argument that is a path (Windows, Linux), or its working directory (Linux, macOS) is the worktree or
under it, `..` resolved, case aside on Windows. The board then kills each with its process tree (`taskkill /T /F`, or
its descendants elsewhere), answers once the port is free (`freed`), keeps the link (the row moves to
Not running) and logs it on the ticket. Otherwise the row says why it is not stopped, and the stop
looks again when asked. **Stop all** stops the project's previews the board runs and the links it may
stop; links off this machine or that nothing listens on are left out, the rest are skipped with why.
A preview board (development) stops no link: it runs on a copy of the live data, so its links point at
servers that really run. Its Stop is refused, its rows say why, and Stop all skips them.

## Resume

An agent that asks a decision question ends its turn, so nobody is left to read the answer. With a
**resume command** set in the project's settings (**Resume**; empty is off), the board continues the
work itself:

- **When**: the human answers a decision card on the board (not an answer relayed from the chat), or
  moves a ticket from a blocked or review stage to an active one. An agent's move and a bare comment
  start nothing.
- **What runs**: the command, through the machine's shell, in the ticket's registered worktree (else
  its repo's checkout) on the board's own machine, with the board user's rights, so only the signed-in
  human can write it (an agent's token gets a 403; no MCP tool sets it). The prompt the board builds
  (the ticket and project, the question card and the answer, or the human's latest words) is the
  command's standard input and the file named by `BOARD_RESUME_PROMPT_FILE`; it is never put in the
  command line. The environment carries `BOARD_URL`, `BOARD_PROJECT_ID`, `BOARD_TICKET_ID` and
  `BOARD_AGENT_NAME` (the ticket's assignee); the agent signs in through its own CLI's board setup
  (Connect an agent), the board sends no token. One click in Settings fills in Claude Code (`claude -p`),
  Codex (`codex exec`) or OpenCode (`opencode run`), each shown with whether it was found on the
  board's `PATH`; edit it to anything else. The timeout (minutes, 240 by default) stops a run that does
  not exit.
- **One at a time**: a ticket has at most one running resume. A second answer or an edited answer while
  one runs starts no second process; nothing starts for a ticket with a live agent (its lease is open,
  Work timeline above) or an unassigned one. Each skipped trigger leaves a row on the ticket saying why,
  and resuming being off shows as such.
- **An agent that waits**: an agent that can stay alive calls the MCP tool `wait_for_answer` (`ticketId`,
  `postId` optional: the ticket's newest open card, `timeoutSeconds` 1800 by default and at most) instead
  of ending its turn. It returns the answer (option, label, the human's words, who, when) at once for a
  card already answered, else when the human answers, a relayed answer too; at the timeout it says no
  answer yet and the agent calls again. While it waits the board keeps the ticket's lease alive like a
  heartbeat and sends MCP progress when the client asks for it. An answer given while an agent waits is
  delivered to it (the reply under the card says so) and starts no resume; with nobody waiting the
  resume runs as above. The tool only reads: it never answers a card and sets no command. Waits are held
  in memory, so a board restart ends them and the next call finds the card answered.
- **Templates**: instead of a command, a project can turn on one of the templates the board ships:
  `claude-code` (Claude Code, `claude -p`), `codex-exec` (Codex, `codex exec`) or `opencode-run` (OpenCode,
  `opencode run`). An agent with its token may pick one (`set_resume_template`, or `PUT
/api/projects/:id/resume-template` with `{"template": "claude-code"}`), and the human's Off sets `null`. The
  board builds the command line itself: the only values that vary per run are the model (`haiku`,
  `sonnet`, `opus`) and the effort (`low`, `medium`, `high`), chosen for each run from the asking run's
  recorded ones, else from the ticket's complexity (haiku at every complexity: low: medium; mid, high and max: high). A Codex resume at high and max takes opus whatever the asking run recorded, since Codex cannot start subagents. The resumed run gets the project's instructions and is pointed at `get_workflow`. A command the
  human set wins over the template. The ticket's Resume card has the template, the model, the effort and
  why they were chosen behind its info icon. The agent's session is read from the CLI's own record once, when its decision card is
  posted, and saved on the card's row; the answer resumes that session if its record is still there and at
  most 10 hours old, else starts fresh, and the card says why. Reading the ticket reads no record.
- **Failure** (the command did not start, exited non-zero, or ran past the timeout) shows on the ticket's
  Resume card with the log's last lines and in the notification center, the board replies under the
  card, and the ticket goes back to blocked. Retry on the card, or `POST /api/tickets/:id/resume`,
  starts one new run.
- **Restarts**: the process is detached and survives the board stopping. When the board starts it
  closes the rows whose process is gone (marked finished with the exit status unknown) and goes on
  watching, and timing out, the ones still running. Logs are in `data/logs/resumes`.

## Running agents

One launcher command takes a batch of tickets and keeps at most N agents running per model, instead
of starting every agent at once; N is the human's setting (a config file beside the launcher, four
per model by default). A freed slot starts the next waiting ticket of that model. The whole batch
is checked before anything starts: an unknown model, a missing prompt, a worktree that is not a
checkout or the same ticket twice refuses the batch and starts nothing.

Before each start the launcher reads the CLI's own limit state from the `rate_limit_event` lines
in the stream-json logs of recent runs. While a window for a model is rejected, or its utilization
is at or above the configured use (0.85 by default), new starts of that model are held until the
window's reset time; other models keep starting. One line is printed when a model starts being
held, not one per check.

A run that ends on a 429 resumes the same session after the window's reset, and a run that ends on
a 529 is retried on the same session after a short delay; with a fallback model set for that model
it resumes at once on the fallback instead. The resume is a new run with its own log, and it is
written on the ticket: the exit (429 or 529), the model, whether it waited and until when or the
fallback model, and the session id. A run that has used its resume budget, or ends on another
error, is marked failed.

A launch that produces no session within 30 seconds is killed with its process group, retried
once, and then posted on the ticket as a failed launch quoting the CLI's last error line, so a bad
prompt fails loudly instead of leaving a ticket waiting. The queue goes on with the other tickets.

When the launcher runs as root it runs the CLI as the ordinary user named in its config
(`launcher.conf` sets `agent`); `--no-user` or an empty `user` line runs it as the current user, for
tests. The launcher hands that user the ticket's worktree, its review folder and the shared git
metadata it needs (ACLs on the repository's common directory), so no agent command can touch a
device file or the main checkout's working files. All tickets share that one ordinary user, so an
agent can read and write another ticket's worktree and review folder. The prompt is passed as the
command's argument and standard input is a closed pipe, never a device file.

One `events.log` line is written per run, the same one whether the run came from the queue or from
the single-run heartbeat:

```
2026-12-17 09:33 AM | #123 | ok | 123: in review, PR #... | model=<model> | run=843s | exit=completed
```

The first columns are what the earlier lines carried: the time, the ticket, `ok` or `ERROR` and the
first 220 characters of the report (newlines as spaces), or `no report (killed or crashed)` when
there is no result line. The last three carry the run's model, its whole seconds from start to end
(`?` only when the start is unknown) and how it ended: `completed`, `429`, `529`, `error`,
`no-result` or `no-session`.

## Attaching files

Attach screenshots, recordings and files to a ticket's instructions or to a post, by picking them,
pasting them or dropping them on the form. A picture passes through a canvas first: draw on it with
the pencil, a box, an arrow, an ellipse or text, pick the colour and the stroke width, and write a
note on a mark (`Note`, then click it) saying what it shows. The attachment is the picture as it was
drawn on, a PNG named after the original, and the marks are stored with it in `annotations`:
`{version, width, height, items}`, each item a shape in the picture's own pixels with an optional
`note`, in draw order (the numbering of the notes). Every attachment the board hands out carries the
document, at the API and through the MCP tools (`get_attachment`, a ticket's `attachments`,
`list_gallery`), so an agent that opens the file also reads what each mark means. The undrawn
original is not kept: to change an attachment, remove it and attach the picture again. `Attach
original` keeps a file as it was picked, and files that are not pictures never open the canvas.

## On a slow connection

- A page shows what the browser already has at once and asks the board behind it. A GET answer in JSON
  has an `ETag` (the same answer again is a 304 with no body) and is gzipped for a client that takes it;
  files are kept by the browser for good, and nothing is kept anywhere else.
- Pictures are sent in the size they are shown: a small copy for a thumbnail, one for the screen in the
  viewer, the file itself on zoom, copy, download and in a new tab. The copies (WebP) are made from PNG,
  JPEG and WebP files on a thread of their own, by WebAssembly codecs that need nothing installed, and
  kept in `data/pictures`: after an upload, when first asked for, and in the background for older ones.
  A picture that would not get smaller, or moves, is sent as it is.

## Storing files in MinIO

Attachments (screenshots, recordings, files on posts and instructions, agent pictures) live in
`data/uploads` by default. To keep them in MinIO, or any S3-compatible store, instead:

```powershell
docker compose -f docker-compose.minio.yml up -d   # the board's own MinIO, loopback only (API 47120, console 47121)
```

```
# .env
STORAGE=s3
S3_ENDPOINT=http://127.0.0.1:47120
S3_BUCKET=agent-board
S3_ACCESS_KEY=agent-board
S3_SECRET_KEY=<a long secret; the compose file uses it as MinIO's root password>
```

Then `pnpm move-uploads` copies the existing files into the bucket under the same keys, checking each
one (it skips those already there, so it can run again; `--delete-local` removes each checked local
file, `--dry-run` only says what it would do), and `pnpm start` puts the board on the bucket. The
board creates the bucket on first use.

The bucket stays private: the browser gets files from the board, which streams them from MinIO
(Range requests included, so videos seek). Agents still get a file on this machine to open: new files
are written through to `data/cache`, and any file an agent is handed (MCP, or REST with a token) is
fetched there first if it has gone; copies nobody opened for 30 days leave the cache. While MinIO is
down, uploads fail with a clear error and cached files still open.

## Language

The interface speaks the twenty most spoken languages that read left to right: English, Chinese (Simplified),
Hindi, Spanish, French, Bengali, Portuguese, Russian, Indonesian, German, Japanese, Marathi, Vietnamese,
Telugu, Turkish, Korean, Tamil, Italian, Polish and Ukrainian. Settings, Board tab, Language is a dropdown of
them, each by its own name (searchable by that name or the English one): the choice applies at once, with no
reload (the whole page is drawn again in it, and `<html lang>` follows), and it is kept on the board under the
person's name, so it follows them to every device they sign in from (GET `/api/me` returns `language`, `null`
until they pick one; PATCH `/api/me` `{language: "en" | "zh" | "es" | … | null}`, the human's alone: an agent
gets 403). Before one is picked, and on the sign-in pages, the browser's language decides between the twenty
(its `Accept-Language`, else English; any Chinese tag reads the Simplified text); a cookie, `lang`, carries
the last one shown so the first render of a page is already in it. Dates, relative times ("2 h ago") and
numbers follow the language's conventions through `Intl` (`src/lib/format.ts`; Bengali and Marathi write
their own digits). Geist draws Latin, Cyrillic and Vietnamese; Devanagari, Bengali, Telugu, Tamil, Chinese, Japanese and Korean
draw with the system's own fonts (the stack in `src/styles.css`, with the right Han fonts first for each
language; no font is downloaded for them). What people and agents write (tickets, posts, comments, summaries, run reports, tags), the MCP
tool descriptions and the skills, and the server's logs are never translated.

The texts are in `src/i18n/locales/<language>.json`, grouped by area, with `{{placeholders}}`, plurals
(`key_one`, `key_other`) and `<tag>` markup for links; components read them with `useTranslation()` and
`t('area.key')`. `en.json` is the model: the typecheck refuses a key it does not have. Adding a language is
a new file there with every key, its entry in `src/i18n/languages.ts` and the desktop app's table
(`desktop/app/strings/`); each language's choices of terms are in `docs/translations/<language>.md`. A language's
file is fetched only when it is shown.
`pnpm check:i18n` (also part of `pnpm test`, so of CI) fails on a key a language lacks or has extra, on
placeholders or tags that differ from the English text, on a language without the plural forms it writes
(`Intl.PluralRules`: Russian, Polish and Ukrainian need one, few, many and other; Japanese only other), and on English text left in a component (text
between tags, `title`, `aria-label`, `placeholder`, `alt`, `label`, `content`, a toast message); a literal
that is not language carries `// i18n-ignore` and why. The component files that are not moved yet are in
`scripts/i18n-pending.txt`, a list that only shrinks.

## Tags

Tickets and lanes carry short tags the human filters by (`?tag=` on the Board and the List, in any
casing). Agents tag each ticket with the module it touches, a short name (`Auth`, `Board`, `MCP`),
reusing an existing tag's casing rather than a new spelling: `get_project` (and GET
`/api/projects/:id`) returns the project's `tagSuggestions` and `usedTags` (the tags its tickets
carry, most used first, in the casing to reuse). The suggestions are offered as chips under every
ticket's tags field; the human edits them on the Settings page's project tab, and an agent with the MCP
tool `set_tag_suggestions` (`projectId`, `tags`) or PATCH `/api/projects/:id` `{tagSuggestions}`.
The Board's tag filter lists both a page at a time, with a search over all of them, from GET
`/api/projects/:id/tags`, each tag written in its chip's colour.

## Layout

The Layout section of the Settings page's project tab arranges what the project shows: the pages of its
menu, the cards of its Overview (and of its block on Home) and the sections of a ticket's page, in
its main or its side column. Each is a tile on a small picture of those pages: its switch hides it,
dragging it or its arrows move it, and Save applies it to everyone; Reset to default goes back to the
defaults. A hidden page leaves the menu but still opens by its link. While a page is hidden its module
raises no alerts and runs no background work of its own (the PR queue's refreshes, report reminders and
generation retries, preview alerts, cleanup alerts and the like), summaries, the inbox and the feed leave
its entries out, and its MCP tools refuse with an error saying why; a person who opens the page by its
link may still act on it. The Overview's cards are Needs you,
Agents at work (one tiny pixel-art pet per agent on a ticket right now, read from the live work, each linking to its ticket, in a grid on a wide screen and a column on a phone),
In progress, Done today, Next, Carrying over and Notes: the project's short shared facts (a command, a
path, a rule, a reminder), pinned first, edited in place or in its manage dialog. The landing page, the board and
the Settings page, and the ticket sections that links lead to (instructions, tasks, activity)
move but never hide. GET `/api/projects/:id` returns `layout`, the layout in effect:
what was saved merged with the elements there are now, so one added later shows in its default place.
Only the human sets it (PATCH `{layout}`; an agent gets 403).

## Workflow

A project's **workflow** is the delegation order its ticket agents follow from To do to hand-off:
which steps run (claim, spec, build, gate, the review rounds, preview, the intent check, push, PR,
CI, summary, hand-off), in what order, with which Team agent at which effort, how many review rounds a
ticket gets for its complexity, and what each step passes on to the next. It is data the board
serves, not text in the skills: an agent calls `get_workflow` with the ticket's id (REST: `GET
/api/projects/:id/workflow/effective?ticketId=`) and runs exactly the steps it lists, in that order;
the skills keep only the rules that hold in every step (the proof contract, locks, keeping the board
current, escalation) and how to read a step. It is for software projects: a project with no git side
answers 400.

- **Presets.** Five: Light (build, one reviewer, hand-off; no spec agent, no environment, no separate
  hunts), Standard (the full cycle: spec, build, gate, a review with spec, environment, verify,
  two independent hunts and refute, then the intent check, PR, CI, preview and hand-off;
  the default, and what a board that never opens the page runs), Thorough (Standard plus a
  test-writing pass, a security hunt and the intent check at the end of every round (on the plan after
  the spec, and on the result with the running result driven on a UI ticket — the preview, or the app
  the ticket agent starts from the worktree when no preview runs before the check; its likely push-backs
  carry their evidence, a screenshot on a UI result or a file line or excerpt otherwise), and more
  rounds at every level above low) and Maximum (Thorough plus a second, independent spec, a second full review
  of every round by a different agent, and high effort on every agent). The project has one active
  preset, set on the project's Workflow page (the menu entry after Team): a vertical graph of nodes,
  one for every step, joined by arrows from top to bottom. The review step opens into its round: its
  phases in order, those that run side by side (verify and the hunts) forking from the phase before and
  joining again, and the fix pass and the gate drawn as the arrow back to the start of the round,
  labelled with the rounds the complexity picked gets (with one round nothing goes back, so there is no arrow). The layout is automatic: nothing is dragged,
  zoomed or stored. A node shows its number, its name and a lock where the step cannot be turned off, then
  only what sets it apart: a Team agent picked for it, an effort other than Auto, a mark where the human
  changed it. It is dimmed where it is skipped on low or switched off. Selecting a node opens its settings beside the graph, and as a bottom
  sheet on a phone: the Team agent (not for the review step, whose phases have theirs), the effort, the switch and Move up and Move down of a step, the round
  counts of the review, and the read-only text of what it does and, folded, what it hands on; a review phase has only its
  Team agent.
- **Review rounds.** The number is the most a ticket gets. Light and Standard: none for low, one for mid and
  high, 3 (Light) or 10 (Standard) for max; Thorough and Maximum have more. After the last round the
  confirmed findings are fixed and one agent checks only those fixes; what stays open is named in the
  ticket's summary. The text agents read opens with the rules that hold in every step: the time limit
  and, for work with code, when to run a test, what to do with a failing one and when to measure speed.
- **Tweakable, per preset.** The order of the steps, which steps run, each step's effort (`auto`, which
  follows the ticket's complexity, or `low`, `medium`, `high`), the Team agent each agent-starting step and
  each review phase runs, and the review rounds per complexity (0 to 12). A tweak is saved per project and per
  preset and replaces that preset's earlier one; "Reset this workflow" removes it, picked agents
  included. The steps, their sub-steps, the hand-off wording and every procedure are the preset's and
  cannot be edited: **no text is written in the workflow**, and only the human changes any of it (an
  orchestrator's write to a preset gets 403).
- **Team agents.** A step that starts an agent (the spec, the build, the test-writing pass and the
  intent check) and each phase of the review round (environment, verify, each hunt, refute,
  the fix pass and the round's intent check) runs one of the project's Team agents, by name. The
  review step itself names none: the ticket agent runs `/feature-review` through the Skill tool, and
  the phases name theirs (a `review` key in `agents` is a 400). Left alone, a
  node runs the Team agent named like its role (`spec`, `builder`, `env`, `verify`, `hunt`,
  `refute`, `intent`), any casing, else the built-in agent of that role (a project with no
  Team still has a workflow). The human picks another on the Workflow page (`agents` of a preset's
  tweak, keyed by step id or by a review phase's id such as `review.hunt-a`): the name must be one of
  the project's Team agents (a 400 otherwise), and a pick equal to the default is not kept. The
  ticket agent briefs that agent with the instructions it has in the Team (`get_project` ->
  `agents`), written only on the Team page, plus the project's instructions and the ticket's
  context. If a picked agent is later renamed or deleted, the pick is kept and the step runs as if
  none were picked (`teamAgent.missing`); an agent created again under that name restores it. A
  step's span, run report and `agentName` always carry its **role** (`hunt`), never the Team agent's
  name, so the board's counts of a review's phases do not change with the picks.
- **Your own workflows, per project.** The human duplicates any workflow of the project (a preset with
  its tweaks on it, or another of their own) into a new one with "New workflow" on the Workflow page,
  names it, renames it and deletes it; the presets cannot be renamed or deleted. A custom workflow
  has the same graph, panel and tweaks as a preset (order, switches, effort, Team agent, review rounds,
  and "Reset this workflow", which returns it to how it was made) and also has its own **steps**: "Add
  a step" lists the kinds it lacks, from the steps the board already has (spec, a second spec, the
  test-writing pass, review, preview, CI; each at most once), and a step's panel has "Remove step". A
  locked step (claim, build, gate, intent check, push, PR, summary, hand-off) stays. No new kinds of
  step exist, and a workflow's review keeps the phases (verify, the hunts, refute, ...) it was copied
  with, a merge check included where it was made while the presets had one: to get another review, copy another preset. A custom workflow can be the project's
  active workflow and a ticket's own, and `get_workflow` serves it like a preset (its `preset` is the
  id `custom-...`, `label` its name, `base` the preset it descends from). Deleting one that the project or a
  ticket used is not an error: the project follows Standard and the ticket the project's workflow
  (`fellBack` on `get_workflow` and on the overview names it), and the Workflow page and the ticket's
  Details card say so. Writes are the human's (an agent gets 403); an agent reads them and names one on
  a ticket.
- **Changes by an orchestrator.** An orchestrator (a token the human made one) lists the project's workflows
  (`list_workflows`), creates one as a copy of a preset or of its own (`create_workflow`), edits its own
  (`edit_workflow`), deletes one (`delete_workflow`), sets the project's default (`set_project_workflow`), a
  ticket's `workflowPreset` (`create_ticket`, `update_ticket`) and the tag map (`set_workflow_tags`), through MCP
  or REST, with the checks the page applies. A worker is refused (403, "ask your orchestrator"). Each change
  applies at once and waits in the human's Needs you as "Workflow changed", where the human marks it reviewed or
  reverts it: a revert puts the workflow back as it was (a revert of a create removes the workflow, of a delete
  brings it back) and is refused with 409 while a later change stands. The human's own edits stay activity lines,
  and reset and a preset's steps stay the human's.
- **Locked steps** cannot be turned off, and cannot be removed from a custom workflow: claim, build, gate, push, PR, summary and hand-off, and the
  intent check on a ticket above low (it may be switched off for low tickets only). A step cannot be
  moved above one it depends on (build above spec, say), and claim stays first and hand-off last.
- **Content.** The fifth preset, for a draft the human reads and answers rather than code: claim, build
  (a first draft), gate (a self-check of the draft), human rounds (`rounds`, locked on: the human answers
  each draft on the ticket), summary and hand-off. It has no spec, review, preview, intent check, push,
  pull request or CI step, so its tickets are not flagged for those phases, and its hand-off does not
  wait on them. It is not offered in the new-ticket dialog's Workflow picker or on the ticket page's
  picker; a ticket that names it, or whose tag maps to it, follows it.
- **The tag map.** A project maps tags to workflows: `Brand` to Light, `Security` to Standard, and so on.
  Agents set it with `set_workflow_tags` (REST `PUT /api/projects/:id/workflow-tags` with
  `{tags: {tag: workflow id | null}}`): a patch, where a null removes a tag and the tags it does not name
  stay. A tag is trimmed, 1 to 40 characters, one entry per tag in any casing (a tag the map has keeps its
  spelling), at most 50 entries; a value is null, a preset's id or one of the project's own workflows'.
  The tool and the route change the tag map only: never a step, the project's own workflow, its tweaks
  or its custom workflows, and any other field is a 400. The Workflow page shows the map read-only, and
  `get_project` returns it as `workflowTags`.
- **A ticket's own workflow.** A ticket may name another workflow, a preset or one of the project's own
  (`workflowPreset` on the ticket page's Details card, the new-ticket dialog, `create_ticket` and
  `update_ticket`; none follows the project's; an id that is neither is a 400 naming the valid ones).
  Which workflow it follows is decided in order: its own workflow (`source` `own`); else the workflow of
  the first of its tags, in the ticket's own tag order and compared without case, that the tag map names
  with a live workflow (`source` `tag`, and `tag` is the ticket's spelling of it); else the project's
  active workflow (`source` `project`). A stale own id, or a tag whose workflow was deleted, is skipped.
  The effective workflow is resolved for the ticket's complexity with the human's tweaks of that
  workflow. A ticket agent never changes its own ticket's preset or complexity.
- **Reading it.** `GET /api/projects/:id/workflow/effective?ticketId=` (MCP `get_workflow`) answers the
  effective workflow with its `text`, the markdown an agent follows: the numbered steps with their
  Team agent, effort, what each does, its hand-off and its procedure, and the review's phases per
  round with the Team agent of each (and the `agents=` argument to pass to `/feature-review`).
  Without a `ticketId`, `?preset=` and `?complexity=` choose what to show (the project's active preset
  and no complexity by default). A change made while an agent runs is read at its next relaunch.

## Decision charts

A ticket can have a **decision chart**: a few boxes, top to bottom, that say what it will do. **Decision chart** on the
ticket opens it in a window of its own, with a clickable **UI draft** of the screen beside it, and one **Approve** for
both. Nothing real is built before that.

- **Who gets one.** The agent that writes a ticket for a feature, or for a change to what a person sees or does, draws
  its chart at once and starts a second agent for the UI draft. Small bugs and chores have none; there the window offers
  to have one drawn, or to draw it yourself. A ticket without a chart, or one already being built, is never held up,
  unless you take your approval back. A ticket whose chart waits is not made a lane of another.
- **Changing it.** Click a box to rename, move, add or remove it; **Undo** takes back your own last change. Or tell an
  agent, on the ticket or in the conversation. **New** and **Changed** mark what an agent did since you last looked.
  Changes made at the same moment are merged; when two cannot both hold, the second is refused and nothing is lost.
- **Limits.** 10 boxes, 50 characters a title, one Yes / No question. The board refuses more and tells the agent to say it
  more simply.
- **The UI draft** is a branch of the real front end with made-up data, opened from the window. A ticket that changes no
  screen has only the chart.
- **Approve** is a person's alone. The ticket is under Needs you until then, its agent cannot start the build (a `build` span
  and a hand-off to the builder are refused), and `get_workflow` says what to do instead. Afterwards the agent is told on the
  ticket, a project with [Resume](#resume) on gets one started, and the workflow carries the approved chart. Any later
  change of the chart or the draft asks for approval again and tells the agent that builds.
- **Fixed steps.** The agents that draw a chart, make a UI draft or write the project's map each follow a short list the board
  serves (`src/server/skill/steps/`, MCP `get_job_steps`), the same for every CLI. The **project's map**, on the
  Instructions page, tells them where the pages, shared parts, styles and texts are.

## Cleanup

A project's Cleanup page (MCP `cleanup_report`) lists what its finished tickets left behind:
registered workspaces, local and origin branches and worktrees, each branch checked against where its
work should have landed, and origin's copy by its own commits against origin's copies of the bases. A
ticket that spans several repos has the branches of each listed and judged in that repo, against its
base there.

**By the ticket's stage, for the human.** What a done or cancelled ticket left behind can go, merged or
not: work never merged on a cancelled ticket was given up on purpose. The page has three cards:

- **Pending to delete**: what is on this machine, one row per ticket. Its one Delete takes the ticket's
  worktrees and local branches, each branch's copy on GitHub (with an open PR of it closed) and the
  workspaces whose folder is gone. A folder git still lists but that is gone is dropped from git too.
  A workspace may be a worktree of another clone of the repo on the machine: it goes the same way, with its
  branch in that clone. A clone by itself, or a folder of any other kind, stays.
  So does a clone another user owns, until git is told to trust it (`safe.directory`): the row has the command.
- **Left on GitHub**: branches of closed tickets that are only there now. (The page says origin where the
  remote is no GitHub.)
- **Not deleted**: what stays, and a delete that stopped, each with its reason; Retry goes on from there.

A row warns, and is left out of Delete all until it is ticked, when a ticket that is not cancelled has work
no merge took (a merged PR's head, or a commit behind it, counts as merged), and when a worktree has changes
that were never committed: they are the only copy. These stay whatever the stage: a base branch by what it is
(a repo's base branch, origin's default branch as origin says it at the delete, a branch GitHub protects, one
any ticket is or was based on, but for a closed lane on its parent's branch, and the base of an open PR), the
main checkout and its branch, the folder the board runs from, a locked or busy worktree, and what a ticket in
work uses, in any project on the repository.

The request carries all the row showed, and just before it acts the board reads everything again: a ticket
reopened, a branch that moved or that other work took up, a new worktree, a PR it did not name, a file edited
since or a new warning is refused, with nothing touched. Then it goes in the order that keeps a way back
longest: the PR is closed, the branch on GitHub deleted, the worktrees removed (those with uncommitted changes
last), the local branch deleted, the old workspaces unregistered, the ticket's stage read again before each.
The first step that fails ends the row, which keeps its reason, what is left and the commands that restore what went
(`src/server/cleanupTicket.ts`, `src/lib/cleanupCards.ts`).

**By where the work got, for agents** (MCP `cleanup_delete`, and the API's `local`, `remote` and `worktrees`,
the last two the human's alone). Just before it acts, the board checks every item again on fresh git state
(origin fetched first; when it cannot be reached, a local branch or a worktree is judged as of the last
fetch, and nothing on origin is deleted), the same for whoever asked:

- the ticket is done, cancelled or archived;
- the work landed: merged, rebased or edited in, or for origin's copy a merged PR whose head is that
  very commit; a rebased branch also needs its content in the base, as an edited one does (patches
  match without a merge commit's own change, or one in whitespace alone);
- for the local branch alone, no worktree has it checked out, also not one git lists detached while
  a rebase or a bisect of it is in progress there, nor one a rebase with `--update-refs` will move;
- the branch is still at the commit the caller saw, and no worktree came up that they were not shown;
- it is not protected: the repo's base branch, the main checkout's branch, origin's default branch, or
  anything a ticket in work or an open PR uses or stands on, in any project that reads the repository
  through any of its worktrees; on origin, also what such work in another clone of the same origin uses;
- it is not a symbolic ref, an alias of another branch: a local one is kept, with the branch it points
  at named in the reason, and one origin holds that way is refused before the push, since deleting it
  would delete the branch it points at.

A worktree goes only when git lists no changes or untracked files in it (ignored files such as
`node_modules` go with it; by the stage, the changes the human was shown go too): never the main checkout or a locked one, nor one
in the middle of a rebase or a bisect. Nor one that holds what git would delete with it: another
worktree git lists, a folder the board keeps (its own, a repo's checkout, a workspace registered on a
ticket in work), any `.git` below its top (a repository, or a worktree of any repository), or a bare
repository below its top (HEAD, objects and refs, with no `.git`). Its links
(a `node_modules` or `data` linked to another checkout's, a junction on Windows) are removed first,
each the link alone: on Windows git would delete what a junction leads to. A folder one leads to out
of the worktree stays, and the result names each such link with where it led (`unlinked`); one of
those that git tracks, or a folder that cannot be read, keeps the worktree. A preview the board runs
from it is stopped first, and so is a server an agent started from it and linked on a workspace
registered at it, when the rule of the Previews page's Stop tells it runs from there (one it does
not stays running, and the worktree goes all the same); the workspaces registered at it are
unregistered. While it is being removed, a preview the board runs is not started from it ("its
worktree is being removed"), and one found running from it after the stops keeps it. A worktree is
matched with workspaces and previews by the folder it really is, links resolved: once a repository
is moved with a link left at its old path, git still lists a worktree made before the move by that
path. Each
deletion is logged on its ticket as `branch @ sha` under whoever asked, and the page keeps the
commands that restore it. Agents get the same action for closed tickets' landed local branches (MCP
`cleanup_delete`, or `POST /api/projects/:id/cleanup/delete`), through the same checks, and are
answered the same restore command; a request of theirs with a worktree or a branch on origin in it is
refused whole (403) before anything runs, so removing worktrees and deleting branches on origin stay
the human's. A board on a copy of the live data (a preview, `pnpm dev`) deletes nothing: its repos
are the real ones.

It also counts the board's **unattached uploads**: files no post, reply, ticket or agent picture
holds and no text links to (`/api/uploads/<id>`), such as images added to a New ticket window that was
closed without creating, or a file removed from a post before sending. The board deletes those once
they are a day old, every hour in the background (the file from disk or the bucket, its cached copy,
then the row; a file the store cannot delete keeps its row for the next run). Younger files are never
touched: they may be an upload about to be attached. **Delete now** on the Cleanup page runs it at
once. A `pnpm dev` copy on `STORAGE=s3` shares the bucket with the live board, so it deletes nothing.

## Notifications

The bell in the top bar is the one place for what needs the human's eye in the project the page is in.
One list, newest first, carries three kinds of item, all with a severity mark (info, warning or problem):

- **Jobs**: long operations the board runs itself, such as a Cleanup delete, with a progress bar and
  their outcome. They live in memory and a restart drops them.
- **Agent cards**: a tracked request an agent opened because you asked to watch something ("You asked:
  ..."), and an important notice. Both are stored and stay until you dismiss them.
- **Alerts**: things the board notices by itself, each with a title, a line saying what to do, buttons
  and a "New" dot until you have seen it.

The badge counts what is new, running or a notice, coloured by the worst severity among them. Opening
the panel marks its alerts seen after a moment; a new alert raises one toast. On an alert, a button is a
link into the board, a command to copy, or an action the board runs for you. **Snooze** hides it for an
hour, a day or a week, **X** dismisses it, and **Mute this kind in this project** hides every alert of
that type in the project. Project settings has a **Notifications** section listing every alert type by
group with a switch for each. Muting only hides: the board keeps watching, and other projects keep
their own choice. Nothing leaves the board (no phone notification or email is sent), with one exception:
the desktop app raises a desktop notification of a newer release of itself (The desktop app, Updating).

An alert is a row for one condition (project, type, subject). A background run checks every type a
minute apart (and shortly after start); a condition that stops holding resolves its row, and one that
returns later is new again, with its snooze and dismissal cleared (a type can keep the dismissal for
good, "do not ask again"). A check that fails or takes over ten seconds is logged and its alerts are
left as they are, as are those of a check that cannot tell yet (`StateUnknown`: the release check has
not answered since a restart, say), without a log line. An alert with no project is board-wide and shows in every project. A project hiding a menu page in its layout raises none of that page's module's alerts, and the feed leaves them out until it is shown again. Only the human
sees and acts on alerts: an agent's list has its own jobs and cards only, and an agent that calls an
action route gets 403. Agents still read and dismiss their cards with the MCP tools
`list_notifications` and `dismiss_notification`.

Every alert type is one entry of the registry (`src/server/alerts/registry.ts`) in the file of its
group: `setup.ts`, `work.ts`, `machine.ts` or `housekeeping.ts`. It names its group, label, one-line
description for the mute list, scope (per project or board-wide), `module` (the menu page whose module
raises it, as a `nav.*` layout id; `null` only for a board-wide alert or a project alert that belongs to
no single page), a `check` that returns the alerts that hold right now, the handlers of its action
buttons, its snooze options, and whether it can be dismissed. A test adds a type with `registerForTest`.
Every hideable `nav.*` element of the layout (`src/lib/layout.ts`) declares its module's background work
and alert types in `MODULE_WORK` (`src/server/moduleWork.ts`): a new page adds its entry, even with
`jobs: []` and `checks: []`, and a new alert type names its module; tests check both registers and that a
hidden page's jobs and alerts do not run for that project while they do for one that shows it.

The alerts the board raises today, by group (a type that only fits some boards says when; each can be
muted per project):

- **Setup and versions**: skills were updated (the Update button lists the files that differ), a repo's
  own review skills were updated, a newer board release is available (on every board that checks for
  releases: inside the desktop app, and any other unless its check is off; dismissing it hides that
  version for good, and it resolves once the board runs it), release due (tickets
  waiting in the Release stage for 3 days or 5 tickets), an agent token about to expire or expired, a
  downloaded update that needs a manual step (desktop app), a repo without the board skills, and git,
  node or pnpm missing, not runnable or too old (Check again).
- **Work**: a decision waiting too long, a ticket stalled or an agent that lost contact, an approved PR that
  cannot merge, PR checks failed or the branch out of date, a blocked task waiting on you, a review ready
  for your verdict, an archive request (Archive or Keep it), the Needs-you digest, a PR waiting on you in
  the PR queue (Release the hold), no agent calling in while tickets wait in To do, and work that exists
  only on this machine (Ask the agent to push).
- **This machine**: the agent CLI missing, too old or refused login, GitHub access, leftover processes
  (Stop), disk, load (with a link to the leftover processes on Home, when there are some) and memory, a preview stopped by a restart (Restart), a migration applied at startup,
  only one passkey, a sign-in from a new device and a tailnet entrance that does not answer (only when the
  board is reachable beyond this machine), the preview limit reached (Stop the oldest and start this one)
  and file storage that does not answer (S3 only).
- **Housekeeping**: cleanup ready, report due, and report generation failed (Try again).

## Bug and crash reports

A crash of the desktop app or of a board, and a bug the person writes down, can reach the people who run the board.
Nothing is sent until the person turns it on: Settings, Board, **Bug and crash reports**, the switch "Send crash
reports". It is off by default, and the eye button shows the exact body of a report before anything leaves.

- **Crashes** (the board failing to start, an error that escapes, a native module that will not load, a server that
  keeps stopping) are written to an outbox and sent when the switch is on. With it off, nothing is written or sent.
- **Report a bug** (the bug button beside the switch) sends what the person wrote, once, when they press Send. That
  press is their consent for that one report and turns nothing on.
- Each report carries the version, the operating system and glibc, the mode, the stack or the text written, and the
  last 100 log lines. Tokens, cookies, e-mail addresses, folder names with a user name and the text of tickets are
  removed first; request bodies are never included.
- A report waits in `data/reports/outbox` when it cannot be sent, and goes out later. A board sends at most 20 reports
  an hour per install.
- `REPORTS_URL` names the collector (`services/report-collector/`, with its own DEPLOY.md). A board also reads new
  crash groups from it with `REPORTS_TOKEN` and makes a ticket for each new crash group in the Bug Found stage (every
  ten minutes, at most 200 new groups a pass; the rest are read in the next pass), so it needs both settings. A bug
  report group gets no ticket and stays on the collector's page. Each board keeps its own list of the groups it has
  ticketed, under an id it makes once and keeps in its data folder (`reports/board-id`), so boards that share one
  collector and token each make a ticket for every new crash group. The id file names the data folder it was made for
  and the machine's host name: a folder moved or copied with its files, or copied to another machine, makes an id of
  its own, once, so two boards never share one. A copy at the same path on the same machine keeps the id, so remove
  its `reports/board-id` file before it runs. Without `REPORTS_URL` the switch is off and says why.
- The collector keeps each report 30 days and at most 500 MB in all, the groups' own bytes and each board's mark of a group included; a group keeps
  its count, its last 20 versions and a sample of at most 4 KB, for good. It keeps at most 20,000 groups: a new group
  past that takes the place of the least recently seen one, with its sample. The page lists the 500 most recently seen
  groups and says how many it leaves out. The groups are never deleted to fit a smaller `REPORTS_MAX_BYTES`: when they
  and their marks alone are larger, every report and every mark goes and the store stays over that cap. A mark that
  goes only means its board is asked to mark the group again; it makes no second ticket. The default cap holds the 20,000 samples.
- The collector takes a report from anyone who can reach it (no token), so a Bug Found ticket can carry text its
  sender wrote. A board makes at most 20 such tickets in any 24 hours; the rest of the groups wait, unticketed, until
  the count falls back. Each ticket says it came from the public collector and that its text is untrusted, and its body
  carries the title its sender typed, when the group has one.

## Reviews

An agent that reviews a PR records it with `post_review_result` (REST:
`POST /api/projects/:id/reviews/results`): verdict, markdown summary with findings, checks.
The latest verdict shows on the PR's row in the PR queue and on its ticket's Branch card; clicking
it opens the result in full (verdict, SHA, checks, counts, summary) with its own thread. The summary
is also a progress post on the PR's ticket when the PR has one (`ticket` in the PR queue). Old
`/projects/:id/reviews?result=` links land on the PR queue with that result open. Nothing is posted
to GitHub.

## Work timeline

Agents record their work on a ticket as they go, through the MCP tools `start_span` / `end_span` (a
phase: spec, build, review round N, verify, PR, preview, merge, or their own words), `handoff` (to
another agent, a sub-agent included), `start_wait` / `end_wait` (with a reason: `lock`, `builder`,
`mcp`, `human`, `other`) and `heartbeat`, or `POST /api/projects/:id/tickets/:ticketId/events`. Each
names the project, and only a ticket of that project takes it. The board adds what it sees itself: a
push to the ticket's branch on origin, its PR being set and merged, its preview's states, and every
move between stages. Every event takes the server's time; none goes to the feed or the Daily view,
and none bumps the ticket.

The Roadmap draws each ticket's and lane's timeline under its steps (spans as segments by phase, waits
hatched with their reason, hand-offs as markers, the board's events as dots), and the ticket page has
a Timeline card with the same bar and the list of events.

- **Totals**, per ticket and per project (its tickets and lanes, archived and PR tickets left out),
  never overlapping: _blocked on human_ is the `human` waits and the time in a blocked stage (from
  the stage events); _working_ is the spans outside that, whoever's, overlapping spans (an
  orchestrator's and its sub-agent's) counted once; _waiting_ is the other waits outside every span
  and outside that, the time nothing moved on the ticket. An orchestrator's `builder` wait under its
  builder's `build` span is working time, and the bar hatches only the human's time over the spans. An
  open span or wait runs to now while the ticket is in an active, blocked, review or approved stage and not
  archived, and to its last event otherwise.
- **Liveness**: a ticket (or lane) in an active stage, not archived nor a PR ticket, reads one of
  four states, worked out when it is read (nothing is stored or swept):
  - **Waiting on you**: it has an open `human` wait, an undecided decision card, or a blocked task
    that is the step it works next (a lane's own next step counts for the lane and rolls up into its
    parent). This is the only state that belongs in Needs you, and Needs you lists a ticket's
    entries only while it is being worked (an active, blocked, review or approved stage): a lined-up, done or
    cancelled ticket asks nothing there, though an archive request on a finished one stays
    answerable.
  - **Working**: with a span open, its lease is live or the span is younger than the lease; with
    nothing open, its lease is live and its silence is inside `stallMinutes`. The lease is refreshed
    by a heartbeat, an agent's post, a span, a hand-off or the board's own push/PR/preview event,
    and lasts ten minutes (`LEASE_TTL_MINUTES`).
  - **Lost contact**: the lease ran out while a span was still open — the agent is gone. It shows in
    its own block on the Overview, on the board card, on the ticket card and on the Roadmap, never as Stalled and
    never in Needs you; a run killed mid-phase surfaces within the lease.
  - **Stalled**: nothing is open and the last signal is more than the project's `stallMinutes` ago
    (30 by default; Settings → Stalled tickets). The silence decides before the lease does, so a
    threshold below the lease's ten minutes takes effect at once; with a threshold above it, the gap
    between the two clocks is neutral ("Nothing open"), outside Needs you.
    An open span never puts a ticket in Needs you: that is the human's turn.
- **Beating a long call**: an agent that only sends heartbeats between steps goes dark inside a
  50-minute tool call. `scripts/board-beat.mjs` (served at `/api/agent-setup/board-beat`) is wired
  around the heavy commands or as an editor hook: it posts a heartbeat on tool start, every two
  minutes while the command runs, and on tool end, so the phase stays Working without the agent
  remembering. With no command it keeps beating in the background until it is stopped. Each beat gives
  up after fifteen seconds (`BOARD_BEAT_TIMEOUT_MS`), so a board that stops answering never holds the
  wrapped command. `scripts/board-beat.test.mjs` covers it with a fake clock, a stub board and the
  script as a real process.

### Which model and CLI ran a step

Each run (a span, or a hand-off's sub-agent) keeps three facts: the **CLI** it ran in (`claude`, `codex` or
`opencode`), the **model** (the CLI's model id, such as `claude-haiku-5-5`, `gpt-5-codex` or `opus`) and the
**effort** (`low`, `medium` or `high`). Each fact says where it came from (the effort only ever as requested):

- **recorded**: read from the CLI's own session record on this machine, when the run ends or its report is
  written. It beats a requested value. Claude Code is read from its session (the ticket agent's run) and from
  the sub-agent's transcript of a helper, matched by the `runId` its brief names (`runId: <n>`). OpenCode is read
  from its store (version 2.2.7). Codex's record is not read yet, so its runs stay requested.
- **requested**: what a launcher or the agent passed: `cli`, `model` and `effort` on a span start, a hand-off or
  a heartbeat. A beat's facts reach the runs that start while its beats are live (within ten minutes of the last
  beat), and fill the agent's open run (one started within the last ten minutes) where that run has none.
  `scripts/board-beat.mjs` sends them with `--cli`, `--model` and `--effort` (or `BOARD_CLI`, `BOARD_MODEL` and
  `BOARD_EFFORT`). The launcher that starts an agent is not part of this repository: it passes these to the beat
  it runs beside the agent.

A model nobody gave or recorded reads as **unknown**; an effort or a CLI nobody gave or recorded is left out of its
line. Nothing is guessed from the agent's name or the complexity table. A helper's run never takes the briefing agent's facts. A run report takes its facts from its run only; a
model in the report's own body is not stored. Runs stored before this was kept read their model as requested.

The ticket page shows the model, effort and CLI of each step (the span's dialog and each run report) and the
ticket's last run. A requested value is marked "requested", with what that means behind an info icon in the full line;
the run list in the Reports window shows the word, and the row opens the full line.

## REST API

All routes need the board's session cookie or `Authorization: Bearer <token>` (Signing in, above),
but `/api/health` on this machine and the sign-in calls; JSON in and out. `actor` is the account's
name, or the agent token's. A backslash in a JSON string is written `\\`, so a Windows path is
`"C:\\code\\repo"`; some shells and tools collapse `\\` to `\` before sending. Where that leaves a
bad escape (`\c`) the board refuses the body (400 `body must be JSON: …`), but where it leaves a valid
one (`\t`, `\n`, `\r`, `\b`, `\f`) the string silently changes. `\u005c` survives them.

<!-- prettier-ignore-start -->
| Method       | Path                                                                                                                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET          | `/api/me`                                                                                                           | who you are `{actor, agent, role, parent, boardEnv, authOff}`: `role` human, orchestrator or worker, `parent` the name a sub-identity works under (`''` for none); `authOff` outside production only (see Test mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/actors`                                                                                                       | every name the board has seen sign in `{name, kind, role, parent, lastSeenAt}`: the human's `role` is human, an agent's its token's as last seen, a sub-identity's worker with `parent` the name it works under (MCP `list_actors`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| POST         | `/api/auth/setup/options` · `/api/auth/setup/verify`                                                                | first boot: the account (`{name}`) and its first passkey (`{device, response}`); only straight from this machine, only while there is no account (409 after, 403 elsewhere); sets the session cookie                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/auth/login/options` · `/api/auth/login/verify` · `/api/auth/logout`                                           | sign in with a passkey of the origin used (`{response}`), setting the session cookie · end this session on the server                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST         | `/api/auth/enrol-links`                                                                                             | a one-time link for another device `{expiresAt, links[]}` (15 minutes, used once; on the tailnet name and on this machine); the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST         | `/api/auth/enrol/options` · `/api/auth/enrol/verify`                                                                | that device's passkey (`{code}`, then `{code, device, response}`), on the RP ID of the origin used; sets the session cookie                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET/DELETE   | `/api/auth/passkeys` · `/api/auth/passkeys/:id`                                                                     | the passkeys `{name, rpId, createdAt, lastUsedAt, sessions}` · revoke one and end its sessions (409 for the last one of this machine); the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| GET/DELETE   | `/api/auth/sessions` · `/api/auth/sessions/:id`                                                                     | the live sessions `{passkey, rpId, createdAt, lastSeenAt, expiresAt, current}` · end one; the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST         | `/api/agent-tokens`                                                                                                 | a new agent token `{name, role?}` (the agent's name on the board, never the human's; 409 for it; `role` `orchestrator` unless `worker`): `{id, name, token, role, createdAt, expiresAt}`, the token in this answer only; it signs in for a year; the human's (an agent gets 403)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET/DELETE   | `/api/agent-tokens` · `/api/agent-tokens/:id`                                                                       | the tokens not revoked `{id, name, createdAt, lastUsedAt, expiresAt, role}`, never a token or its hash · revoke one: its next request gets 401; the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| PATCH        | `/api/agent-tokens/:id`                                                                                             | `{role}`: `orchestrator` or `worker`; the token's next request has it, and its name's `/api/actors` row at once; the human's (an agent gets 403); 404 for a revoked or unknown token                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET · POST   | `/api/host-tools` · `/api/host-tools/check`                                                                         | the last check of the tools the board runs (below) `{checkedAt, tools[]}`: per tool `name, found, path, version, ok, optional, breaks, problem, fix` (gh also `signedIn`; `optional` is true for claude, whose absence the banner leaves to the Reports page); GET waits for the startup check when it has not ended · POST checks again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET          | `/api/leftovers`                                                                                                    | what agents left running on this machine (Leftover processes, above), the human's alone (an agent gets 403): `{supported, stopOff, items[]}`, per item `pid, start` (its start time, which with the pid names it), `command` (program and script, never its arguments), `reason` (`folder-gone` or `ticket-closed`), `ticket` (`{id, title, projectId, project}` or null), `folder, startedAt, cpu` (percent of one core since it started), `memory` (bytes), `processes`; `supported` is false where a process's folder cannot be known (Windows), `stopOff` says why this board stops nothing (a preview)                                                                                                                                                                                                                                                                                                             |
| POST         | `/api/leftovers/stop` `{items: [{pid, start}]}`                                                                     | stop them, each checked again first (the human's alone; 409 on a preview): `{results: [{pid, start, stopped, reason}]}`, `reason` null or `ended`, `other-process`, `not-leftover`, `not-allowed`, `still-running`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/agent-setup` · `/api/agent-setup/skill?client=claude\|codex\|opencode`                                        | the board's URL for the Connect an agent page · the board skill as a SKILL.md (agents find their project with `find_project`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/api/agent-setup/skill?transport=rest` · `/api/agent-setup/board-mcp`                                              | the board skill for a session without the board's MCP tools, each tool's REST route in it (fetched through `PUBLIC_ORIGIN`, it names that origin) · the stdio MCP bridge, `board-mcp.mjs` (Cloud agents, above)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET          | `/api/agent-setup/session-skill`                                                                                    | the session skill (`/session`): the protocol for the agent in the human's conversation (the brief, delegation, one message shape, the close), the same text for every client, no parameters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET          | `/api/agent-setup/golden-rules-skill`                                                                               | the golden rules skill (`/golden-rules`): the rules for anything a person sees or uses, the review bundle's own `skills/golden-rules/SKILL.md` served alone for each CLI's skills folder, the same text for every client, no parameters                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET          | `/api/agent-setup/review-skills` · `?list`                                                                          | the feature-review, review-queue and todo-review skills with their agents, as a tar to extract into `~/.claude` · the paths it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/agent-setup/skill-token`                                                                                      | a short-lived download credential for the install lines `{token, expiresAt}`: about ten minutes, one scope, kept as a hash, purged when expired, never listed with the agent tokens; the board skill, the session skill, the golden rules skill and the review bundle accept it, every other route (and `/api/mcp`) gets 401; the human's (an agent gets 403)                                                                                                                                                                                                                                                                                                                                                                                                                       |
| POST         | `/api/agent-setup/skill/install`                                                                                    | `{client, kind}`: `kind` `skill` writes that CLI's board skill and the golden rules skill beside it (two `SKILL.md` files) under the home the board runs as, `review-skills` writes the review bundle into `CLAUDE_HOME`, with `node:fs` on this machine (no shell), answering `{at, files:[{path, action}]}` with each absolute path and `action` `created`, `updated` or `unchanged`; a folder it cannot write is a 500 naming it; the human's (an agent gets 403)                                                                                                                                                                                                                                                                                                                                                     |
| GET          | `/api/agent-setup/review-skills/status` · `?projectId=`                                                             | whether those files are installed as served: `{files, global, repos[]}`. `global` is the user-wide `~/.claude` of the machine the board runs on (`CLAUDE_HOME`): `{path, installTo, status, files[]}`, where `installTo` is the folder its install line targets when `CLAUDE_HOME` names one other than `~/.claude`, else null (the line installs into `~/.claude`). Each of `repos` is a repo's own `.claude` (every repo, or the project's) with its project, `repoPath`, `status` and `files[]`. A `status` is `none` (no copy; a repo then uses `~/.claude`), `current`, `outdated` or `unreachable`; each file is `{path, status}`                                                                                                                                                                                   |
| GET          | `/api/agent-setup/review-skills/diff?path=&repoId=`                                                                 | one of those files as installed against as served, line endings aside, as git shows it: `{path, status, installed, unreadable, header, hunks[]}`. `path` must be one of the bundle's (else 400/404); `repoId` reads that repo's `.claude`, none `~/.claude` (409 if it can't be read). Old side: the installed copy (`/dev/null` when `missing`); new: the served one. `unreadable`: why a copy there can't be read. Read-only                                                                                                                                                                                                                                                                                                                                                                                            |
| GET/PATCH    | `/api/settings` `{defaultAgent, previewLimit, skillsTracking}`                                                      | board-wide preferences (PATCH is the human's only); `previewLimit`: how many previews the board runs at once, 1 to 32, 8 by default; `skillsTracking`: the copy of the review skills the Connect an agent page shows, `global` (`~/.claude`, the default) or `repo` (each repo's own)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| GET/POST     | `/api/projects` · GET/PATCH/DELETE `/api/projects/:id`                                                              | projects with their `repos[]`, `stages[]` (the list has `key`, `name`, `kind` and `color` of each) and, on one project, `agents[]` and `notes[]`; `instructions` is the agents' briefing (POST with non-empty `instructions`: the human and an orchestrator only, recorded as their first change; a worker gets 403); `defaultPhases`: a new ticket's phases (GET: the list in effect, built in Implementation, Pushed, PR, CI, Preview, Summary, Merged; PATCH a list, `[]` for none, null for the built-in; the human's); `tagSuggestions`: the tags offered under a ticket's tags field (Bug, UI, Implementation, Report until changed; PATCH a list, trimmed, repeats in any casing dropped, `[]` for none; MCP `set_tag_suggestions`); GET's `usedTags`: the tags the project's tickets carry, most used first, in the casing to reuse; `layout`: the pages, cards and ticket sections shown (see Layout)    |
| GET          | `/api/projects/:id/tags?q=&include=&cursor=&limit=`                                                                 | one page of the tags the Board's tag filter lists: the suggestions, then the tags the project's tickets carry (most used first), each once in the casing to reuse: `{tags, next}`; `q` keeps those holding it in any casing, `include` a tag to put first when the project has none of that name in any casing (the one a `?tag=` link names), `cursor` the last page's `next` (null after the last page): an opaque string carrying the tags already given, so that a page repeats none and misses none when the order moves between pages, `limit` 20 by default, 50 at most (more is 50); a bad `cursor` or `limit` is a 400                                                                                                                                                                                           |
| PUT          | `/api/projects/:id/instructions`                                                                                    | `{instructions}`: replace the project's instructions, `{instructions, change}` (`change` null when the text was that already); the human and an orchestrator only, a worker (a sub-identity included) gets 403; PATCH `/api/projects/:id` with `instructions` follows the same rules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/projects/:id/instructions/changes` · `/api/instructions/changes/:id`                                          | every change of the instructions, newest first: `{oldValue, newValue, changedBy, role, state, resolvedBy, resolvedAt, revertOf, revertable}`; `state` is pending for an orchestrator's change until the human reviews it, accepted, or reverted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| POST         | `/api/instructions/changes/:id/review` · `/revert`                                                                  | mark a change reviewed (409 once reverted) · put the instructions back as they were before it, recorded as the human's own change (409 when a later change stands or the text changed since); the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|              | `stallMinutes` on GET/PATCH `/api/projects/:id`                                                                     | how long an active ticket may go without a work-timeline event before it reads as stalled (30 until changed, 1 to 1440); the human's: an agent's PATCH is a 403                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
|              | `resumeCommand`, `resumeTimeoutMinutes` on GET/PATCH `/api/projects/:id`                                            | the command the board runs to continue a ticket after the human's answer or move (Resume; empty is off, one line, at most 1000 characters) and its timeout in minutes (240 by default, 1 to 10080); the human's: an agent's PATCH is a 403                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|              | `PUT /api/projects/:id/resume-template`, `GET /api/resume/templates` | the resume template the board runs when the project has no command: `{template}` is `claude-code`, `codex-exec`, `opencode-run` or `null` (off); an agent may set it with its token, and the ones it names are the only values it takes. The list says which template's program is on this machine |
|              | `workStage` on GET/PATCH `/api/projects/:id`                                                                        | the key of the active stage work starts in: where `claim_ticket` and a status of `in_progress` or `active` put a ticket, and where a blocked ticket goes back once its last decision is answered; `null` (the default) is the first active stage, as is a chosen stage that is gone or no longer active; anything but an active stage's key or `null` is a 400; the human's (Settings → Stages, Work starts in): an agent's PATCH is a 403                                                                                                                                                                                                                                                                                                                                                                                |
| GET          | `/api/projects/:id/workflow`                                                                                        | the project's workflow `{active, fellBack, team, presets[]}` (and `tags`, the tag map; each preset also says `pickable`): the active workflow's id (a deleted one reads as `standard`, and `fellBack` is `{id}`), the names of the project's Team agents (`team`, for the picker of a node) and the presets then the project's own workflows, each `{id, label, description, custom, tweaked, tweaks, rounds, defaultRounds, order, defaultOrder, steps[]}` (`custom` is `{base}`, the preset it was copied from, for a project's own and null for a preset; a custom workflow's `order` is its list of steps) with its steps resolved (sub-steps, locks, `agent` (the role), `teamAgent` `{name, source, picked, missing}` (null for the ticket agent's own steps and the review step), effort, hand-off); a project with no git side is a 400 |
| PUT          | `/api/projects/:id/workflow-tags`                                                                                   | `{tags}`: a patch of the tag map (a tag set to a workflow id, or null to remove it; the tags it does not name stay); the answer is the map as stored; agents and the human; nothing else is accepted (a 400) |
| PUT          | `/api/projects/:id/workflow`                                                                                        | `{preset}`: the workflow the project's tickets follow (`light`, `standard`, `thorough`, `maximum`, `content` or the id of one of the project's own; anything else is a 400); the human's (an agent gets 403) |
| POST         | `/api/projects/:id/workflow/custom`                                                                                 | `{name, from}`: duplicates the workflow `from` (a preset or one of the project's own, as the page shows it) into a new one named `name` (1 to 60 characters, not a preset's name or one already in the project, in any casing); answers 201 with the overview and `created`, the new id; the human's |
| PATCH/DELETE | `/api/projects/:id/workflow/custom/:workflowId`                                                                     | `{name}` renames · deletes one of the project's own workflows (the project and tickets that used it fall back, see Workflow above); a preset's id is a 400, an unknown one 404; the human's |
|              | `workflowPreset` on GET `/api/projects/:id` (and MCP `get_project`)                              | the active workflow's id, `standard` until the human picks another or when the one it followed was deleted (then `workflowFellBack` is `{id}` of the deleted one; and `workflowCustom`, the project's own workflows); set it with PUT `/api/projects/:id/workflow`, never with PATCH |
| GET          | `/api/projects/:id/workflow/changes`                                                                                | the orchestrators' changes of the project's workflow, newest first (`state` pending, accepted or reverted; `revertable`)
| POST         | `/api/workflow/changes/:id/review` · `/api/workflow/changes/:id/revert`                                             | the human's answers to a change in Needs you (403 for an agent); a revert is 409 while a later change stands
| PUT/DELETE   | `/api/projects/:id/workflow/:preset`                                                                                | `{order?, steps?, agents?, rounds?}` replaces that workflow's saved tweaks (for a custom workflow `order` is its list of steps: leave a step out to remove it, name a kind it lacks to add it; a locked step left out or a kind that is not a step is a 400, and a body without `order` keeps the list) (`steps`: `{enabled?, effort?}` per step id; `agents`: a Team agent's name per step id or review phase id; `rounds`: 0 to 12 per complexity; a locked step switched off, an unknown step or key (an instruction text is one), an agent that is not one of the project's Team agents or a node that runs none, an order breaking a dependency or a value out of range is a 400 that saves nothing) · removes them (the preset as shipped, a custom workflow as it was made; nothing to reset is not an error); the human's (an agent gets 403) |
| GET          | `/api/projects/:id/workflow/effective?ticketId=`                                                                    | the workflow a ticket's agent follows (MCP `get_workflow`), read by agents too: the ticket's own workflow (`source` own), else the workflow of its first tag the tag map names (`source` tag, `tag` the ticket's spelling of it), else the project's active one (`source` project; `fellBack` names a deleted one the ticket named), resolved for the ticket's complexity, with its `text`; a ticket of another project is refused. With no `ticketId`, `?preset=` and `?complexity=` choose what to show (`complexity` null when none) |
| GET/POST     | `/api/projects/:id/agents` · PATCH/DELETE `/api/agents/:id`                                                         | the project's agents `{name, instructions, delegation, avatarId, character}` (writes are the human's; `character` is one of the 20 toys an agent without a picture shows); a ticket assigned to one is reserved                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST         | `/api/projects/:id/agents/defaults`                                                                                 | adds the default agents the project lacks (spec, builder, runner, env, verify, hunt, refute, intent), each with instructions and delegation notes; the human's                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET/PUT      | `/api/tickets/:id/chart`                                                                                            | the ticket's decision chart: GET answers `chart` (null without one), `text`, `sinceApproval` and `changes`; PUT `{boxes[], version?, screen?}` draws or changes it (`boxes`: a title, or `{id?, title, no?}`; at most 10, a title at most 50 characters, else 400), `version` the one it was made from: a change made since is merged, one that cannot hold beside it is a 409 (`changed-meanwhile`) |
| POST         | `/api/tickets/:id/chart/undo` · `/chart/seen` `{version}` · `/chart/ask` `{for}` · `/chart/skip-draft`              | take back your own last change; the human looked at it (clears the New and Changed marks); the human asks an agent for the `chart` or the UI `draft`; the human goes without a UI draft (403 for an agent on all but undo) |
| PUT          | `/api/tickets/:id/chart/approval` `{approved, version, draftAt}`                                                    | the human's approval of the chart and the UI draft together, of the ones they have on screen (409 when either changed since, or while the draft is not ready); `{approved: false}` takes it back (403 for an agent) |
| POST/PUT     | `/api/tickets/:id/ui-draft/start` · `/api/tickets/:id/ui-draft` `{state, version?, page?, reason?}`                 | an agent begins the UI draft and gets its steps, the ticket, the chart and the project's map in one answer (`text`); it reports `ready` or `failed` (409 `chart-changed` when the chart changed since `version`) |
| GET/PUT      | `/api/projects/:id/map` `{body, was?}`                                                                              | the project's map: where its pages, shared parts, styles and texts are, at most 4000 characters; `was` is the `updatedAt` that was read (409 when it changed since) |
| GET          | `/api/agent-setup/steps/:job`                                                                                       | the fixed steps of the agent that draws a chart (`chart`), makes a UI draft (`ui-draft`) or writes the map (`project-map`), as markdown |
| GET/POST     | `/api/projects/:id/notes` · PATCH/DELETE `/api/projects/:id/notes/:noteId`                                          | the project's notes `{label, body}`, one short fact each: `label` 1 to 60 and `body` 1 to 500 characters, trimmed (a blank or too long one is a 400 naming its field and limit, and nothing is written); in `position` order, lowest first and ties by id, a pinned note (a negative position) before the unpinned ones; anyone signed in on the project adds one, and a note's author, an orchestrator or the human changes or removes it (another worker gets 403); PATCH `{label?, body?, pinned?}`, `pinned: true` puts it above the unpinned notes and `false` moves it back after them; PATCH or DELETE of another project's note is 404; MCP `list_notes`, `add_note`, `update_note` and `delete_note`, and GET `/api/projects/:id` carries them as `notes` |
| GET/POST     | `/api/projects/:id/stages` · PATCH/DELETE `/api/projects/:id/stages/:stageId`                                       | board columns `{name, kind, color}`, kind one of `open` `active` `blocked` `review` `approved` (the human's go-ahead to merge: agents are refused it) `done` (Release too: merged, waiting for a release) `cancelled`; a kind given as a status is the first stage of it, while the board's own finishing (approving a PR review, a merged PR's ticket) lands in the last done stage; DELETE takes `?moveTo=<key>` when it has tickets (`&force=1` into a done stage past needs not merged)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| PUT          | `/api/projects/:id/stages/order` `{ids[]}`                                                                          | reorder the stages (every id, once); stage writes are the human's only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET/POST     | `/api/repos` · PATCH/DELETE `/api/repos/:id` · GET `/api/repos/:id/branches` | checkouts; POST takes `projectId` or `projectName`, PATCH `projectId` moves it, with its tickets; POST, PATCH and DELETE are the human's (403 to an agent, who adds, changes and removes its own project's repos with `POST /api/tickets/:id/repos` and `PATCH`/`DELETE /api/projects/:id/repos/:repoId`, below), but an orchestrator also moves a repo (a PATCH of `projectId` alone; a worker gets 403) |
| GET          | `/api/projects/:id/prs?refresh=1`                                                                                   | PR queue, every open PR and the ones of yours merged in the last 14 days (`waitingOn` me: others' PRs you review, others: yours; `status` pending/reviewed/on_hold/done by the reviews; `involvesMe`: one of your searches found it (authored, review requested, reviewed, assigned), false for an open PR only the repo's plain list of open PRs (the 100 most recent) found, which only All PRs shows; `requested`: GitHub still asks you to review it, what To review's Just me as reviewer shows; each choice's counter counts its pending + on hold rows; `merge`, `mergeCheck`, `ci` + `checks[]`, `latestReview`, `ticket` (the ticket its card opens: a feature ticket that names the PR, else the PR's own ticket), `tickets[]` (feature tickets only) it came from, `mergeAfter[]`: open PRs its tickets need merged first)  |
| PATCH        | `/api/prs/:id` `{hold, holdNote}`                                                                                   | park / release                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| GET/POST     | `/api/projects/:id/tickets` · GET/PATCH/DELETE `/api/tickets/:id`                                                   | tickets (`tasks[]`, `attachmentIds[]` on create, a task as a text or `{text, subtasks[]}`; `repoId` when the project has several repos; `complexity` on create and PATCH: `low`, `mid`, `high` or `max`, `mid` by default; it sets the review rounds the ticket's workflow gives for the level (Workflow, above) and the agents' effort, `low` for low, `medium` for mid and high and `high` for max; `workflowPreset` on create and PATCH: the workflow it follows instead of its project's (`light`, `standard`, `thorough`, `maximum`, `content` or the id of one of the project's own workflows; any other id is a 400), `null` for the project's); GET's `tasks` are flat, each top-level task then its subtasks, with `parentId`                                                                                                                                                                                                                                                                                                                                                                                                                        |
|              | `defaultPhases` on POST `/api/projects/:id/tickets`                                                                 | a top-level ticket starts with the project's `defaultPhases` as its tasks, a lane only with `defaultPhases: true`, none with `false`; given texts go under the first phase, `{text, subtasks}` items right after it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
|              | `repos[]` on create and PATCH · on GET `/api/tickets/:id`                                                           | the repos its work spans, `[{repoId, branch?, baseBranch?, prNumber?}]`, each of its project, none twice, at least one; the first is the primary, whose values `repoId`, `branch`, `baseBranch` and `prNumber` are (writing those writes it; a `repoId` naming another of its repos makes that one the primary with its own values, the old primary staying with its own; a `repoId` of a repo it does not span replaces the primary's repo, keeping the ticket's branch, base and PR; a `repoId` given with `repos` picks the primary from that list, a 400 `repoId: ...` when it is not in it); PATCH replaces the list, and a repo taken off stops its runs for the ticket; GET answers `[{repoId, name, branch, baseBranch, prNumber, primary}]` · `repos[]` on POST `/api/tickets/:id/claim` sets each repo's branch |
|              | `?parent=root\|<id>` on the list · `parentId` on create                                                             | lanes: a ticket's parallel sub-tickets, nested to any depth                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|              | `?lanes=1` on GET · `?keepLanes=1` on DELETE                                                                        | lanes' updates in the feed · move lanes up a level instead of deleting them                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|              | `needs[]` on create and PATCH · `force` on PATCH                                                                    | the tickets whose branches must be merged into its base first (same project, no cycles); GET returns `needs[]` with `merged` and `auto` (added by the board, below) and `neededBy[]`, the list `needs[]`. The board adds a need itself when git proves the ticket's branch holds the other ticket's unmerged commits (stacked on it, or merged it in; checked after every push or fetch and when a ticket is read, for every open ticket of the project), logs it, and drops it again when the branch no longer holds them or the other ticket was cancelled or archived without landing (one that landed stays, shown merged); a need the human removes is not added again for the same commits, only for new work taken in later; a need declared by an agent or the human is never touched, and an agent's list never removes one the board added. It sees only what git has, at its looks (a fresh listing, a ticket read, a status change), and cannot prove who owns commits two branches share once they moved apart: an agent that stacks before its ticket's branch exists or the commits are in git declares the need. A move to a done stage is a 409 (`code: needs`) while one is not merged; `force: true` (the human's only) marks it done anyway, logged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|              | `position` on PATCH · `rank` on list rows                                                                           | its place in its stage's column, 1-based (1 the top; with `status`: in the new stage; 400 when not a whole number from 1, 409 when archived); with it, `beside: {ticketId, side: "above" \| "below"}` puts it right above or below that ticket of the column as it is now, and at `position` only when that ticket has left the column (what a drag on the board sends; 400 without `position`); placed tickets first (`rank`; null: not placed), then by last update, and the list gives a stage's rows in that order. In review: the merge order the agents propose, read top to bottom (top merges first); an agent moving a ticket there places it below every open ticket it `needs`, otherwise where it should merge. Logged in the activity; a change of stage clears it, edits never move it                                                                                                                                                                                                                                                                         |
|              | `summary` on GET `/api/tickets/:id` · `tab` on its `updates[]`                                                      | the summary (`body`, `change`, `at`, `by`, `via`, `attachments`, `postId`, `versions`; `fallback: true` while none was written and the newest agent progress post stands in; null with neither) · each post's tab of the feed: `agents` for progress posts and posts made `as` a project agent; `main` for the human's posts, decision cards, questions to the human and the summary                                                                                                                                                                                                                                                                                                                                                                                                                        |
|              | `open` on PATCH to a review stage · on GET in one                                                                   | what the ticket still has open, as warnings (the move goes through): `[{taskId, ticketId, text, auto}]`, every task and subtask not done, the ticket's and its lanes' that are not cancelled, in tree order, without the Merged phase (merging is the human's); `auto: true` on a phase the board ticks (below); `[]` when nothing is left; null on GET outside a review stage and on a PR's own ticket                                                                                                                                                                                                                                                                                                                                                                                                                   |
|              | `blockedTasks` on GET `/api/tickets/:id` · on list rows                                                             | its open tasks and subtasks tagged blocked, with those of its lanes in work (a done or cancelled lane's are out, as in the rolled-up progress); `blockedNext` says whether the ticket's (or a counted lane's) next step is one of them, which is what its card shows and the summary's Needs you lists while the ticket it is on is being worked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|              | `stalled` · `lastSignalAt` · `activity` on list rows and in the summary; `work` on GET                     | `stalled`: `{since, minutes, lastAgent, lastBy, lastFrom}` when the ticket reads as stalled (Work timeline, below; `lastAgent` the name its latest event claims, the author of a post that came after it, or the assignee when no agent was heard from, `lastBy` who recorded it, `''` when unknown, `lastFrom` `'event'`, `'post'` or `'assignee'`: where `lastAgent` came from), else null; `lastSignalAt`: the latest of its events, `startedAt` and `createdAt`; `work`: `{totals, stalled, lastSignalAt, lastHeard, open: {spans, waits}}`; `activity`: `{spans, waits, lastHeard, lastClosedSpan, now}` (the open spans `{phase, agent, since}`, the open waits `{reason, agent, on, since}`, `lastHeard` as on the timeline, `lastClosedSpan` the span that ended last `{phase, agent, start, end}` or null, `now` the server's time of the read)                                                                                                                                                    |
| GET          | `/api/projects/:id/tickets?status=todo,blocked&assignee=&q=&tag=&parent=&archived=`                                 | filters (`status` takes stage keys, names or kinds; `assignee=` empty for unassigned; `parent=root` for top level; `archived=include` or `only`); a PR's own ticket is in none of them (`GET /api/tickets/:id` still reads it)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
|              | `?q=` on the list                                                                                                   | text in any casing in the `#id` (`#12` or `12`), title, instructions or thread (posts, replies); name (`#id`, title) matches first; rows say where in `match` (`id`, `title`, `body`, `post`, `reply`) and `snippet` (words around a content hit)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST         | `/api/tickets/:id/archive` · `/restore` · `/api/projects/:id/tickets/archive` `{status, ids?}`                            | archive a done or cancelled top-level ticket, its lanes with it · put it back · archive a done or cancelled stage (the human's): the whole stage, or with `ids` only those of it; over several projects `{parts: [{projectId, status, ids}]}` (Several projects at once, below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST         | `/api/projects/:id/tickets/archive-request` `{ticketIds[], as?}`                                                    | an agent asks the human to archive finished top-level tickets (MCP `request_archive`; agents only): one decision card "Archive #12, #15?" with Archive / Keep on the first ticket, not blocking, in Needs you; 409 naming each ticket that is a lane, not in a done or cancelled stage or already archived, and then no card. Only the human's Archive answer (or the orchestrator's relay of it) archives them, in the human's name, lanes with them; `archive {archived, already, skipped}` on the answer says what came off the board (every Archive answer archives again); the card's body is never edited (409)                                                                                                                                                                                                     |
| POST | `/api/tickets/:id/repos` `{name, repoPath, githubRepo, baseBranch?, as?}` (the older `/repo-request` answers the same) | an agent adds a repo to the ticket's project at once, with no card (MCP `add_repo`; returns the repo, 201): 400/409 and nothing added when the path is not an absolute path to a git checkout, its `origin` is not `githubRepo` on github.com (owner/name in any casing), the project has a repo of that name (any casing) or a repo is at that path (in any spelling); the project's activity says `added repo` under the agent's name. A decision card an older `add_repo` posted still adds the repo when answered Add (on the board or relayed), checked again; its body is never edited (409) |
| PATCH | `/api/projects/:id/repos/:repoId` `{name?, repoPath?, githubRepo?, baseBranch?}` | an agent changes a repo of its own project (MCP `update_repo`): only what changes is checked (a new name is unique in the project, a new path or `githubRepo` is the checkout check above, the repo itself not counting as another at its path); a new path makes the next look at origin's branches a first one; 400 with nothing given, 403 for another project's repo, 404 for an unknown one; a repo never moves to another project here |
| DELETE | `/api/projects/:id/repos/:repoId` | an agent removes a repo of its own project (MCP `delete_repo`), as the Repositories page's Remove does: its run configs, PR rows and their PR tickets go, tickets stay and take their next repo as primary, the checkout on disk is untouched; answers the removed repo; 403 for another project's repo, 404 for an unknown one |
| PUT          | `/api/tickets/:id/repo` `{repoId, baseBranch?}`                                                                     | moves the ticket onto another repo of its project at once, as its primary (MCP `set_ticket_repo`): its base branch becomes the repo's unless given; a repo it already spans (in `repos`) becomes the primary with its own branch, base and PR, the old primary staying among its repos; logged in its activity; a repo of another project or a PR's own ticket is 400, an unknown ticket or repo 404                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/tickets/:id/claim` `{branch?, as?}`                                                                           | assign to the caller (or the project agent it works as, or is named like) and start it; answers with the ticket row (read its `summary` with GET `/api/tickets/:id`); 409 if reserved for another agent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| PUT/GET      | `/api/tickets/:id/summary` `{body, change?, attachmentIds[], as?}`                                                  | the ticket's summary, on top of the feed's Main tab and what the Summary phase reads: each PUT writes a new version (`change`, one line, required from the second; `as` agents only), bumps the ticket and reaches the inboxes like a new post · GET: `{summary, versions[]}`, every version newest first with `body`, `change`, `at`, `by`, `via`, `attachments`; for a parent with lanes the summary is the family's gallery: every lane's result side by side (title and id, branch/PR, one line of what it does, preview link and/or screenshot file, what to try), the lanes' screenshots in `files`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET          | `/api/tickets/:id/git`                                                                                              | branch + workspaces, live from git (`repos[]`: each repo of the ticket, the primary first, with its `branch`, `baseBranch`, `info` and `pr`; each workspace with its `repo`), each with `reach` (merged/rebased/edited/unique vs its base chain; unique too while a change made in one of its merge commits is in no base) and `push`; `includes[]` (only with `?includes=1`): open tickets whose unmerged work its branch holds (their commits, or a copy of them) but that git cannot prove are theirs, so the board added no need for them (the ticket page shows each as a row with "Add as a need"; the answer is kept until a branch or a ticket changes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET/POST     | `/api/projects/:id/push` · `/api/projects/:id/push/refresh`                                                         | whether each ticket in work has its branch on origin (`push`: below), one batch of git per repo · fetch origin now, then the same                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET          | `/api/projects/:id/cleanup?reach=0`                                                                                 | closed tickets still holding workspaces, branches, worktrees or running previews, each branch with its `repo`, `reach`, `remoteReach`, `landed` (all its work is in a base), `protected` and `can` (what may be deleted: `local` by the human or an agent, `worktrees` and `remote` by the human alone); `reach=0` skips the merge checks and the uploads (`uploads: null`); `repos` says which git could not read; `uploads` counts the unattached ones                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/projects/:id/cleanup/delete` `{items: [{ticketId, branch, kind, sha, repoId?, worktrees?, seen?, accept?}]}`            | delete what closed tickets left: by the ticket's stage, the human's alone, `kind` `ticket` (all of it) or `github` (a branch only there), with `seen` what the page showed and `accept` the warnings agreed to; or their worked branches, `kind` `local`, `remote` (on origin) or `worktrees` (its worktrees, then the local branch), `sha` the commit seen, `repoId` the branch's repo (the ticket's first when left out): an agent may ask for `local` alone, and a request of theirs with anything else in it is 403 whole, as an unknown project is 404, both before anything runs; each item is checked again first, the same for agents (MCP `cleanup_delete` waits for the answer) and logged under whoever asked. Answers `202` with the running job at once (`kind` `cleanup-delete`, `total` the items, `href` the Cleanup page): it reports each item as it lands (`done`, `step` `#12 lane/47: deleted`) and ends `succeeded` with the items' outcomes in the order asked as its `result`, or `failed` with the reason; follow it with `GET /api/projects/:id/jobs` |
| GET          | `/api/projects/:id/jobs`                                                                                            | the project's in-memory jobs, newest first: `{id, kind, title, projectId, actor, total, done, state, step, reason, startedAt, finishedAt, href, result}`; `state` is `running`, `succeeded` or `failed`; the human sees every job of the project, an agent only its own there; finished ones stay ten minutes and at most twenty stand a project (the oldest finished make room); reads only; a Cleanup delete's job (`kind` `cleanup-delete`) carries the items' `{ok, outcome, reason, removed, unlinked, restore}`, in the order asked, as its `result` |
| DELETE       | `/api/jobs/:id`                                                                                                     | dismiss one job for every caller (a running one is hidden, its work goes on): `{ok: true}`; 404 for an unknown job or one the caller may not see (another project's or another agent's)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/projects/:id/notifications`                                                                                   | the bell's one list, newest first: the project's jobs, agent cards and active alerts as items `{key, source: job\|tracked\|notice\|alert, id, type?, severity: info\|warning\|problem, title, body?, href?, at, isNew, buttons, progress?, state?, group?, details?, dismissible, snoozeOptions, mutable}`, a job or card also carrying itself as `job` or `card`; an alert is on show while it is not resolved, dismissed, snoozed or muted in the project, a board-wide one included. An agent gets its own jobs and cards and no alerts; reads only |
| POST         | `/api/projects/:id/notifications/seen`                                                                              | the human marks every alert on show in the project seen: `{seen}` is how many were new; an agent gets 403                                                                                                                                                                                                       |
| POST         | `/api/alerts/:id/seen`                                                                                              | the human marks one alert seen (`isNew` false); an agent gets 403                                                                                                                                                                                                                                              |
| POST         | `/api/alerts/:id/dismiss`                                                                                           | the human dismisses one alert while its condition holds; when the condition ends the alert resolves, and it is new again if it returns (a type with sticky dismissals stays dismissed); 409 for a type that cannot be dismissed, 403 for an agent                                                              |
| POST         | `/api/alerts/:id/snooze` `{ms}`                                                                                     | the human hides one alert for `ms`, one of its `snoozeOptions` (400 otherwise): `{snoozedUntil}`; an agent gets 403                                                                                                                                                                                            |
| POST         | `/api/alerts/:id/actions/:buttonId`                                                                                 | the human runs the handler behind one of the alert's buttons of kind `action`: `{ok, message, resolved}`; an unknown button is 404, a failing handler 500 with its message, an agent 403                                                                                                                       |
| GET          | `/api/projects/:id/alert-types`                                                                                     | every alert type: `{type, idea, group, label, description, scope, muted, applies}`, `muted` for this project; the Notifications section of project settings                                                                                                                                                   |
| PUT          | `/api/projects/:id/alert-mutes/:type`                                                                               | the human mutes one alert type in the project (404 for an unknown type); an agent gets 403                                                                                                                                                                                                                     |
| DELETE       | `/api/projects/:id/alert-mutes/:type`                                                                               | the human shows the type in the project again; an agent gets 403                                                                                                                                                                                                                                               |
| GET          | `/api/projects/:id/agent-cards`                                                                                     | the project's agent cards, newest first, in the top bar beside the jobs: tracked requests (`kind: tracked`, with `request`, `total`, `done`, `state` running/succeeded/failed, `step`, `reason`, `result`, `finishedAt`; `stale: true` when a running one has not moved for six hours) and notices (`kind: notice`, with `body` and the `reason` it cannot wait); both carry `actor`, `title`, `href` and their times. The human sees every card of the project, an agent only its own and its sub-identities' (`<its name>/…`); reads only                                                                                                                                                                                                              |
| POST         | `/api/projects/:id/agent-cards` `{title, request, total?, href?}`                                                   | an agent opens a tracked card for one thing the human asked to watch (MCP `start_tracked_request`): `request` is the human's own words, required (a call without it is 400, as is a title), and makes `You asked: …` on the card; `total` makes a determinate bar; `href` is a board path or an absolute http(s) URL (anything else 400); answers 201 with the card; the human gets 403                                                                                                                                                                                                                              |
| POST         | `/api/projects/:id/agent-cards/:cardId/progress` `{done?, step?}`                                                   | an agent moves a running tracked card (MCP `tracked_request_progress`): `done` is clamped into the card's `total`, a `step` left out keeps the last one; a card that already ended or a notice is 409, another agent's, another project's or an unknown one 404; the human gets 403                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST         | `/api/projects/:id/agent-cards/:cardId/finish` `{state, result?, reason?}`                                          | an agent ends a running tracked card (MCP `finish_tracked_request`): `succeeded` needs its one-line `result` and sets `done` to `total`, `failed` needs its `reason`; a missing part is 400 and leaves the card running, a card that already ended or a notice is 409, another agent's or unknown 404; the human gets 403                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/projects/:id/agent-cards/notices` `{title, body, reason, href?}`                                              | an agent posts one important notice (MCP `post_notice`): title, body and the `reason` it cannot wait are required (400 without any, naming it), `href` as above; answers 201 with the notice, which has no progress and stays until the human dismisses it; the human gets 403                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| DELETE       | `/api/projects/:id/agent-cards/:cardId`                                                                             | the human dismisses a tracked card or notice for everybody (MCP `dismiss_notification`): `{ok: true}`, gone from every list and the badge; an agent gets 403, an unknown card or another project's 404                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET          | `/api/projects/:id/previews`                                                                                        | its tickets' previews (archived aside), running first: `{previews: [{workspace, ticket, url, check, managed, cannotStart, linkStop, running}], inUse, limit}`; `check`: the link answers (null off this machine); `linkStop`: why its server is not stoppable, null if it is; reads only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| POST         | `/api/projects/:id/previews/stop`                                                                                   | Stop all, humans only: the previews the board runs and the links it may stop (see Previews): `{stopped: [{workspaceId, ticketId, kind, port, pids?, freed?}], skipped: [{workspaceId, ticketId, reason}]}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| DELETE       | `/api/uploads/unattached`                                                                                           | delete the unattached uploads older than a day now `{deleted, bytes, failed}` (the human's)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST         | `/api/tickets/:id/tasks` `{tasks[], parentTaskId?}` · PATCH/DELETE `/api/tasks/:id`                                 | the to-do list, two levels and no more: the phases (Implementation, then the hand-off's), the concrete steps as their subtasks (`parentTaskId`: a phase, mostly Implementation); ticking a task ticks its subtasks, the last subtask ticked ticks its task; deleting a task deletes its subtasks; every task reads `auto`: true on a phase the board ticks itself (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
|              | `blocked`, `blockedReason` on PATCH `/api/tasks/:id` · on `{text, …}` items                                         | the blocked tag: the task waits on the human, the reason says what they must do (up to 500 characters, only with `blocked: true`; `blocked: false` clears both); every task reads both (`false`, `''` untagged); agents and the human alike                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
|              | ticks and the blocked tag                                                                                           | ticking a task done clears its tag, and that of the subtasks it ticks and of a parent its last subtask ticks; tagging a done task reopens it; `{done: true, blocked: true}` is a 400. A blocked task still counts as open and never moves the ticket                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| POST         | `/api/tickets/:id/workspaces` `{name, branch?, path?, agent?, previewUrl?, repoId?}` · DELETE `/api/workspaces/:id` | worktrees / sub-branches / subagents; `repoId`: the ticket's repo it is a worktree of (one of `repos`), the primary when left out                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| PATCH/GET    | `/api/workspaces/:id` `{previewUrl}` · `/api/workspaces/:id/preview`                                                | set or clear (`null`, `""`) where the branch runs for the human to try (http/https) · whether it answers: `{running, status?, checkedAt, url}`, localhost only; `managed` (the board's own preview of it) and `cannotStart` (why it would not start one, null when it would)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET/POST     | `/api/repos/:id/runs` · PATCH/DELETE `/api/runs/:id` · PUT `/api/repos/:id/runs/order` `{ids}`                      | a repo's runs (see Runs): anyone signed in reads and writes them, agents too; POST and PATCH take `{name, type, install, build, start, env, port, healthPath, copyData}` and answer 400 with the field (`name: …`, `port: …`) when one is wrong; DELETE stops it wherever it runs; each write is in the project's activity                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET          | `/api/tickets/:id/runs`                                                                                             | every run of every repo of the ticket: `{repos: [{repoId, name, branch, primary, workspace, workspaceProblem, runs: [{…run, workspaceId, state, cannotStart}]}], inUse, limit}`; `state` has `status`, `step`, `port`, `url`, `tail`, `reason`, `logs`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| POST         | `/api/tickets/:id/runs/start` · `/stop` `{repoId?}`                                                                 | Start all (every run that does not run yet) · Stop all (every one going), of one repo with `repoId`: `{results: [{repoId, runId, name, workspaceId, ok, reason, state}]}`, one refused does not stop the rest                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/api/tickets/:id/answer`                                                                                           | what the MCP tool `wait_for_answer` does (Resume): blocks until the human answers a decision card of the ticket (`?postId=`, default the newest open one; `?timeoutSeconds=`, 1800 by default, 1 to 1800) and returns `{answered: true, postId, option, label, text, by, at, message}`, at once for an answered card; `{answered: false, timedOut: true, postId, message}` at the timeout; a 409 when the ticket has no open card |
| GET          | `/api/tickets/:id/resume`                                                                                           | what the board did to continue the ticket (Resume): `{enabled, current, recent}`, `current` the row that runs, else the latest (`state` queued, running, succeeded, failed, skipped or stopped, `trigger`, `reason`, `exitCode`, `command`, `tail`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| POST         | `/api/tickets/:id/resume`                                                                                           | Resume / Retry: starts one run now (202, the row); the human's alone (403 for an agent), 409 with the reason when none starts (one runs, a live agent, resuming off)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/resume/tools`                                                                                                 | `[{id, binary, found}]`: whether the CLIs the presets name (claude, codex, opencode) are on the board's `PATH`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| POST/GET     | `/api/workspaces/:id/runs/:runId/start` · `/stop` · `/restart` · GET `/log?name=build\|server`                      | one run from that workspace: 202 building · 409 when it does not run · stop and start again · its logs; a body is never read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| POST/GET     | `/api/workspaces/:id/preview/start` · `/stop` · `/restart` · GET `/preview/log?name=build\|server`                  | the board builds and runs the workspace's worktree as a preview (see Previews) · stop it · stop and build again · its logs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| POST         | `/api/workspaces/:id/preview/link`                                                                                  | a link to the running preview through the board's origin (MCP `preview_link`): `{url, runId, expiresAt}`, `url` = `/p/<w>/<r>/?pl=…`, good for five minutes for anyone who holds it (see Previews on the board's origin); for the human's session or an agent token of the preview's project                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| GET/POST/…   | `/p/<workspaceId>/<runId>/…`                                                                                        | a running preview, proxied on the board's origin: signed in (a session of the origin, an agent token of its project, or a redeemed link), then the preview's own answer; 401 without a credential, 403 for another project's agent, 404 when stopped, 502 when it does not answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST         | `/api/tickets/:id/branch-preview` `{branch?, repoId?}`                                                              | a preview of a branch pushed from another machine (MCP `preview_branch`): fetched from the repo's origin into a detached worktree of the board's own beside the main checkout (`<checkout>-preview-<branch>`), registered as a workspace of the ticket, and the repo's preview run started there: 202 `{workspace, branch, sha, path, preview}`. Again after a push, that worktree moves to the new head and builds again. `branch` is the ticket's when left out; 404 when origin has no such branch, 409 when that folder is on a branch, has changes or is not a worktree of the repo                                                                                                                                                                                                                                  |
| POST         | `/api/workspaces/:id/preview/stop-link`                                                                             | stop the server behind the link, humans only, when it runs from the workspace's worktree (see Previews): `{workspaceId, ticketId, kind: 'link', port, pids, freed}`; 400 or 409 with why otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| POST         | `/api/tickets/:id/updates` `{body, attachmentIds[], as?, progress?, tab?}`                                          | a post on the ticket's feed (`progress` default true); `as` posts under one of the project's agents (agents only); `tab` `main` or `agents` puts it in that tab, else the board picks (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| POST/DELETE  | `/api/tickets/:id/attachments` `{attachmentIds}` · `/api/tickets/:id/attachments/:attachmentId`                     | files that go with the ticket's instructions (uploads first); `GET /api/tickets/:id` lists them as `attachments`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| POST/PUT     | `/api/tickets/:id/decisions` `{body, options[], as?, block?}` · `/api/updates/:id/decision` `{option, note?}`       | ask the human to decide (2–5 options; blocks the ticket; in Main unless `tab` says otherwise, `tab` as on updates) · the human's answer (humans only; unblocks once none is open)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| POST         | `/api/updates/:id/decision/relay` `{option, words, as?}`                                                            | the orchestrator's record of the human's answer from the chat: agents only, refused with `as`, 409 once decided                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| PATCH/DELETE | `/api/updates/:id` `{body?, progress?, tab?}` · `/api/comments/:id` `{body}`                                        | edit / delete a post or reply: its author, or the human; `tab` moves a post to that tab of the feed; a summary's versions are never edited or deleted (409)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| POST         | `/api/uploads`                                                                                                      | multipart `file`, with `annotations` when the canvas drew on it (the JSON document of shapes and notes, see Attaching files), or JSON `{path}` (local file) or `{name, base64}` → `{id, url}`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/api/uploads/:id?size=` · `/api/uploads/:id/info`                                                                     | the file (`size=small` or `screen`: a WebP copy of a picture at most 640 or 1600 px on its longest side, or the file where none is smaller) · its metadata with the local `path` (and `windowsPath` under WSL) and its `annotations`, the shapes drawn on it and their numbered notes (null when the picture was not drawn on)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET          | `/api/projects/:id/gallery?type=&from=&to=&sort=&archived=&cursor=&limit=`                                          | the Gallery: every file on the project's tickets (posts, replies under posts, instructions; not reports', agents' pictures, PRs' tickets, PR or review replies), newest first: `{total, items, next}` (`total`: how many the filters leave, null after the first page), each with `kind` (`image`, `video`, `pdf`, `docs`, `other`), `ticket {id, title}` (a lane's top one), `lane {id, title}`, `source {kind: post\|reply\|instructions, postId, commentId}`, `anchor` (the `#post-…` link) and the local `path`; `type` kinds comma-separated, `from`/`to` local days inclusive, `sort` `oldest`, `name`, `name-desc` (case-insensitive), `largest`, `smallest` or `type` (kind, then name; ties by id), `archived=include`, `cursor` the last page's `next`, `limit` 60 by default, 200 at most; MCP `list_gallery`                                                                          |
| GET          | `/api/projects/:id/roadmap`                                                                                         | the Roadmap: the top-level tickets in an active, blocked, review or approved stage (no archived or PR tickets), last updated first, each `{id, title, assignee, status, branch, updatedAt, tasks}` with its tasks in tree order (`id`, `parentId`, `text`, `done`, `blocked`, `blockedReason`) and `lanes`, its lanes not cancelled, theirs too, each with its `depth` under it; every row (ticket and lane) also has `work`, its work timeline (below)                                                                                                                                                                                                                                                                                                                                                                             |
| POST         | `/api/projects/:id/tickets/:ticketId/events`                                                                        | one work-timeline event on a ticket of that project, by `kind`: `span_start` `{phase, round?}`, `span_end` `{spanId?, phase?}`, `handoff` `{from?, to}`, `wait_start` `{reason: lock\|builder\|mcp\|human\|other, on?}` (`on`: the agent a waiting ticket's work was handed to, a delegated wait that counts as working; 1 to 80 characters), `wait_end` `{waitId?}`, `heartbeat`; each with `agent?` (who did the work, 1 to 80 characters; the caller by default) and `note?` (500 at most). 201 with what the MCP tool of that name answers; the board's own kinds (`push`, `pr`, `preview`, `merge`, `stage`) are a 400, a ticket of another project a 403, an archived one a 409                                                                                                                                     |
| GET          | `/api/tickets/:id/events`                                                                                           | `{events, timeline}`: every event of the ticket, newest first, and its timeline `{start, end, live, spans[], waits[], handoffs[], marks[], blockedStretches[], reviewStretches[] (each stay with its stage `name`), humanStretches[] (waits on the human and decision cards outside those stages), totals, lastSignalAt, stalled, lastHeard}`; `lastHeard` is the latest agent event (heartbeats included) as `{at, agent, by, kind, phase, reason, note}`, null when there is none; a wait's `on` is its agent hand-off, null when none                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/projects/:id/work`                                                                                            | `{stallMinutes, totals, tickets: [{id, totals, stalled}]}`: working, waiting and blocked-on-human time over the project's tickets and lanes (no archived or PR tickets)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET          | `/api/projects/:id/live-work?windowMinutes=`                                                                        | `{now, project, windowMinutes, stallMinutes, liveNow, recentlyActive, waitingOnHuman, inReview, recentPosts, totals}`: what is happening on one project right now — liveNow (tickets and lanes with an open span or wait, or an agent event such as a heartbeat, a post or a claim inside the window: ticket, stage, agents, phase, round, `lastHeardAt`/`lastHeardBy` (its latest event or post; `heard` is false when no agent has spoken yet, and they are then the start and the assignee), `silentMinutes`, `waitingFor`, `stalled`), recentlyActive (the rest, newest first, at most 10 and past them every stalled or lost one (its `state` empty when it has no summary), with `lastSignalAt`, `state`, and the same `agents`, `phase` and `round` of any open span: a stalled ticket is here, not live, and still names who was on it), waitingOnHuman (open decision cards, next-step blocked tasks and blocked tickets, one line each), inReview (PR, review stage, latest verdict, preview), recentPosts (the last 10, newest first) and totals; `now` is the clock every duration was measured against and `windowMinutes` is the project's `stallMinutes` unless given; an unknown project is a 404 |
| GET/POST     | `/api/comments?parentType=ticket\|update\|review&parentId=`                                                         | on a ticket: its posts (POST adds one, not progress, `tab` as on updates); else replies (`replyTo` nests; `as`, `@name` as before); a reply has no tab: it shows under its post; `pr` is refused: a PR's discussion is on its ticket                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET          | `/api/projects/:id/latest-actions`                                                                                 | the human's posts and replies no agent has addressed yet, oldest first: `{count, comments[]}`, each with its ticket (`ticketId`, `title`, `stage`, `assignee`), where to answer it (`parentType`, `parentId`), `kind` (`post` or `reply`), `id`, `text`, `attachments`, `createdAt` and `waitingMinutes`. An agent's reply under it (or, for a top-level post, a later discussion post by an agent on the ticket) takes it off; archived and cancelled tickets are left out |
| GET          | `/api/projects/:id/threads?since=` · `/api/projects/:id/inbox?since=`                                               | `{cursor, threads}` where someone spoke after the caller (with `since`, only newer) · `{count, cursor, threads, reportDue}` without bodies                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET          | `/api/projects/:id/reviews`                                                                                         | results                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET          | `/api/projects/:id/reviews/results?pr=&sha=&repoId=` · `/api/reviews/results/:id`                                   | results without summaries · one in full                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| POST         | `/api/projects/:id/reviews/results`                                                                                 | post a result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET          | `/api/summary?projectId=`                                                                                           | the Home and Overview summary, a block per project (`projectId` one, several as `3,7`, or none for every one): what waits on the human (`needsYou`; its `humanWaits`: each open wait on the human on an active ticket, `{waitId, ticketId, ticketTitle, status, assignee, parent, agent, note, since}`, none when the ticket already has an open decision card; its `blockedTasks`: each blocked task with its reason and ticket, none on a done, cancelled or archived one; its `instructionChanges`: an orchestrator's changes of the instructions not reviewed or reverted yet; its `stalled`: each stalled ticket with `lastAgent`, `lastBy` and `lastFrom` as on a ticket's `stalled`), in progress (with `blockedTasks` and `activity`: its open spans `{phase, agent, since}`, its open waits `{reason, agent, on, since}`, `lastHeard` and `lastClosedSpan`, the span that ended last, so a stall says when its work ended), done today, next, carrying over, `reportDue` (every project without `projectId`); a PR's own ticket is in none of these lists, but its decisions and threads waiting on the human are `needsYou` rows (`prTicket: true`); `needsYou.reviews` and `needsYou.waitingLong` list each family (a top-level ticket and its lanes) once: the top-level ticket's row, never its lanes as separate items. Approving a top-level ticket with lanes closes its non-closed lanes into the last done stage; a parent with lanes carries the family's one hand-off (its summary is the gallery of the lanes' results side by side, the lanes' screenshots in its files) and its lanes do not sit in review on their own                                          |
| GET          | `/api/daily?date=YYYY-MM-DD&projectId=`                                                                             | the day's activity, every write in order (one project's with `projectId`; with several, or `all`, also `reports`: where each one's report stands)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET/PATCH    | `/api/projects/:id/report-settings`                                                                                 | how the project's report is made: `prompt`, `template` (headings in order; `""` is the default), `enabled` (on/off; the schedule is kept while off), `cadence` `daily` (on `workdays`, ISO 1–7) · `weekly` (on `weekday` 1–7) (`off` still taken as `enabled` false), `shiftStart`–`shiftEnd` (HH:MM; due at the end), `alertMinutes`, `format` `text`/`file`; `pending` agent changes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET          | `/api/projects/:id/report-settings/changes?field=` · `/api/report-settings/changes/:id`                             | every change of the prompt or template, newest first, with the old and new value and who · one                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| POST         | `/api/report-settings/changes/:id/accept` · `/revert`                                                               | keep an agent's change · put the field back as it was (humans only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| GET/POST     | `/api/projects/:id/reports?from=&to=` · `{period?, body?, attachmentIds[]}`                                         | periods newest first with `status` done/missing/upcoming/off, the latest report, `generating` and `generateError` · post one (a newer version; the old ones are kept)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| POST         | `/api/projects/:id/reports/generate` `{period?}`                                                                    | claude writes the period's report (the current one by default) from the prompt, the template and the activity; 409 while it runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET          | `/api/projects/:id/reports/:period`                                                                                 | every version posted for a period, newest first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET          | `/api/reports/overview?date=` · `/api/report-due`                                                                   | every project's report for the period holding `date` · `{items}`: the reports due soon or missing now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET          | `/api/projects/:id/pushed-today`                                                                                    | commits and lines that reached origin today, by repo and branch (and ticket)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| \*           | `/api/mcp`                                                                                                          | MCP streamable HTTP; tools mirror the rows above                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
<!-- prettier-ignore-end -->

### Several projects at once

The reads below take several projects where they take one's id: `/api/projects/3,7/tickets` answers for
projects 3 and 7, `/api/projects/all/tickets` for every one. The ids go in any order, repeats count once; one
of a project that is gone is dropped, a list with none left is a 404, and anything else (`all,3`, `0`, `3,`) is
a 400. A single id answers as in the table above.

- **The answer** names `projects` (`{id, name}`, the ones it is about), `leftOut` (the picked ones that hide
  this page in their layout, or have no such page for their kinds; when every one does, all are answered and none
  is left out) and `errors` (`{projectId, project, error}`: a project that failed, the others' rows being there).
  Every row has its `projectId`.
- **Lists** (`tickets`, `prs`, `roadmap`, `jobs`) come as `{items, projects, leftOut, errors}`, in the one
  order each list has. `cleanup`, `gallery`, `previews` and `push` keep their own fields beside those three, the
  gallery's `cursor` going on over all the projects. `tags` is one page of the tags of all, `{tags, next}`.
- **`prs`** answers from the stored rows at once and reads the stale queues from GitHub behind it, a few projects
  at a time: `refreshing` lists the ids still being read. `?refresh=1` waits for all of them.
- **`GET /api/projects/3,7`** (or `all`) is what each project holds: `items` of
  `{id, projectId, name, kinds, principalKind, agents, workflow, repos, folders, instructions}`, with
  `agents` as `{id, name, avatarUrl, character}`, `workflow` as `{id, name, custom}` and `instructions` as
  `{empty, changedAt, changedBy}`. `?page=nav.agents` (a menu page's layout id) leaves out the projects
  without that page.
- **`GET /api/summary?projectId=3,7`** has a block per project and `errors`.
- **`GET /api/daily?projectId=3,7`** has the activity of all of them and `reports`, a row per project:
  `{projectId, project, enabled, cadence, period, label, status, due, postedAt, versions}`.
- **Writes** are one project's and refuse a list and `all` with a 400, but for two of the human's.
  `POST /api/projects/3,7/previews/stop` stops the previews of the projects the page shows.
  `POST /api/projects/3,7/tickets/archive` takes `{parts: [{projectId, status, ids}]}`, archives exactly those
  tickets that are still in that stage, and answers `{ids, projects, leftOut, errors}`.

## Development

```
pnpm dev             # in a worktree: a copy on the first free port from 47101 with its own data (data/dev, a copy of the board's; --fresh copies again); refused in the main checkout
AUTH=off pnpm dev    # the same with sign-in off: you are the human (Test mode, above)
pnpm typecheck       # tsc
pnpm lint            # oxlint
pnpm format          # prettier
pnpm test            # vitest (path mapping, actors, PR status, …)
pnpm test:e2e        # Playwright against a built board in test mode (Testing, below)
pnpm check:migrations # the drizzle folder and its journal agree
pnpm check:i18n     # every text in every language, no English left in a component (Language, above)
pnpm bench           # in a worktree: the benchmark (Benchmark, below)
pnpm db:generate     # after editing src/db/schema.ts; migrations in ./drizzle apply at boot
pnpm desktop:package # the installer or Linux packages and the unpacked app in desktop/dist (The desktop app, above)
pnpm desktop:smoke   # runs the unpacked app from a temp folder and checks it (Testing, below)
```

`src/server/git.ts` is the only place that spawns `git`/`gh`, and every command in it is a read, but
for `git fetch --prune origin`, which only refreshes the checkout's copy of origin's branches.

## Testing

- **Unit** (`pnpm test`): vitest, `src/**/*.test.ts`, `scripts/**/*.test.mjs` and
  `desktop/**/*.test.mjs`. Server tests open their own SQLite in a temp folder; the S3 ones run only
  with `S3_TEST_ENDPOINT` set (CLAUDE.md).
- **End to end** (`pnpm test:e2e`): Playwright, `e2e/`. It builds the board into `.output-e2e`
  (never `.output`, so a preview running from the same worktree is left alone) and starts it in test mode (above) on
  a free loopback port above 47140, with its data and a scratch git repo (a bare repo beside it is
  its origin) in a temp folder. Global setup seeds a project through the REST API; each test makes a
  project of its own. The browser is the human (no `X-Test-Actor`); tests call the API as
  `human:enrique` or `agent:claude` to set things up and to check what agents may do, and make the
  branches they need in the scratch repo. What no API can do, putting a moment in the past (work
  started yesterday, an upload a day old), they write to the run's throwaway database
  (`e2e/db.ts`). A full page load waits for hydration before the test goes on. Failures keep a
  screenshot and a trace under `test-results/`, and `playwright-report/` has the HTML report
  (`pnpm exec playwright show-report`). First run: `pnpm exec playwright install chromium`.
  `E2E_SKIP_BUILD=1` reuses the last build; `E2E_PORT` picks the port.
- **Migrations** (`pnpm check:migrations`): new files are `drizzle/YYYYMMDDHHMMSS_slug.sql`, written by
  `pnpm db:generate` (the older `NNNN_*.sql` files stay as they are, up to 0066). Every file has a journal
  entry and every entry its file; `when` is unique across the journal and each tag is listed once. The server applies every
  entry it has not applied, in journal order, so a migration merged after a later one still runs.
- **Desktop app** (`pnpm desktop:smoke`, after `pnpm desktop:package`; `--app <folder>`, `--port`,
  `--screenshot <png>`, `--busy-screenshot <png>`, `--data-dir-screenshot <png>`,
  `--app-folder-screenshot <png>`, `--unwritable-screenshot <png>`): copies the unpacked app (or
  `--app`, an installed one) to a temp folder and runs it there with its own settings folder and
  data, the platform's passkeys stood in for by Chromium's virtual authenticator. It checks that the
  board answers `/api/health`, that the window opens on `/setup` on the fresh data and setup signs it
  in, that the signed-in window makes an agent token, that a project made through the API with it
  survives a restart (the window still signed in), that a second launch brings the first window back, that Quit frees the port, that
  `config.env`'s `PORT` and `DATA_DIR` are used, that a busy port (on loopback or on every interface)
  and a `DATA_DIR` or `AGENT_BOARD_HOME` that cannot be made or written are reported in a dialog
  that ends the app, that a server killed while the app runs is started again on the same port with
  no dialog, and one that then fails on every start ends in the stopped board's dialog after the
  restarts' cap, and that a second launch after a failure is harmless; with `REMOTE_BOARD_URL` set, that
  the window shows a stand-in board on loopback while no local server is started, nothing answers on the
  local `PORT`, no `DATA_DIR` is made and a taken local `PORT` is no error, that an address nothing
  answers is named in the window and reached by itself once it answers, and that `config.env` keeps the
  address across a restart. On Linux (under a
  display: `xvfb-run -a`) it also checks that nothing of the app runs after Quit, that the server
  gets the login shell's PATH (a `.bashrc` in a stand-in home), that Start at login writes and removes
  the autostart entry, and that closing the window with no tray host ends the app and its server; its
  dialogs are checked on stderr, and the app is then killed. It never runs on 47100 or the live
  `data/`. `desktop/linux/install-test.sh` checks an installed package in a throwaway container of its
  distribution (the smoke test on the installed folder, the desktop entry and icons, the XDG folders,
  the WM_CLASS, uninstalling), and `desktop/linux/docker-test.sh` runs the build and all of it in
  Docker (Install, Linux). `desktop/linux/floor-test.sh <deb> <Node build of better-sqlite3>` installs the
  .deb in an Ubuntu 20.04 container, starts its server headless and checks `/api/health`, then reproduces
  the GLIBC failure the floor prevents: a Node build whose prebuild needs more than glibc 2.31 (Node 26's needs GLIBC_2.34; Node 24's needs 2.29 and loads on Ubuntu 20.04), so the server must not start.
  On Windows the same packaging step (`pnpm desktop:package`) reads the DLL imports of every native module (its import table; delay-loaded imports are not read)
  (`desktop/peImports.mjs`) and fails on one that is not KERNEL32 or the C runtime: a prebuilt binary is
  downloaded there too, from GitHub, and this catches a module that imports a DLL the app does not ship with; it does not catch a newer function inside KERNEL32, which is not a DLL name.
- **CI** (`.github/workflows/ci.yml`, on pull requests and pushes to `main`): `quick-checks`
  (typecheck, lint, migrations, unit tests), and beside it `build`, then the e2e suite on Chromium in four
  parts (`e2e`), each on a machine of its own. `check` passes only when all of them did and every test of the
  suite ran in exactly one part (`scripts/ci-check.mjs`); its summary has the time of each part. When a part
  fails, its Playwright report and traces are the `playwright-report-<part>-attempt-<n>` artifact, and
  "Re-run failed jobs" runs only that part and `check` again. Another job, `desktop` on
  `windows-latest`, builds the installer, runs the desktop smoke test on the unpacked app and on the
  app as the installer puts it (then uninstalls it), and uploads the installer as `agent-board-setup`.
  And `desktop-linux`, on `ubuntu-24.04`, builds the Linux packages, smoke-tests the unpacked app
  under Xvfb, installs and checks the .deb in Debian, the .rpm in Fedora, the pacman package in Arch
  and the AppImage in Ubuntu (containers), and uploads the four as `agent-board-linux`.

## Benchmark

`pnpm bench` measures a checkout so a change can be compared before and after on the same machine.
Run it in a worktree: it refuses the main checkout (the live board), as target and as where it runs.

```
pnpm bench                                   # everything, both datasets, 3 runs (about 25 minutes)
pnpm bench --quick                           # one short pass, to see that it works
pnpm bench --sections server,mcp --runs 5    # only what a change touches
pnpm bench --server dev                      # vite dev, as the live board runs, instead of the build
pnpm bench --target ../agent-board-main --label main   # another checkout, e.g. a worktree of main
pnpm bench compare <before.json> <after.json>          # every metric, before and after
pnpm bench --help                            # every flag
```

It builds the target into `.bench/build/<folder>` (never `.output`) and starts the build in test mode
on `127.0.0.1`, on a free port from 47200 (never 47100), with a data folder of its own in
`.bench/work`, once per run so the runs are independent. A server counts as its own only when the
preload in its process reports the health check; when another process holds the port (another bench
run took it between the probe and the start), it starts again on the next free port. Two datasets:
`live-copy`, a backup of the main checkout's `data/board.db` and its uploads (skipped where there is
none; its repos are the real checkouts, so the PR queue calls `gh` and the push state fetches origin,
as the board does), and `generated`, a large board written from a seed (`--scale`, `--seed`: 20
projects, about 2,700 tickets with lanes, 22,000 posts, 20,000 replies, 2,000 attachments and 45,000
activity rows at scale 1) with a git repo and a bare origin for its projects.

The generated dataset gives the same answers at any hour: the board counts by the server's local day
(today's activity, work carried over, reports due) and by whole days of elapsed time (stalled work,
PRs merged in the last 14 days), so its rows are laid out on the local day it is written on, each
day's rows in that day's first minute, with half a day of work today. Within the first minute after
midnight it waits for that minute to pass. Days of a daylight saving change are not 24 h long, so to
keep every row on its calendar day and as many whole days old until midnight, the rows of the days up
to the day the clocks went back go an hour after their midnight, and on the day the clocks go back and
for the 60 days after they go forward it waits until 1:01 to write the dataset. When the day changes during a run, the dataset is
written again for the new day before the next server starts, and a run that went past midnight is run
again (the summary says so). What it cannot keep the
same is a date written out in words, such as a report period's label (`Sun, Oct 4`), and how long ago
today's rows were, so compare runs of different days with that in mind.

Sections (`--sections`): `server` (p50/p95 of the hot endpoints after a warm-up, the first request
apart, SQL statements and child processes per request), `mcp` (size and latency of the main tools'
results, as an agent), `bundle` (JS and CSS each route downloads on a cold load, raw and gzip, sized
from the build), `load` (cold first loads in Chromium: TTFB, DOMContentLoaded, load, hydration, data
shown, requests and bytes), `nav` (client-side navigations until the destination shows), `idle`
(requests per minute of pages left open, per API path) and `memory` (RSS and heap under a steady
request load, once per dataset). The counts per request come from `scripts/bench/preload.mjs`, which
the harness loads into the server it starts (`node --import`); the board has no switch for it. Under
`--server dev` the server code runs in a worker thread out of its reach, so those counts are n/a there,
and there is no bundle section.

Results go to `.bench/results/<time>-<sha>[-label].json` (every run's value of every metric, its
median and range) and `.md` (the summary, also printed), with the machine, the commit and the settings.
`compare` flags a change as beyond noise when the ranges over the runs do not overlap. The server and
browser it started stop when it ends, fails or is interrupted.

## Pushed or not

A branch's `push` (on `GET /api/tickets/:id` for the ticket and its workspaces, on
`/api/tickets/:id/git` for every branch, and per ticket on `/api/projects/:id/push`) is
`{state, ahead, behind, checkedAt}` (`into` on `merged`): `pushed` (green; origin has every commit, `behind` counts what it
has on top), `ahead` (red; `ahead` commits only here), `local-only` (red; no such branch on origin),
`merged` (no such branch on origin, and merged into origin's copy of the ticket's base, `into`: its PR
was merged and the branch deleted; a branch cut from the base and never committed to stays `local-only`),
`remote-only` (only on origin, e.g. after cleanup) or `none` (no branch, or it exists nowhere). It is
read from the checkout's `origin/*` refs, so the board fetches each repo in the background at most
every 5 minutes (never prompting, never holding up a request); `checkedAt` is the last fetch, and
the refresh action fetches at once. The board pushes nothing but the deletions on GitHub the human
confirms on the Cleanup page.

**Phases the board ticks.** A top-level task named Pushed, PR, CI, Preview, Summary or Merged
(trimmed, any case; a subtask of that name is an ordinary task, and a project's own phase of one of
those names becomes one) follows a fact, and reads `auto: true`:

- Pushed: the ticket's branch is `pushed` (origin may be ahead), `remote-only` or `merged`;
- PR: the PR it names with `prNumber`, else the newest on its branch, is open or merged in the PR
  queue (closed without merging unticks it; a PR the queue never saw is no PR);
- CI: that PR's checks pass, or a comment on it whose first line is `CI run locally: green` names a
  7 to 40 character prefix of its head SHA (`CI run locally: green on <sha>`; stored per PR at each
  refresh as `local_ci_sha`), so a new push unticks it;
- Preview: one of the ticket's own workspaces has a preview the board runs, or a link that answers
  (one off this machine is taken on trust);
- Summary: an agent (not the human) wrote a version of the ticket's summary at or after the branch's
  last commit (`git log -1` on the local branch, else origin's; without a branch, or when git cannot
  tell, since work started), so a new commit unticks it until the summary is rewritten. A ticket that
  never had a summary goes by an agent's progress post since then;
- Merged: the PR is merged, or the branch is `merged`.

The board reconciles them on every ticket read, on the project's push poll
(`/api/projects/:id/push`) and after each PR refresh, writing only the ticks that differ, each logged
as `board`. A fact it cannot read (git cannot list the refs, no repo, PRs never refreshed) changes
nothing, and once Merged holds or the ticket is in a done stage it only ticks, never unticks.
Archived tickets and PR tickets are left alone. `PATCH /api/tasks/:id` with `done` on one, or
`blocked: true` on a done one, is a 400 naming the phase and its rule, for the human and agents
alike (MCP `set_task_done` and `update_task` too); rewording or removing it still works. A ticket
seeded before Merged was built in gets it once, at the end (before a Hand-off post task, if one
exists), when it has the other phases and its project's list has Merged (`merged_phase_checked`
remembers it was looked at). Summary joined the built-in phases later: migration
`0042_summary_phase` added it, unticked and right before Merged, to every ticket still at work that
has the other phases, and to a project's stored list equal to the old built-in one. What a move to
review answers with (`open`) leaves Merged out.

**Pushed today** (`GET /api/projects/:id/pushed-today`) counts what reached origin on the local day:
each time the board reads a checkout's copy of origin's branches it records which of them moved
(old sha to new sha; the first look at a repo only notes where they are, and one that finds origin
empty after the board's own fetch is a look too, so a new repo's first push counts; a listing where
every branch the board knew is gone at once records nothing, so their coming back is no move). Each of
the day's moves brings the commits that no tip origin had since local midnight reaches: where its
branches stood when the day began and every tip a move set before this one, branches deleted or gone
since included, so a branch deleted and pushed again as it was brings nothing. They count once each,
under the first branch that brought them, whenever they were written. Merge commits do not count.
Lines added and removed are their `git diff --shortstat`. The answer is
`{date, commits, added, removed, checkedAt, repos}`, each repo with its `branches` (and a branch's
`ticket` when it is one's); the Daily page shows it green, or grey when nothing was pushed. What
the commits are is kept by their shas, so reading it again asks git nothing new; pushes made while
the board was not reading the repo count on the day it next does.
