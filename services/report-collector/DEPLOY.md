# Deploying the report collector

The collector receives bug and crash reports from the desktop app and from boards that the person turned reports on
for. It keeps them 30 days (at most 500 MB), groups them (at most 20,000 groups), and shows the groups on a page
behind a token. Each board's Bug Found job turns a new group into a ticket, at most 20 in any 24 hours. Anyone who can
reach the collector can send a report, so a ticket's text is untrusted and says so. It runs in one container of at
most 64 MB, behind Traefik.

## 1. Get the files onto the server

Clone the repository on the server (or copy the whole repository). The container is built from the repository root,
because it uses `desktop/app/reports.mjs`, the module the boards share. Only these folders are needed:
`services/report-collector/` and `desktop/app/`.

```
git clone <repository-url> agent-board
cd agent-board/services/report-collector
```

## 2. Create `.env`

```
cp .env.example .env
openssl rand -hex 32            # paste the output as REPORTS_PAGE_TOKEN
nano .env                       # set REPORTS_HOST to the name you chose, and REPORTS_PAGE_TOKEN
```

`REPORTS_PAGE_TOKEN` must be at least 32 characters. It opens the page and is the token the boards read with (step 5).
Keep `.env` out of git and readable by the operator only (`chmod 600 .env`).

## 3. Create the DNS record

In your DNS provider, add a record for `REPORTS_HOST` that points to the server: an `A` record (and `AAAA` for IPv6)
to the server's address, or a `CNAME` to the server's own name, as your setup has it. Wait until it resolves
(`dig +short REPORTS_HOST` shows the server). Traefik then requests the certificate by itself.

## 4. Start it

```
docker compose up -d --build
docker compose ps                       # the collector is "healthy" after about 10 s
curl -fsS https://<REPORTS_HOST>/healthz     # {"ok":true}
docker stats --no-stream                # MEM USAGE stays under 64 MiB
```

The image runs on Node 24. The heap is capped at 40 MB in the command, so the process stays inside the container's
64 MB limit (`mem_limit`). If `docker stats` shows it near the limit, lower `REPORTS_MAX_BYTES` rather than raising
the limit: the cap is the reports' disk size, not memory.

## 5. Open the page and point the boards at it

Open `https://<REPORTS_HOST>/reports` and sign in with `REPORTS_PAGE_TOKEN`. The session is kept in an HttpOnly cookie
for 30 days; "Sign out" ends it.

Each board that should announce groups as tickets needs two settings in its environment (the board's `.env`, and for
the desktop app its `config.env`, which is where the app reads them):

```
REPORTS_URL=https://<REPORTS_HOST>
REPORTS_TOKEN=<the same value as REPORTS_PAGE_TOKEN>
```

The board reads the collector with `REPORTS_TOKEN` as a Bearer token. Using the page token for that is deliberate: the
board is the only machine reader, and one secret is simpler to rotate. Restart the board after you set them
(`pnpm stop`, `pnpm start`). A board sends its reports only once the person has turned reports on in Settings; a
desktop app does the same. `REPORTS_URL` alone is enough for a desktop app to send reports; the Bug Found job needs
the token on the board that holds the tickets.

Each board keeps its own list of announced groups. A board sends its own id, made once and kept in its data folder
(`reports/board-id`), with its requests, and the collector keeps the announcements per id: several boards can share
one collector and token, and each makes its ticket for every new group. A copy of a data folder on another
machine, or at another path, makes an id of its own; a copy at the same path on the same machine keeps the id, so
remove its `reports/board-id` file first. A board that sends no id (an older build)
shares one flag with the other boards that send none, so it still gets every group, though a board with an id may
already have made a ticket for it.

## 6. Rotate the token

```
openssl rand -hex 32
```

1. Put the new value in `.env` as `REPORTS_PAGE_TOKEN`, then `docker compose up -d` (the container restarts with it).
2. Put the same value in each board's `REPORTS_TOKEN`, then restart the board.
3. Old sessions stop working at once: the cookie is derived from the token.

## 7. Check the disk and memory budget

```
docker compose exec collector du -sh /data      # the reports database and its write-ahead log
df -h /                                         # what is free on the server
docker stats --no-stream                        # memory of the container
```

Retention runs when the container starts and then every hour: reports older than `REPORTS_RETENTION_DAYS` (30) are
deleted, and while the stored bytes (the reports, the groups' titles and samples, and each board's mark of a group)
are over `REPORTS_MAX_BYTES` (500 MB), the oldest reports are deleted, then the oldest marks. The groups and their counts are kept; a group's sample is at most 4 KB.
The store keeps at most 20,000 groups: a new group past that replaces the least recently seen one, with its sample.
A group keeps its last 20 versions. The groups are never deleted to fit `REPORTS_MAX_BYTES`, so a cap below what the
groups and their marks alone take is exceeded by them; the default cap holds 20,000 samples. The page lists the 500 most recently seen
groups and says how many it leaves out, and the boards' Bug Found job reads at most 200 new groups a pass, so the
lists stay inside the 40 MB heap however many groups the store keeps.

## 8. Stop it, or remove it

```
docker compose stop          # stop; the data stays
docker compose up -d         # start again
docker compose down          # remove the container; the data volume stays
docker compose down -v       # remove the container AND every stored report (irreversible)
```

## Logs

```
docker compose logs --tail 100 collector
```

The token is never written to the logs.
