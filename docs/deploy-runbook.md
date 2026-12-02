# Overseer Kamal deployment

This runbook prepares Overseer on `94.247.128.103` without switching public
traffic or migrating production data until those steps are explicitly approved.

## Safety invariants

- Deploy only a reviewed source snapshot; never build the current shared dirty
  working tree as a production release.
- Do not enable the nginx vhost, change Cloudflare, or restore the current
  database during preparation.
- Never delete or reuse `overseer-postgres-data`,
  `overseer-postgres-backups`, or `overseer-releases` during deploy/rollback.
- Since 2026-11-03 Postgres is **not** a Kamal accessory: it runs on the data
  host ps-data01 (see [The database on ps-data01](#the-database-on-ps-data01)).
  Never run `kamal accessory boot postgres` — the accessory was removed from
  `deploy.yml`, and re-adding it would start an empty cluster on the app host.
- Preserve the validated proxy chain in [trusted client IPs](proxy-trust.md):
  the app/container port is not public, the shared Kamal ports must reach the
  target loopback-only binding, nginx canonicalizes Cloudflare identity, and
  `OVERSEER_TRUSTED_PROXIES` names only controlled local proxy networks.
- The OVSR-248 loopback cutover is **applied**, on 2026-08-25. Docker publishes
  exactly `127.0.0.1:8080` and `127.0.0.1:8443`, and both external negative
  probes now refuse the connection. Before that reboot, during OVSR-248 review,
  the production Kamal listeners were wildcard host-bound on both 8080 and 8443
  (`0.0.0.0/[::]`). An independent external request to 8080 returned HTTP 200;
  the 8443 probe timed out with no HTTP response (possibly filtered), so only
  8080 was demonstrated Internet-reachable. Any change that reopens a
  non-loopback Kamal listener undoes this; the only sanctioned way is the
  outage-recovery rollback below.
- A host address that resolves to `::1` is **not** covered by the loopback
  binding: Docker publishes on `127.0.0.1` only. Before that cutover two vhosts
  reached Kamal through `proxy_pass http://localhost:8080`, and `getent hosts
  localhost` on nid-01 answers `::1`, so the reboot would have taken
  `fcmedai.kz` and `tanys.kz` down. Both were rewritten to the literal
  `127.0.0.1` first. Never write `localhost` in an upstream that targets the
  shared Kamal ports.

## Persistent state

| Docker volume | Host | Mount | Contents |
| --- | --- | --- | --- |
| `overseer-postgres-data` | ps-data01 | `/var/lib/postgresql/data` | PostgreSQL cluster |
| `overseer-postgres-backups` | ps-data01 | `/backups` | On-host database dumps |
| `overseer-releases` | ps-web01 | `/data/releases` | Legacy release data retained for rollback/audit; current Peon updates use public npm |

Until the rollback window closes, ps-web01 also keeps the pre-move copies of
both Postgres volumes under the same names, frozen at 2026-11-03 18:38 UTC.
The backup volume is only the first recovery layer. Copy every cutover dump off
the production host before restoring or switching traffic.

## Controller preparation

From the reviewed checkout:

```sh
cp .kamal/secrets.example .kamal/secrets
chmod 600 .kamal/secrets
```

Provide all six variables without committing their values. `DATABASE_URL` must
name the database on ps-data01 over Tailscale (`POSTGRES_PASSWORD` is no longer
read by Kamal; it stays only as a record of the password):

```text
postgresql://overseer:<password>@100.64.0.2:5439/overseer
```

Validate locally before touching the server:

```sh
npm run verify
node --import tsx --test --test-concurrency=1 \
  apps/server/src/proxyTrust.test.ts
docker build --pull -t overseer:production-check .
kamal config
```

## Preparation on nid-01 — no data migration, no DNS switch

Historical: this is how the database was first prepared in July 2026, when it
was still an accessory on nid-01. Do not repeat it; the database now lives on
ps-data01. Boot the empty Postgres accessory once:

```sh
kamal accessory boot postgres
```

Verify its persistent volumes and health:

```sh
ssh root@94.247.128.103 \
  'docker volume inspect overseer-postgres-data overseer-postgres-backups && \
   docker inspect overseer-postgres --format "{{.State.Health.Status}}"'
```

The application volume is created by the first app deploy. Before a pre-cutover
deploy, confirm the shared proxy routes still list every existing application:

```sh
ssh root@94.247.128.103 'docker exec kamal-proxy kamal-proxy list'
kamal deploy
ssh root@94.247.128.103 \
  'docker volume inspect overseer-releases && docker exec kamal-proxy kamal-proxy list'
```

Because Overseer is the proxy fallback, test both an allowed and rejected Host
from nid-01 loopback. Never make public 8080 a required health path:

```sh
ssh root@94.247.128.103 \
  "curl --fail --header 'Host: overseer.rnm.dev' \
    http://127.0.0.1:8080/healthz"
ssh root@94.247.128.103 \
  "curl --include --header 'Host: unrelated.invalid' \
    http://127.0.0.1:8080/api/account"
```

The second request must return `421 MISDIRECTED_REQUEST`. Existing named routes
must still target their original containers. Do not install the nginx file yet.

## Approved shared proxy loopback cutover

This is a production network change and is intentionally **not executed** as
part of OVSR-248 implementation. Kamal's proxy is shared by every application
on nid-01, so an ordinary application deploy must not perform this reboot.

The checked-in `proxy.run` block requires Kamal 2.12+, pins
`basecamp/kamal-proxy:v0.9.2`, keeps the existing 8080/8443 host ports and binds
them only to `127.0.0.1`.

### Required rollback bundle

Create this bundle from the reviewed checkout **before** the maintenance
window. It is the executable representation of the observed legacy boot state,
not merely diagnostic output. The generated `rollback.yml` retains the pinned
v0.9.2 image and 8080/8443 ports but removes `bind_ips`; under Kamal 2.12 that
restores the legacy wildcard `--publish 8080:80 --publish 8443:443` behavior.

`backups/` and `.kamal/secrets` are gitignored. The YAML contains secret
references, never secret values. The captured options, command, bindings, and
routes are machine-specific operational data: keep them mode 0600, copy the
archive to approved off-host storage, and never commit them or attach them to a
task.

Run the following from `apps/server`, where the ignored `.kamal/secrets` file
already lives. `kamal config` includes resolved secrets in its output, so these
commands send that output to `/dev/null`; never redirect it into the rollback
bundle or a task log.

```sh
umask 077
OVSR_REPOSITORY_ROOT="$(cd ../.. && pwd)"
OVSR_PROXY_ROLLBACK_ID="$(date -u +%Y%m%dT%H%M%SZ)"
OVSR_PROXY_ROLLBACK_DIR="$OVSR_REPOSITORY_ROOT/backups/ovsr-248-proxy-$OVSR_PROXY_ROLLBACK_ID"
OVSR_PROXY_ROLLBACK_YML="$OVSR_PROXY_ROLLBACK_DIR/rollback.yml"
mkdir -p "$OVSR_PROXY_ROLLBACK_DIR"
chmod 700 "$OVSR_PROXY_ROLLBACK_DIR"

ruby -ryaml -e '
  source, target = ARGV
  config = YAML.load_file(source)
  run = config.dig("proxy", "run")
  abort "expected loopback bind_ips" unless run["bind_ips"] == ["127.0.0.1"]
  run.delete("bind_ips")
  File.write(target, YAML.dump(config))
' config/deploy.yml "$OVSR_PROXY_ROLLBACK_YML"
chmod 600 "$OVSR_PROXY_ROLLBACK_YML"

ruby -ryaml -e '
  run = YAML.load_file(ARGV.fetch(0)).dig("proxy", "run")
  expected = {
    "repository" => "basecamp/kamal-proxy",
    "version" => "v0.9.2",
    "http_port" => 8080,
    "https_port" => 8443,
    "publish" => true
  }
  abort "rollback proxy.run mismatch: #{run.inspect}" unless run == expected
' "$OVSR_PROXY_ROLLBACK_YML"

kamal config -c "$OVSR_PROXY_ROLLBACK_YML" > /dev/null
kamal proxy details \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-proxy-details.txt"
ssh root@94.247.128.103 'cat /root/.kamal/proxy/options' \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-options.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{.Config.Image}}"' \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-image.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{json .Path}} {{json .Args}}"' \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-command.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{json .HostConfig.PortBindings}}"' \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-bindings.json"
ssh root@94.247.128.103 \
  'docker exec kamal-proxy kamal-proxy list' \
  > "$OVSR_PROXY_ROLLBACK_DIR/legacy-routes.txt"
chmod 600 "$OVSR_PROXY_ROLLBACK_DIR"/*

test "$(cat "$OVSR_PROXY_ROLLBACK_DIR/legacy-options.txt")" = \
  '--publish 8080:80 --publish 8443:443 --log-opt max-size=10m'
test "$(cat "$OVSR_PROXY_ROLLBACK_DIR/legacy-image.txt")" = \
  'basecamp/kamal-proxy:v0.9.2'
ruby -rjson -e '
  actual = JSON.parse(File.read(ARGV.fetch(0)))
  expected = {
    "80/tcp" => [{ "HostIp" => "", "HostPort" => "8080" }],
    "443/tcp" => [{ "HostIp" => "", "HostPort" => "8443" }]
  }
  abort "legacy bindings changed: #{actual.inspect}" unless actual == expected
' "$OVSR_PROXY_ROLLBACK_DIR/legacy-bindings.json"
test -s "$OVSR_PROXY_ROLLBACK_DIR/legacy-command.txt"
test -s "$OVSR_PROXY_ROLLBACK_DIR/legacy-routes.txt"

(
  cd "$OVSR_PROXY_ROLLBACK_DIR"
  sha256sum \
    rollback.yml \
    legacy-proxy-details.txt \
    legacy-options.txt \
    legacy-image.txt \
    legacy-command.txt \
    legacy-bindings.json \
    legacy-routes.txt \
    > SHA256SUMS
  sha256sum -c SHA256SUMS
)

OVSR_PROXY_ROLLBACK_ARCHIVE="$OVSR_PROXY_ROLLBACK_DIR.tar.gz"
tar -C "$(dirname "$OVSR_PROXY_ROLLBACK_DIR")" -czf \
  "$OVSR_PROXY_ROLLBACK_ARCHIVE" \
  "$(basename "$OVSR_PROXY_ROLLBACK_DIR")"
(
  cd "$(dirname "$OVSR_PROXY_ROLLBACK_ARCHIVE")"
  sha256sum "$(basename "$OVSR_PROXY_ROLLBACK_ARCHIVE")" \
    > "$(basename "$OVSR_PROXY_ROLLBACK_ARCHIVE").sha256"
)
chmod 600 \
  "$OVSR_PROXY_ROLLBACK_ARCHIVE" \
  "$OVSR_PROXY_ROLLBACK_ARCHIVE.sha256"
```

Set the following only in the operator's shell; do not write these
machine-specific destinations into the repository:

```sh
: "${OVSR_ROLLBACK_OFFHOST_HOST:?set approved backup SSH host}"
: "${OVSR_ROLLBACK_OFFHOST_DIR:?set approved remote directory}"
ssh "$OVSR_ROLLBACK_OFFHOST_HOST" \
  "install -d -m 700 '$OVSR_ROLLBACK_OFFHOST_DIR'"
scp \
  "$OVSR_PROXY_ROLLBACK_ARCHIVE" \
  "$OVSR_PROXY_ROLLBACK_ARCHIVE.sha256" \
  "$OVSR_ROLLBACK_OFFHOST_HOST:$OVSR_ROLLBACK_OFFHOST_DIR/"
ssh "$OVSR_ROLLBACK_OFFHOST_HOST" \
  "cd '$OVSR_ROLLBACK_OFFHOST_DIR' && \
   chmod 600 \
     '$(basename "$OVSR_PROXY_ROLLBACK_ARCHIVE")' \
     '$(basename "$OVSR_PROXY_ROLLBACK_ARCHIVE").sha256' && \
   sha256sum -c '$(basename "$OVSR_PROXY_ROLLBACK_ARCHIVE").sha256'"
```

Do not proceed unless the local manifest and the off-host archive checksum both
verify. Retain the local bundle and off-host copy through the rollback window.

### Cut over to loopback

1. From `apps/server`, run
   `kamal config -c config/deploy.yml > /dev/null` with Kamal 2.12 or newer.
   Separately inspect the YAML and abort unless `proxy.run` contains only
   `bind_ips: [127.0.0.1]`, `publish: true`, ports 8080/8443, and version
   v0.9.2. Do not print or persist the resolved config because it includes
   secrets.
2. Inspect every host nginx upstream with `nginx -T`. Abort if any application
   reaches Kamal through a non-loopback host address; changing a shared listener
   before migrating that upstream would cause an outage.
3. Only after that preflight, run the separately approved
   `kamal proxy reboot -c config/deploy.yml`. Confirm the image
   remains `basecamp/kamal-proxy:v0.9.2` and Docker publishes exactly
   `127.0.0.1:8080` and `127.0.0.1:8443`.
4. Verify the allowed/rejected loopback Host probes above and every route saved
   in `legacy-routes.txt`.
5. From a host outside nid-01, require both commands to fail to connect:

   ```sh
   curl --fail --connect-timeout 5 \
     --header 'Host: overseer.rnm.dev' \
     http://94.247.128.103:8080/healthz
   curl --fail --insecure --connect-timeout 5 \
     --header 'Host: overseer.rnm.dev' \
     https://94.247.128.103:8443/healthz
   ```

Any HTTP response is failure: direct Kamal ingress still exists. The 8443 probe
timed out before cutover too, so its timeout is necessary but not sufficient;
the exact loopback Docker binding is also required.

### Shared-proxy rollback

Rollback deliberately restores the captured wildcard listener state. It
therefore **reopens the independently verified direct 8080 boundary** (and
restores the wildcard 8443 binding, whose external reachability was not
demonstrated). This is approved outage recovery only—not a routine rollback,
security fix, or substitute for repairing the loopback route. Obtain separate
authorization immediately before the proxy reboot.

Use the exact retained bundle; do not regenerate it after cutover and do not
use the checked-in loopback config:

```sh
OVSR_PROXY_ROLLBACK_DIR=/absolute/path/to/the/retained/ovsr-248-proxy-TIMESTAMP
OVSR_PROXY_ROLLBACK_YML="$OVSR_PROXY_ROLLBACK_DIR/rollback.yml"
(
  cd "$OVSR_PROXY_ROLLBACK_DIR"
  sha256sum -c SHA256SUMS
)
kamal config -c "$OVSR_PROXY_ROLLBACK_YML" > /dev/null
```

Validate the YAML again: image v0.9.2, ports 8080/8443, `publish: true`, and no
`bind_ips`. Do not print or persist the resolved config. Only after the approved
outage-recovery decision:

```sh
kamal proxy reboot -c "$OVSR_PROXY_ROLLBACK_YML"
```

Verify the restored options, image, command, wildcard bindings, and route table
against the captured artifact:

```sh
OVSR_PROXY_VERIFY_DIR="$(mktemp -d)"
ssh root@94.247.128.103 'cat /root/.kamal/proxy/options' \
  > "$OVSR_PROXY_VERIFY_DIR/options.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{.Config.Image}}"' \
  > "$OVSR_PROXY_VERIFY_DIR/image.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{json .Path}} {{json .Args}}"' \
  > "$OVSR_PROXY_VERIFY_DIR/command.txt"
ssh root@94.247.128.103 \
  'docker inspect kamal-proxy --format "{{json .HostConfig.PortBindings}}"' \
  > "$OVSR_PROXY_VERIFY_DIR/bindings.json"
ssh root@94.247.128.103 \
  'docker exec kamal-proxy kamal-proxy list' \
  > "$OVSR_PROXY_VERIFY_DIR/routes.txt"

cmp "$OVSR_PROXY_ROLLBACK_DIR/legacy-options.txt" \
  "$OVSR_PROXY_VERIFY_DIR/options.txt"
cmp "$OVSR_PROXY_ROLLBACK_DIR/legacy-image.txt" \
  "$OVSR_PROXY_VERIFY_DIR/image.txt"
cmp "$OVSR_PROXY_ROLLBACK_DIR/legacy-command.txt" \
  "$OVSR_PROXY_VERIFY_DIR/command.txt"
cmp "$OVSR_PROXY_ROLLBACK_DIR/legacy-bindings.json" \
  "$OVSR_PROXY_VERIFY_DIR/bindings.json"
cmp "$OVSR_PROXY_ROLLBACK_DIR/legacy-routes.txt" \
  "$OVSR_PROXY_VERIFY_DIR/routes.txt"
ssh root@94.247.128.103 \
  "curl --fail --header 'Host: overseer.rnm.dev' \
    http://127.0.0.1:8080/healthz"
```

Every `cmp` and the loopback health probe must pass. A rollback does not touch
application or database volumes. Record the approved recovery, then schedule
restoration of the loopback target; do not leave the reopened 8080 boundary as
an undocumented steady state.

## Backup before cutover

Create a consistent dump of the current compose database on the source host:

```sh
mkdir -p backups
chmod 700 backups
docker compose exec -T postgres \
  pg_dump -U overseer -d overseer --format=custom \
  > "backups/overseer-$(date -u +%Y%m%dT%H%M%SZ).dump"
sha256sum backups/overseer-*.dump
```

For historical cutovers that still carry legacy release data, archive the
release volume even though current schema has no `releases` table:

```sh
docker run --rm --read-only \
  -v overseer_releases:/source:ro \
  -v "$PWD/backups:/backup" \
  alpine:3.22 tar -C /source -czf /backup/overseer-releases.tgz .
sha256sum backups/overseer-releases.tgz
```

Copy both artifacts to independent storage before continuing. This legacy
archive is not an input to current Peon releases, which come from public npm.

## Approved data migration

This section is intentionally not executed during preparation.

1. Put the source Overseer into a maintenance window so no writes can race the
   final dump.
2. Produce and checksum a new final database dump and, when legacy release data
   is present, its archive.
3. Stream the dump over SSH into the production backup volume:

   ```sh
   ssh root@94.247.128.103 \
     'docker exec -i overseer-postgres sh -c \
       "umask 077; cat > /backups/overseer-final.dump"' \
     < backups/overseer-final.dump
   ```

4. Restore only after verifying the target database is the intended empty
   cluster:

   ```sh
   ssh root@94.247.128.103 \
     'docker exec overseer-postgres pg_restore \
        -U overseer -d overseer --clean --if-exists \
        /backups/overseer-final.dump'
   ```

5. If the source carried legacy release bytes, restore them into
   `overseer-releases`, preserving ownership for the application `node` user:

   ```sh
   ssh root@94.247.128.103 \
     'docker run --rm -i -v overseer-releases:/target alpine:3.22 \
       sh -c "tar -C /target -xzf - && chown -R 1000:1000 /target"' \
     < backups/overseer-releases.tgz
   ```

   Then restart the app. Startup applies any pending migrations under a
   PostgreSQL advisory lock.
6. Compare migration count and key table counts between source and target.

## Approved nginx and Cloudflare cutover

This section is intentionally not executed during preparation.

1. Create proxied Cloudflare records for `overseer.rnm.dev` and
   `*.preview.overseer.rnm.dev` targeting `94.247.128.103`.
2. Compare the checked-in `set_real_ip_from` entries with Cloudflare's current
   `https://www.cloudflare.com/ips-v4/` and `/ips-v6/` lists. A missing range
   collapses those visitors to a Cloudflare address; an obsolete over-broad
   range can make a spoofed `CF-Connecting-IP` trusted.
3. Copy `apps/server/config/nginx/overseer.rnm.dev.conf` to
   `/etc/nginx/sites-available/overseer.rnm.dev` and enable it.
4. Run `nginx -t` before `systemctl reload nginx`. Confirm the vhost uses
   `real_ip_header CF-Connecting-IP`, explicit Cloudflare `set_real_ip_from`
   ranges and `proxy_set_header X-Forwarded-For $remote_addr` — never
   `$proxy_add_x_forwarded_for`.
5. Confirm `kamal config` renders
   `OVERSEER_TRUSTED_PROXIES=loopback,linklocal,uniquelocal` and keeps
   `proxy.forward_headers: true`.
6. Verify `/healthz`, SPA assets, GitHub OAuth, WebSocket `/api/ws`, Peon
   heartbeat/recruitment, a tokenized preview host, and an owner-authorized Peon
   update check.
7. Keep the source stack and its volumes untouched through the rollback window.

## Rollback

For an application-only regression:

```sh
kamal rollback <previous-version>
```

For a cutover failure, point Cloudflare back to the source host, reload the old
route, and leave the target volumes intact for diagnosis. Do not restore a newer
target dump over the old source database without a separate reconciliation plan.

## Current production deployment

The facts an operator needs before touching production; the procedures above
remain the authority for *how* to change them.

- **Host** — `root@94.247.128.103` (nid-01 / `dev-rnm-ps-web01.mesh.rnm` /
  Tailscale `100.64.0.5`).
- **Tailnet** — `hs.rnm.dev`, MagicDNS suffix `mesh.rnm`. The production app
  container resolves and reaches Peons at `peon-*.mesh.rnm:4570`.
- **Deploy** — Kamal 2, config `apps/server/config/deploy.yml`, service
  `overseer`, registry image `rnmdev/overseer`. The Docker build context is the
  repository root (`builder.context: ../..`) because the npm workspaces keep a
  single lockfile there.
- **App container** — pattern `overseer-web-<version>`, port 5000 on the kamal
  network, health check `/healthz`.
- **Public origin** — https://overseer.rnm.dev. `OVERSEER_PUBLIC_URL` and
  `OVERSEER_PEON_CALLBACK_URL` both name it; production uses its own GitHub
  OAuth app.
- **Cloudflare** — proxied A `overseer.rnm.dev` → 94.247.128.103; proxied A
  `overseer-dev.rnm.dev` → 94.247.128.101.
- **Host nginx** — `/etc/nginx/sites-available/overseer.rnm.dev`, enabled in
  `sites-enabled`.
- **Proxy path** — Cloudflare → host nginx :80 → shared kamal-proxy
  127.0.0.1:8080 → Overseer :5000. The loopback binding is live since
  2026-08-25; see the OVSR-248 note in [Safety
  invariants](#safety-invariants). Every one of the ten services behind the
  shared proxy reaches it through a literal `127.0.0.1` upstream. `tanys-web`
  and `my-app-web` were the other two and were decommissioned the same day.
- **Container logs** — `/etc/docker/daemon.json` sets a `json-file` default of
  `max-size=10m, max-file=3`. The daemon reads it only at start, so it governs
  containers created after the next `dockerd` restart, and anything started by
  hand today still needs its own `--log-opt`. Kamal already passes
  `--log-opt max-size=10m` itself.
- **Database** — on the data host ps-data01 since 2026-11-03: container
  `overseer-postgres`, PostgreSQL 16, reached at `100.64.0.2:5439/overseer`
  over Tailscale. Schema migrations self-apply on app boot under an advisory
  lock. Details, backups and rollback are in [The database on
  ps-data01](#the-database-on-ps-data01).

Deployed images:

The registry moved from `vibze/overseer` to `rnmdev/overseer`; rows below keep
the repository each image was actually pushed to.

| Image | Deployed | What it carried |
| --- | --- | --- |
| `rnmdev/overseer:e2ead4ed0767a5bdf689a9a3d1e8da86d72ff7f2` | 2026-12-02 (current) | The session list project filter is sorted alphabetically (case-insensitive). Same SHA-only procedure; no migrations. Web typecheck only. Production: container healthy, allowed Host 200, foreign Host 421. |
| `rnmdev/overseer:bdcc31a3dc1df548e42a2a351f1033ed3be305c5` | 2026-12-02 | Multi-project filter beside New session in the flat session list; `GET /workspaces/:wsId/sessions` accepts a repeated `projectKey`. Clean detached worktree; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. No migrations. Web 551/551, both typechecks, server `sessionIndex` tests; full verify not run. Production: container healthy, allowed Host 200, foreign Host 421. Not exercised in a signed-in browser. |
| `rnmdev/overseer:0f5bfb5739013857f565aed0f243cb16050bbf9a` | 2026-12-01 | Web/theme polish over 0.9.0 (health still 0.9.0): Blueprint film grain (`--ov-app-grain`), calmer side-pane header without the background grid, resize highlight that fades at both ends. Clean detached worktree; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. No migrations. Theme tests and web typecheck only; full verify not run. Production: health 0.9.0, container healthy, grain token served in `themes.css`. Not exercised in a signed-in browser. |
| `rnmdev/overseer:bad6d974a444a3477ca2c3d153701d802e9e6d27` | 2026-11-30 | Public release **0.9.0** (`server-v0.9.0`; `0.9.0` and `latest` on Docker Hub, digest `sha256:133248f27a2a409a2558c66e34f3d5bb38dd32046c757e13a09a3965a7817e3c`). OVSR-618 Peon administrators (per-Peon grant: every project and session, no Peon settings; member access as screens with breadcrumbs) and OVSR-616 project task files (web board, Tasks view; the Peon side needs Peon 1.5.0, not yet published, so Peons on 1.4.0 report tasks off). Clean detached worktree; `kamal deploy --skip-push --version`. Migration 049 (`workspace_peon_administrators`), 48 → 49; pre-deploy dump `/backups/overseer-pre-bad6d97-20261130.dump` on ps-data01, SHA-256 `25495f7179e8daa3e7c73aef579a4c357c7d692f92227f4260395b056f922f0c`, `pg_restore --list` valid (229 entries). Server 452/452, web 539/539, lint and architecture clean; the two protocol-conformance tests that read the deleted Peon `reverseCommandOperations.ts` still fail, outside the image. Isolated smoke: health 0.9.0, unknown Host 421, 49 migrations. Production: health 0.9.0, container healthy, allowed Host 200, foreign Host 421, loopback bindings unchanged, new access route 401 unauthenticated. Not exercised in a signed-in browser. |
| `rnmdev/overseer:074e3ad07ba2d24293d348bbf390c6b0a45ee7f0` | 2026-11-16 | Public release **0.8.2** (`server-v0.8.2`; `0.8.2` and `latest` on Docker Hub, digest `sha256:8c75f4781001a897fcbb4bfeff919055b248ba57d312e2100a49792068680347`). Over the previous image: a Peon too old to report the sign-offs switch counts as off (box shows it off and disabled; `signoffs-enabled` answers true only when reported); carries `master` through `df7e5dc`. Clean detached worktree; `kamal deploy --skip-push --version`. No migrations (48). Server 450/450, web 539/539, lint clean; isolated smoke: health 0.8.2, unknown Host 421, 48 migrations. Production: health 0.8.2, container healthy, allowed Host 200, foreign Host 421, new rule in the shipped server. Not exercised in a signed-in browser. |
| `rnmdev/overseer:df7e5dcfd66cbc245bd38016d0ee622281a33aa6` | 2026-11-13 | Opening an unread session clears its unread mark and the Sessions badge immediately (local event before the read request), then reconciles with the server. No migrations (48). Web 539/539. Verified: public health 200, container healthy. Not exercised in a signed-in browser. |
| `rnmdev/overseer:daad0b69985dd38b532a5182d8c71428288f756d` | 2026-11-13 | Fix for `9d4a639`: the open session is resolved from the ordered list (including the unread rows), so opening an unread session that is outside the loaded pages marks it read. No migrations (48). Web 539/539. Verified: public health 200, container healthy. Not exercised in a signed-in browser. |
| `rnmdev/overseer:9d4a639cfa9c6cbb29613b7bc41d039197ed2450` | 2026-11-13 | Fix for `89b043f`: `/unread-sessions` also returns the unread rows (up to 50, access-checked), so unread sessions outside the loaded pages are listed first; read ones stay in place until reload. Same build and deploy procedure; no migrations (48). Web 539/539 tests pass. Verified: public health 200, container healthy. Not exercised in a signed-in browser. |
| `rnmdev/overseer:89b043f5fd1f6004e9955a9e3ac29b179c6b73f3` | 2026-11-13 | Unread sessions sort above read ones in flat session lists and keep their place after being read until the page reloads. Over 0.8.1 (`e7349ee`), web only; health still reports 0.8.1. Built from a clean detached worktree; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. No migrations (48). Web 538/538. Verified: public health 200, container healthy, foreign Host 421. Not exercised in a signed-in browser. |
| `rnmdev/overseer:e7349eede225136f508b91e474360c3c6e151bdd` | 2026-11-13 | Public release **0.8.1** (`server-v0.8.1`; also `0.8.1` and `latest` on Docker Hub, digest `sha256:90aa99f316d6ea6ab67051257f511945f3a24d0a366af7d5c0cdaa44dced2c11`). Over `76830ed`: the 0.8.0 sign-offs switch (its own box, saved on toggle; off hides the Sign-offs view and drops the `peon_signoffs` MCP server), the trigger-source routes in the OpenAPI document, and the Peon 1.4.0 merge (`peon-driver-abstraction`) that landed on `master` meanwhile. 0.8.0 (`0b84711`, digest `sha256:3a6602f6…d22d`) was published to Docker Hub but never deployed here. Built from a clean detached worktree; `kamal deploy --skip-push --version`. No migrations (48). Server 450/450, web 537/537, Peon 667/667; isolated image smoke: health 0.8.1, unknown Host 421, 48 migrations on an empty database. Production: health 0.8.1, container healthy, loopback allowed Host 200 and foreign Host 421, new route 401 unauthenticated, new code in the server and the `PeonDetail` chunk. Not exercised in a signed-in browser. |
| `rnmdev/overseer:76830eda2eaede5d99566cb5fbb075feae015feb` | 2026-11-13 | OVSR-611/613/614 and follow-ups: sign-offs in Overseer (Sign-offs view, cards in the transcript, decision dialog), automation API as the trigger surface (trigger origin, per-request status), trigger sources and stints with the pre-execution flush, the project API card, the unread badge on the Sessions icon, one frosted panel look and the glass project overview. Built from a clean detached worktree of pushed `76830ed`; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. Migration 048 (`trigger_sources`), 47 → 48; pre-deploy dump `/backups/overseer-pre-76830ed-20261113.dump` on ps-data01, SHA-256 `1bf14041ed9c083469e69d79d6183472921468effd213a1ca6e26533140bf185`, `pg_restore --list` valid (218 entries). Server tests pass except the pre-existing `runtimeFleetHttp` registry test; web 536/536. Verified: public health 200 (0.7.0), container healthy, loopback allowed Host 200 and foreign Host 421 on `/api/account`, new routes answer 401 unauthenticated, request-status route in the OpenAPI document, new strings in the served bundle. The Peon side (request status, the revise-or-withdraw prompt rule) needs each Peon updated from `master`. Not exercised in a signed-in browser. |
| `rnmdev/overseer:c669424cf3fd7c2a1b552b789029150aa9059dae` | 2026-11-04 | OVSR-607: the member password dialog accepts an administrator-typed password or generates one. Only that change and the OVSR-606 runbook record since `cd48a47`. Built from a clean detached worktree of pushed `c669424`; SHA-only push, `kamal deploy --skip-push --version`. No migrations (47). Server tests pass except the pre-existing `reverseCommandOperations.ts` test; web 536/536. Verified: public health 200, container healthy, foreign Host 421, new strings in the served bundle. Not exercised in a signed-in browser. |
| `rnmdev/overseer:cd48a471ffda526bf1a40c4ec286cfbe283fb780` | 2026-11-04 | OVSR-606: owners and project administrators reset a member's password from the members screens. Carries `master` since `ef15c65` (OVSR-598 subagent nesting, OVSR-600/603 Peon-side changes). Built from a clean detached worktree of pushed `cd48a47`; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. Migration 047 (`password_reset_audit`), 46 → 47; pre-deploy dump `/backups/overseer-pre-cd48a47-20261104.dump` on ps-data01, SHA-256 `9151b57fff86cf27cecdb6ec4dc2422e4cd19a3487363fead74050324b2f0f43`, `pg_restore --list` valid. Server tests pass except the pre-existing `reverseCommandOperations.ts` source test; web 536/536. Verified: public health 200, container healthy, foreign Host 421, new route answers 401 unauthenticated. Not exercised in a signed-in browser. |
| `rnmdev/overseer:ef15c65f248239a03f1974646297537c4cc4d0a9` | 2026-10-30 | OVSR-602: GitHub sign-in through a workspace invite returns `joinedWorkspaceId` and the callback no longer re-redeems the spent invite at `/join` (which reported it as expired); also carries the OVSR-599 CSS fix `40eb70f`. Built from a clean detached worktree of pushed `ef15c65`; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push --version`. No migrations. Verified: auth route tests and web auth tests pass, container healthy, SPA served publicly, proxy routes listed. Not exercised in a signed-in browser. |
| `rnmdev/overseer:fd41adc73457645e66e2d9b7698a981e7d970855` | 2026-10-23 | OVSR-599 glass-panel redesign pass (frosted sidebar, Files/Docs pane, composer and Cards with `--ov-panel-*` tokens; masked transcript fades; `--ov-hover-wash`; composer typing heat; compact stats page with limit rings and provider kebab menu; CLI updates box removed from stats) plus OVSR-597 agent file links. Built from a clean detached worktree of pushed `fd41adc`; SHA-only push with `--label service=overseer`, registry `latest` untouched, `kamal deploy --skip-push`. No migrations (46 before and after). Server verify passed except the pre-existing `reverseCommandOperations.ts` source-inspection test (deleted by `c73771a`, outside the image); web verify 534/534; desktop `cargo check` not run (no toolchain, not in the image). Verified: public health 0.7.0, container healthy, foreign Host 421, proxy bindings loopback-only, overseer volumes present, new CSS asset served publicly. Not exercised in a signed-in browser. |
| `rnmdev/overseer:a70c9620d55e771bfcc3bc8f480a4511bb75939f` | 2026-10-22 | OVSR-596 interface rework (sidebar Sessions/Projects tabs, compact Peon header, shared toolbar style, session Files/Docs pane, grid project overview, softened borders) and the Tidepool and Blueprint themes with a reworked Neon Nocturne; carries everything on `master` since the OVSR-585 image, including server 0.7.0 (OVSR-594). Built from a clean detached worktree of pushed `a70c962` at `/rnm/overseer-release-ovsr596`; SHA-only push, registry `latest` untouched, `kamal deploy --skip-push`. No migrations (46 before and after). `npm run verify` passed except three source-inspection tests that read the Peon `reverseCommandOperations.ts` deleted by `c73771a`, pre-existing on `master` and outside the server image. Isolated image smoke: health 0.7.0, foreign Host 421, eight themes, new UI in the bundle. Production: health 0.7.0, container healthy with zero restarts, foreign Host 421, loopback bindings and the other twelve proxy routes unchanged, all three volumes present. Signed-in UI not exercised on production. |
| `rnmdev/overseer:908cc4d32543e3ddbb634754a827443da90369b5` | 2026-10-09 | OVSR-585 QA correction: the indexed-session gate now accepts project administrator grants for transcript HTTP and live tail, preserving stable project ID isolation. Built from the prior OVSR-585 production source plus this fix, pushed as `deploy/ovsr-585`; public registry `latest` untouched. Server tests (434), typecheck, web build and lint passed. Public health reports 0.6.0; container healthy; foreign Host 421 and proxy loopback bindings unchanged. Signed-in creator UI verification remains pending. |
| `rnmdev/overseer:3085b8360644c744121ccd12e83841bf23bf043b` | 2026-10-09 | OVSR-585 first deploy: project administrators can see their project's indexed sessions and operator recent sessions, but transcript access still required a regular project-member grant. Built from a clean checkout of the previous production source; pushed as `deploy/ovsr-585`, with the public `latest` registry tag untouched. Server tests (433), typecheck, web build and lint passed. Neo/grunge has 5 indexed sessions and 1 administrator. |
| `rnmdev/overseer:ca35961c1d64d1f71dd7259530729809f25e151c-kamal` | 2026-10-08 | OVSR-583: public 0.6.0 release, with only the required `service=overseer` image label added for Kamal (filesystem and runtime config verified identical). Session pins, composer/chat changes, file-watch relay and automation-token schema. Public health reports 0.6.0; container healthy with zero restarts; migrations 43 → 46; SPA asset fetched and session-pin strings verified; auth methods respond; unauthenticated pin endpoint returns 401; foreign Host 421. Shared proxy identity, loopback bindings and twelve other routes unchanged; all three volumes present. Signed-in pinning and live Peon-dependent behavior were not exercised on production. |
| `rnmdev/overseer:67eab76e34ddbba2f56104b656dc1c3e17a59b17` | 2026-10-07 | OVSR-575: Overseer server/web 0.5.0 from pushed `master`, including OVSR-542 provider login/logout controls and current master fixes. Clean checkout at `/home/peon/overseer-release-ovsr575`; SHA-only image publication, registry `latest` unchanged; Kamal `--skip-push`. Server/web tests, typechecks, build and isolated image smoke passed. Desktop Rust and Peon-only checks are outside this web deployment. Production health reports 0.5.0, container healthy, foreign Host returns 421, migration count remains 43, all three persistent volumes present, shared proxy stays loopback-only and its twelve other routes unchanged. Chrome sign-in page verified; provider auth requires a separately updated Peon and was not exercised against real accounts. |
| `rnmdev/overseer:ebe3bf24c86c07e71bb4eec5033eef64d334befa` | 2026-09-10 | OVSR-550 plus everything merged to `master` since the previous deployment. The web change: an HTML file opens as a rendered page from every file tree, not only from a transcript link. Riding along, unrelated to it: draft model selection persistence (OVSR-543/544), agent usage reconciliation and Peon 1.0.2 preparation, project creation by members with the matching Peon hardening, the CLI updates panel and stats changes — about thirty server/web files — and the Flutter Windows/desktop work, which the server image does not carry. Migration count unchanged at 43, so no schema change and no pre-deploy dump was taken. Built from a clean detached worktree of pushed `ebe3bf2` at `/rnm/overseer-release-ebe3bf2`; the image was built and pushed by hand with `--label service=overseer` and deployed with `kamal deploy --skip-push`, so registry `latest` still names the public release. Kamal retagged `latest` on the host only. Verified: container healthy, `/healthz` 200 through the proxy and publicly, `421` for a foreign Host, all three persistent volumes intact, fourteen proxy routes unchanged, and the new UI strings present in the shipped bundle. The preview itself was not exercised in a signed-in browser. |
| `rnmdev/overseer:476a618d93d8dee5e3cc43ec7e3a9308be912d35` | 2026-09-05 | OVSR-541: clean pushed worktree deployed with Kamal. Context-only participant messages, structured mentions and recipient attention in server/web; project administration retained. Migration count 42 → 43 (`043_session_mention_attention`). Manifest version remains 0.4.0; this is a production deployment, not publication of 0.5.0, and registry `latest` was not moved. Public health, auth methods, Chrome sign-in screen, built messaging assets and foreign-Host rejection verified; authenticated multi-person messaging was not exercised. Shared proxy identity, bindings and all other routes unchanged. |
| `rnmdev/overseer:ed1430e0138f9a592cbad38b7b3dc3b8bfe95f91` | 2026-08-24 | The isolated App Review demo, enabled in production by `OVERSEER_APP_REVIEW_DEMO=1` in `deploy.yml`. The server starts the read-only screenshot demo Peon in-process on container port 5001 and presents the seeded `demo-screenshot-workspace` Peons as connected; ordinary Peons still derive presence from the reverse socket, and demo mutations are always refused. The gate needs all three of `NODE_ENV=production`, `OVERSEER_PUBLIC_URL=https://overseer.rnm.dev` and the explicit flag. Built from a clean detached worktree of the pushed commit because the shared checkout held unrelated unpushed work. |
| `rnmdev/overseer:5b81531409d5bd7e24641feab7438f53caabcbc5` | 2026-08-21 | Server 0.2.0. First row recorded on the `rnmdev` registry. |
| `vibze/overseer:027a13932e5133cc9a1c4a076105830291a3addb` | 2026-08-12 | The project Files page as a working file surface: one reusable drag-and-drop layer behind both file trees, folder upload and folder move, upload placeholders with progress, context menus, deletion, a movable split, line numbers, image zoom and in-place text editing. Built from merged `master`; an earlier same-day build of the unmerged branch commit `3039245` carried the same application code. The Peon half of folder transfers ships separately through the npm update channel, so a Peon below 0.12.9 answers PARENT_NOT_FOUND for a nested upload and INVALID_PATH for a folder move — the client names both as "this Peon needs an update". |
| `vibze/overseer:ef4e768620cdaf76ff58fda1cc433c610f7483e2` | 2026-08-12 | Public-release web/server batch: transcript scroll-follow fixes, managed-plugin inquiry convergence and Peon 0.12.8 release preparation. |
| `vibze/overseer:f9b82819c6a88ffec666e1659ab746aac4fd1962` | 2026-08-10 | An upgrade to a path no handler claims is refused with 400 and the socket destroyed, stopping the file-descriptor leak an outdated Peon caused by dialling the retired `/api/v1/peons/transfer/ws`. Built from a detached worktree of the pushed commit because the shared checkout held unrelated work in progress. |

The immediate rollback image for the 2026-11-30 0.9.0 deployment is
`rnmdev/overseer:074e3ad07ba2d24293d348bbf390c6b0a45ee7f0` (0.8.2). Run
`kamal rollback 074e3ad07ba2d24293d348bbf390c6b0a45ee7f0` from `apps/server`.
The new `workspace_peon_administrators` table does not stop 0.8.2 from running;
it simply ignores Peon administrator grants.

The immediate rollback image for the 2026-10-30 OVSR-602 deployment was
`rnmdev/overseer:fd41adc73457645e66e2d9b7698a981e7d970855`. Run
`kamal rollback fd41adc73457645e66e2d9b7698a981e7d970855` from `apps/server`.
The deployment added no schema migration.

The immediate rollback image for the 2026-10-23 OVSR-599 deployment was
`rnmdev/overseer:a70c9620d55e771bfcc3bc8f480a4511bb75939f`. Run
`kamal rollback a70c9620d55e771bfcc3bc8f480a4511bb75939f` from `apps/server`.
The deployment added no schema migration.

The immediate rollback image for the 2026-10-22 deployment was
`rnmdev/overseer:908cc4d32543e3ddbb634754a827443da90369b5`. Run
`kamal rollback 908cc4d32543e3ddbb634754a827443da90369b5` from `apps/server` in
the release checkout. The deployment added no schema migration.

The immediate rollback image for the 2026-10-09 transcript correction was
`rnmdev/overseer:3085b8360644c744121ccd12e83841bf23bf043b`.
Run `kamal rollback 3085b8360644c744121ccd12e83841bf23bf043b`
from `apps/server` in the release checkout. This restores the broken transcript
gate, so prefer fixing forward if rollback is not required for a wider outage.
The correction adds no schema migration.

The immediate rollback image for the first 2026-10-09 deployment was
`rnmdev/overseer:ca35961c1d64d1f71dd7259530729809f25e151c-kamal`.
Run `kamal rollback ca35961c1d64d1f71dd7259530729809f25e151c-kamal`
from `apps/server` in the release checkout. OVSR-585 adds no schema migration.

The immediate rollback image for the 2026-10-08 deployment was
`rnmdev/overseer:67eab76e34ddbba2f56104b656dc1c3e17a59b17`; its stopped
container is retained. Use `kamal rollback 67eab76e34ddbba2f56104b656dc1c3e17a59b17`
from `apps/server`. The new tables do not prevent that version from running.
The pre-deploy dump is `/backups/overseer-pre-0.6.0-ovsr583.dump` in the
production backup volume, with its verified off-host copy at
`/home/peon/overseer-deploy-backups/overseer-pre-0.6.0-ovsr583.dump` on nid-dev.
Both copies are 86,654,457 bytes and have SHA-256
`3709cc531c92ef089a22d205de48bb7beb91cc34de13f6cf62b5785b6a2cab2d`.
`pg_restore --list` validated the custom-format dump. No database restore was
performed.

The immediate rollback image for the 2026-10-07 deployment was
`rnmdev/overseer:ebe3bf24c86c07e71bb4eec5033eef64d334befa`. Run
`kamal rollback ebe3bf24c86c07e71bb4eec5033eef64d334befa` from the release
checkout’s `apps/server`; this deployment introduced no schema migration.

The immediate rollback image for the 2026-09-10 deployment was
`rnmdev/overseer:476a618d93d8dee5e3cc43ec7e3a9308be912d35`, the image that had
been serving production for four days; its stopped container
`overseer-web-476a618d93d8dee5e3cc43ec7e3a9308be912d35` is retained by Kamal, so
`kamal rollback 476a618d93d8dee5e3cc43ec7e3a9308be912d35` is the whole
procedure — the deployment carried no migration to undo.

The immediate rollback image for the 2026-09-05 deployment was
`rnmdev/overseer:f5576b2e74bbacc39aee43858b6428e70da33499_uncommitted_bcc064ca040bff09`,
verified from the running container before deployment; the older table had
not recorded it. Its stopped container is retained by Kamal. The pre-deploy
custom-format dump is `/backups/overseer-pre-476a618-20260905.dump` in
`overseer-postgres-backups`, with an off-host copy on nid-dev at
`/home/peon/overseer-deploy-backups/overseer-pre-476a618-20260905.dump`.
Both copies have SHA-256
`07aba4f11bde6ce186ef25fb7254b55fe0733473b1071727a61f85b806ebb4c9`;
`pg_restore --list` validated the dump.

For a commit-only deployment, Kamal's default build also pushes `latest`.
To preserve the public release channel, build and push only the commit tag
with `--label service=overseer`, then use
`kamal deploy --skip-push --version=<sha>`. Kamal refuses an image without
that service label before switching traffic.

### Everyday deploy

Deploy from `/rnm/overseer/apps/server` after validation, using the gitignored
`.kamal/secrets` file there:

```sh
kamal config
kamal deploy
```

Then verify app health, proxy routes, the DB migration count and the persistent
volume mounts. Never put secrets into metadata or commits, and keep
`DATABASE_URL` pointed at `100.64.0.2:5439` on ps-data01.

Rollback has three independent levers: `kamal rollback <version>` for the
application; the Cloudflare A record back to 94.247.128.101 for traffic; and a
`pg_restore` of a verified custom-format dump for data — stop the target app
first, never overwrite the source, and never delete either host's volumes. The
shared-proxy loopback rollback is separate and is described in [its own
section](#shared-proxy-rollback).

## The database on ps-data01

Since 2026-11-03 the production database runs on the data host ps-data01
(`root@100.64.0.2`, hostname `nid-db`), not on the app host.

| | |
| --- | --- |
| Compose project | `/rnm/data/overseer/compose.yaml` (project `overseer-data`), directory 0700 |
| Credentials | `/rnm/data/overseer/.env`, mode 0600 — `POSTGRES_*`, never print it |
| Container | `overseer-postgres`, `postgres:16-alpine`, `restart: unless-stopped` |
| Port | `100.64.0.2:5439` → 5432, published on the Tailscale address only (the host firewall is off) |
| Volumes | external `overseer-postgres-data` and `overseer-postgres-backups`, copied at file level from ps-web01 |
| S3 backup | `/etc/cron.d/pg-backup-overseer` on ps-data01 (02:25 daily) runs `/usr/local/sbin/pg-backup-s3.sh overseer-postgres` into `s3://rnm-pg-backups/overseer-postgres/`; retention manifests in `/var/lib/pg-backup/overseer-postgres/` |

Kamal does not manage it: `deploy.yml` has no accessory, and `DATABASE_URL` in
the gitignored `/rnm/overseer/apps/server/.kamal/secrets` names
`100.64.0.2:5439`. The app container on ps-web01 reaches it over Tailscale
through the host. A `psql` console:

```sh
ssh root@100.64.0.2 'docker exec -it overseer-postgres psql -U overseer -d overseer'
```

Restart or upgrade it on ps-data01 with
`cd /rnm/data/overseer && docker compose up -d --wait`. Same major version only;
a major upgrade needs a dump and restore.

### The 2026-11-03 move

The move was a single detached script run on nid-dev as `peon` (log:
`/home/peon/overseer-db-move-20261103.log`). It stopped the app, then stopped
the old database and renamed it `overseer-postgres-old` with `restart=no`. It
ran a final rsync of both volumes (`/root/sync-volumes.sh overseer` on
ps-web01), brought up Compose on ps-data01 and switched `DATABASE_URL`. Last,
it ran `kamal app boot --version ef15c65f248239a03f1974646297537c4cc4d0a9`.
Outage: 18:38:07–18:38:32 UTC, about 25 s. Migrations stayed at 46, the app
came back healthy with zero restarts, and Peons resynced within seconds. A
manual S3 backup from ps-data01 succeeded right after.

Rollback, while the old copies are kept, loses every write made after
18:38 UTC. To roll back: stop the app, `docker compose stop` on ps-data01, then
on ps-web01 `docker rename overseer-postgres-old overseer-postgres && docker
update --restart unless-stopped overseer-postgres && docker start
overseer-postgres`. Restore the old `DATABASE_URL` from
`/home/peon/overseer-kamal-secrets.pre-data01-20261103` on nid-dev, then run
`kamal app boot --version <current>`. Move the cron back from
`/root/disabled-cron/pg-backup-overseer` on ps-web01, and remove the one on
ps-data01.

## The App Review demo instance

**Decommissioned on 2026-11-03** at the owner's request; it is no longer needed.
`https://demo.ovrseer.org` was a separate hand-run Overseer on nid-01 with its
own database. Everything was removed, data included, with no backup kept:

- the containers `overseer-demo-app`, `overseer-demo-app-prev` and
  `overseer-demo-postgres`;
- the volume `overseer-demo-postgres-data` and the network `overseer-demo`;
- `/root/overseer-demo.env`, `/root/overseer-demo-postgres.env` and the nginx
  vhost `demo.ovrseer.org`, with nginx reloaded;
- its two `rnmdev/overseer` images.

The Cloudflare DNS record for `demo.ovrseer.org` was left in place. The
production `OVERSEER_APP_REVIEW_DEMO=1` workspace on overseer.rnm.dev is a
different thing and was not touched.

## Cutover state (2026-07-20)

Production holds Kanat, Marat, Neo, Thor and the historical Smoke record with
their sessions, events and follow-up history. Nova and Nova's credential and
history are deliberately excluded from production and live only on dev.

The final pre-cutover database dump lives on nid-01 in the
`overseer-postgres-backups` volume, twice — `/backups/overseer-final-20260720T1301Z.dump`
and `/backups/overseer-final.dump`, both SHA-256
`de40548406eb652706a36dad7e127f749a0f11d1204c4e74708ecdbdb9181231`. The earlier
aborted attempt sits beside them as `/backups/overseer-final-20260720T1255Z.dump`.
List them with:

```sh
docker run --rm -v overseer-postgres-backups:/b alpine:3 ls -la /b
```

The dev box's copies were deleted on 2026-07-29 after verifying the remote ones
byte for byte, so that volume is the only place they exist — which is why the
safety invariants above forbid removing it.

Kanat is verified registered and heartbeating to production. During the first
aborted split an active Peon received 401 from the Nova-only dev database and
entered the daemon's durable-in-memory derecruited state; Kanat was re-pointed
without a daemon restart and recovered. Marat may still need re-enrollment or a
daemon restart if it observed that transient 401. Offline Neo and Thor will use
the canonical production URL when they return. Nova, if started, must have its
local `overseerUrl` pointed at https://overseer-dev.rnm.dev first, keeping its
existing dev credential — otherwise it calls production, where its credential is
intentionally absent, gets 401 and de-recruits.

## Turned off: preview hostnames

Tokenized web previews are **off**, on 2026-08-20, by removing
`OVERSEER_PREVIEW_DOMAIN` from production and from the dev instance. They never
worked: `*.preview.overseer.rnm.dev` points at 94.247.128.103 and the nginx and
app routing are prepared, but HTTPS fails during the Cloudflare TLS handshake
because the nested wildcard is not covered by the available edge certificate.
Dev never had working wildcard DNS at all.

Nothing was removed. Setting the variable again turns the feature back on, and
it is worth doing only once the nested host has a certificate or the hostname
design is flattened to a single label. Until then the route answers
`503 PREVIEWS_DISABLED`, the middleware claims no hosts, and an HTML artifact
opens as its own source instead of a rendered page.
