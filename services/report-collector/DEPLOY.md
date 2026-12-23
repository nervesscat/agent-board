# Deploying the report collector

The collector runs on the **8 GB server** that hosts the other self-hosted services. (The old 1 GB droplet is
retired: it is being turned off, nothing runs there, and nothing is deployed to it.) It is one container of at
most 64 MB behind that server's reverse proxy: Caddy on the 8 GB server, or Traefik where a server has one. The
compose file carries labels for Traefik and joins the proxy's Docker network under the alias `report-collector`,
so either proxy can reach it. There is no systemd unit: `compose.yml` starts the container again after a crash or
a reboot.

Deploying happens over SSH from the machine the operator or agent works on. The server needs Docker with the
Compose plugin and the reverse proxy it already runs; nothing else has to be installed there.

## 0. What the deploying agent needs

- **SSH access to the 8 GB server.** An SSH key whose public half is in `~/.ssh/authorized_keys` on the server for
  the deploy user (`root`, or a user in the `docker` group), and the server's host key accepted. Check it first
  with `ssh -o BatchMode=yes <user>@<server> true`: it must exit 0 without a prompt. `Permission denied (publickey)`
  means the human still has to add the key. Do not retry a failed login in a loop: a host can ban a client after
  several failed attempts.
- A checkout of this repository at a commit that has `services/report-collector/` and `desktop/app/reports.mjs`
  (this branch until the merge is on the branch the deploy clones).
- The name of the reverse proxy's Docker network on that server, and how to validate and reload the proxy (Caddy:
  `caddy validate` and `caddy reload` inside its container; Traefik: nothing, the compose labels do it).
- Access to the DNS record for `REPORTS_HOST`.
- Each board's `.env` (and the desktop app's `config.env`) and permission to restart it, for step 6.
- `ssh`, `rsync` (or `git` on the server) on the machine the agent works from.

Every command below runs on the server, in the collector's folder, except the copy in step 1, which runs on the
agent's machine.

## 1. Get the files onto the server

The collector is built from the repository root, because the image uses `desktop/app/reports.mjs`, the module the
boards share. Only `services/report-collector/` and `desktop/app/` are needed. From the agent's machine, copy the
checkout (the branch, or the merge that contains the collector), leaving out what the build does not need:

```
rsync -a --delete \
  --exclude .git --exclude node_modules --exclude data --exclude '.output*' \
  <checkout>/ <user>@<server>:/srv/agent-board/
```

Or clone on the server and check out the commit that has the collector:

```
git clone <repository-url> /srv/agent-board
git -C /srv/agent-board checkout <branch-or-commit>
```

Then:

```
cd /srv/agent-board/services/report-collector
```

## 2. Create `.env`

```
cp .env.example .env
openssl rand -hex 32            # paste the output as REPORTS_PAGE_TOKEN
nano .env                       # set REPORTS_HOST, REPORTS_PAGE_TOKEN and REPORTS_PROXY_NETWORK
chmod 600 .env
```

`REPORTS_PAGE_TOKEN` must be at least 32 characters. It opens the page and is the token the boards read with
(step 6). `REPORTS_PROXY_NETWORK` must name an existing Docker network the reverse proxy is on; on the 8 GB
server it is the Caddy stack's network:

```
docker ps --format '{{.Names}}' | grep -i caddy
docker inspect <caddy container> --format '{{range $k := .NetworkSettings.Networks}}{{$k}} {{end}}'
```

Keep `.env` out of git and readable by the operator only.

## 3. Create the DNS record

In the DNS provider, add a record for `REPORTS_HOST` that points to the server: an `A` record (and `AAAA` for
IPv6) to the server's address, or a `CNAME` to the server's own name, as the setup has it. Wait until it resolves
(`dig +short REPORTS_HOST` shows the server). The reverse proxy requests the certificate by itself.

## 4. Point the reverse proxy at the collector

The collector listens only on the proxy's Docker network (no host port), at `http://report-collector:8080`, so the
proxy needs a route to it.

**Caddy (the 8 GB server).** Add a site block to the proxy stack's Caddyfile, or to a file its `import` reads (both
paths belong to that stack, not to this repository), then validate and reload without a restart:

```
reports.example.com {
    reverse_proxy report-collector:8080
}
```

```
docker compose exec <caddy service> caddy validate --config /etc/caddy/Caddyfile
docker compose exec <caddy service> caddy reload --config /etc/caddy/Caddyfile
```

Run those two from the proxy stack's folder, where its `compose.yml` is.

**Traefik.** Nothing to add: the labels in `compose.yml` route `REPORTS_HOST` to port 8080 over
`REPORTS_PROXY_NETWORK`, with `TRAEFIK_CERT_RESOLVER` for the certificate, once the container is up.

## 5. Start it

```
docker compose up -d --build
docker compose ps                       # the collector is "healthy" after about 10 s
curl -fsS https://<REPORTS_HOST>/healthz     # {"ok":true}
docker stats --no-stream                # MEM USAGE stays under 64 MiB
```

The image runs on Node 24. The heap is capped at 40 MB in the command, so the process stays inside the container's
64 MB limit (`mem_limit`). The 8 GB server has far more memory than that, but the cap is deliberate: it is the
collector's whole footprint, and a report is at most 64 KB. If `docker stats` shows it near the limit, lower
`REPORTS_MAX_BYTES` rather than raising the limit: the cap is the reports' disk size, not memory.

## 6. Open the page and point the boards at it

Open `https://<REPORTS_HOST>/reports` and sign in with `REPORTS_PAGE_TOKEN`. The session is kept in an HttpOnly
cookie for 30 days; "Sign out" ends it.

Each board that should announce groups as tickets needs two settings in its environment (the board's `.env`, and
for the desktop app its `config.env`, which is where the app reads them):

```
REPORTS_URL=https://<REPORTS_HOST>
REPORTS_TOKEN=<the same value as REPORTS_PAGE_TOKEN>
```

The board reads the collector with `REPORTS_TOKEN` as a Bearer token. Using the page token for that is deliberate:
the board is the only machine reader, and one secret is simpler to rotate. Restart the board after you set them
(`pnpm stop`, `pnpm start`). A board sends its reports only once the person has turned reports on in Settings; a
desktop app does the same. `REPORTS_URL` alone is enough for a desktop app to send reports; the Bug Found job
needs the token on the board that holds the tickets.

Each board keeps its own list of announced groups. A board sends its own id, made once and kept in its data
folder (`reports/board-id`), with its requests, and the collector keeps the announcements per id: several boards
can share one collector and token, and each makes its ticket for every new group. A copy of a data folder on
another machine, or at another path, makes an id of its own; a copy at the same path on the same machine keeps the
id, so remove its `reports/board-id` file first. A board that sends no id (an older build) shares one flag with the
other boards that send none, so it still gets every group, though a board with an id may already have made a
ticket for it.

## 7. Rotate the token

```
openssl rand -hex 32
```

1. Put the new value in `.env` as `REPORTS_PAGE_TOKEN`, then `docker compose up -d` (the container restarts with
   it).
2. Put the same value in each board's `REPORTS_TOKEN`, then restart the board.
3. Old sessions stop working at once: the cookie is derived from the token.

## 8. Check the disk and memory budget

```
docker compose exec collector du -sh /data      # the reports database and its write-ahead log
df -h /                                         # what is free on the server
docker stats --no-stream                        # memory of the container
```

Retention runs when the container starts and then every hour: reports older than `REPORTS_RETENTION_DAYS` (30)
are deleted, and while the stored bytes (the reports, the groups' titles and samples, and each board's mark of a
group) are over `REPORTS_MAX_BYTES` (500 MB), the oldest reports are deleted, then the oldest marks. The groups
and their counts are kept; a group's sample is at most 4 KB. The store keeps at most 20,000 groups: a new group
past that replaces the least recently seen one, with its sample. A group keeps its last 20 versions. The groups
are never deleted to fit `REPORTS_MAX_BYTES`, so a cap below what the groups and their marks alone take is
exceeded by them; the default cap holds 20,000 samples. The page lists the 500 most recently seen groups and says
how many it leaves out, and the boards' Bug Found job reads at most 200 new groups a pass, so the lists stay
inside the 40 MB heap however many groups the store keeps.

## 9. Stop it, or remove it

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
