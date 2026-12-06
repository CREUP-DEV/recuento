#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  bash ./deploy.sh                    Build, push and deploy the current commit.
  bash ./deploy.sh --rollback         Go back to the image that ran before the last deploy.
  bash ./deploy.sh --rollback <tag>   Go back to a given tag (or full image reference).

Before building, a deploy runs `pnpm verify` (lint, formatting, typecheck,
tests) on the working tree the image is built from; DEPLOY_SKIP_VERIFY=1 skips
it in an emergency.

A rollback never reverts database migrations: an older image only works if the
migrations applied since are backwards compatible. A deploy that migrates dumps
the database first and stops if the dump fails, unless DEPLOY_DB_BACKUP=false or
PostgreSQL is external (no COMPOSE_POSTGRES_SERVICE in the Compose). See
DEPLOYMENT.md, "Rollback y copias".
USAGE
}

log() {
  printf '== %s ==\n' "$1"
}

require_command() {
  command -v "$1" >/dev/null 2>&1 || {
    printf 'ERROR: %s is not available locally\n' "$1" >&2
    exit 1
  }
}

# Under WSL (what a bare `bash` typed in PowerShell resolves to) the Linux ssh
# reads the distro's own ~/.ssh, without the keys and host aliases of
# %USERPROFILE%\.ssh. Windows' ssh.exe authenticates like every other shell.
resolve_ssh_bin() {
  SSH_BIN=ssh
  if [ -n "${WSL_DISTRO_NAME:-}" ] && command -v ssh.exe >/dev/null 2>&1; then
    SSH_BIN=ssh.exe
  fi
  require_command "$SSH_BIN"
}

load_env_file() {
  local env_file="$1"

  if [ -f "$env_file" ]; then
    set -a
    # shellcheck disable=SC1090
    . "$env_file"
    set +a
  fi
}

# The image is built from the working tree, so that tree is what must pass
# lint, formatting, the typechecks and the tests. DEPLOY_SKIP_VERIFY=1 skips it
# (an emergency fix when a check itself is broken).
run_verify() {
  case "${DEPLOY_SKIP_VERIFY:-}" in
    1 | true)
      log "Skip verify (DEPLOY_SKIP_VERIFY=$DEPLOY_SKIP_VERIFY)"
      return
      ;;
  esac

  log "Verify: lint, format, typecheck, tests"
  # No pnpm.cmd fallback under WSL (unlike ssh.exe and node.exe): bash cannot run
  # a .cmd shim, and a Windows pnpm installed with npm or corepack also leaves
  # an sh shim named pnpm next to it.
  if ! command -v pnpm >/dev/null 2>&1; then
    printf 'ERROR: pnpm is not available locally. Install it, or set DEPLOY_SKIP_VERIFY=1 to deploy without the checks.\n' >&2
    exit 1
  fi
  if [ ! -d node_modules ]; then
    printf 'ERROR: node_modules is missing. Run pnpm install first.\n' >&2
    exit 1
  fi
  if ! pnpm verify </dev/null; then
    printf 'ERROR: verify failed. Fix it, or set DEPLOY_SKIP_VERIFY=1 to deploy anyway.\n' >&2
    exit 1
  fi
}

# Recreating the container drops every live stream (the room's screens and the
# projector) and fails the Mesa's +1/-1 for a few seconds: never do it in the
# middle of a vote without being asked. Only votes visible to the public are
# seen here; a hidden open vote is not detected. When the check cannot run it
# fails closed: it asks on a terminal and stops otherwise.

# Asks to go on despite $1; stops the deploy unless the answer is yes. A yes is
# remembered, so the check after the build does not ask again.
confirm_deploy_or_abort() {
  local reason="$1" answer

  printf '%s\n' "$reason" >&2
  if [ -t 0 ]; then
    read -r -p "Deploying will cut the live counting for a few seconds. Deploy anyway? [y/N] " answer
    case "$answer" in
      y | Y | s | S)
        DEPLOY_ALLOW_OPEN_VOTE=true
        return
        ;;
    esac
  else
    printf 'Set DEPLOY_ALLOW_OPEN_VOTE=true to deploy anyway.\n' >&2
  fi
  printf 'ERROR: deploy cancelled\n' >&2
  exit 1
}

check_open_vote() {
  local site="$1" body vote_label node_bin=node

  if [ "${DEPLOY_ALLOW_OPEN_VOTE:-false}" = "true" ]; then
    log "Skip the open vote check (DEPLOY_ALLOW_OPEN_VOTE=true)"
    return
  fi

  log "Check for an open vote"
  # https://host/ would request //api/votes/active, which Nitro answers 404.
  while [ "${site%/}" != "$site" ]; do site="${site%/}"; done
  case "$site" in
    https://*) ;;
    *)
      confirm_deploy_or_abort "Cannot check for an open vote: '$site' is not an https URL (NUXT_DEPLOY_SITE_URL or NUXT_SITE_URL)."
      return
      ;;
  esac
  # Same reason as resolve_ssh_bin: under WSL the distro rarely has node, but
  # the Windows node.exe is on the PATH.
  if ! command -v node >/dev/null 2>&1 && [ -n "${WSL_DISTRO_NAME:-}" ] && command -v node.exe >/dev/null 2>&1; then
    node_bin=node.exe
  fi
  if ! command -v curl >/dev/null 2>&1 || ! command -v "$node_bin" >/dev/null 2>&1; then
    confirm_deploy_or_abort "Cannot check for an open vote: curl or node is missing locally."
    return
  fi
  if ! body="$(curl -fsS -m 10 "$site/api/votes/active" 2>/dev/null)"; then
    confirm_deploy_or_abort "Cannot check for an open vote: $site/api/votes/active did not answer."
    return
  fi

  vote_label="$(printf '%s' "$body" | "$node_bin" -e '
    let raw = ""
    process.stdin.on("data", (chunk) => (raw += chunk)).on("end", () => {
      try {
        const vote = JSON.parse(raw).data
        if (vote) process.stdout.write(`${vote.name ?? vote.id} (${vote.event?.name ?? "?"})`)
      } catch {
        process.stdout.write("unknown vote (unreadable answer)")
      }
    })
  ')"

  if [ -z "$vote_label" ]; then
    echo "    no open vote"
    return
  fi

  confirm_deploy_or_abort "A vote is open right now: $vote_label"
}

build_and_push_image() {
  local latest_image="${IMAGE_NAME}:latest"
  local build_site_url="$1"

  if docker buildx version >/dev/null 2>&1; then
    docker buildx build \
      --platform "$DOCKER_PLATFORM" \
      --build-arg "NUXT_SITE_URL=$build_site_url" \
      --build-arg "NUXT_UMAMI_HOST=${NUXT_UMAMI_HOST:-}" \
      --build-arg "NUXT_UMAMI_ID=${NUXT_UMAMI_ID:-}" \
      --build-arg "NUXT_UMAMI_TAG=${NUXT_UMAMI_TAG:-}" \
      -t "$IMAGE" \
      -t "$latest_image" \
      --push \
      .
    return
  fi

  docker build \
    --platform "$DOCKER_PLATFORM" \
    --build-arg "NUXT_SITE_URL=$build_site_url" \
    --build-arg "NUXT_UMAMI_HOST=${NUXT_UMAMI_HOST:-}" \
    --build-arg "NUXT_UMAMI_ID=${NUXT_UMAMI_ID:-}" \
    --build-arg "NUXT_UMAMI_TAG=${NUXT_UMAMI_TAG:-}" \
    -t "$IMAGE" \
    -t "$latest_image" \
    .
  docker push "$IMAGE"
  docker push "$latest_image"
}

# The remote script arrives on bash's stdin: a preamble of `export VAR=...`
# lines quoted with printf %q, then the script body in a quoted heredoc, so the
# body is never expanded locally and needs no escaping.
remote_run() {
  local mode="$1" var
  {
    printf 'export DEPLOY_MODE=%q\n' "$mode"
    for var in COMPOSE_DIR IMAGE IMAGE_NAME IMAGE_TAG ROLLBACK_TARGET APPLY_MIGRATIONS_ON_DEPLOY \
      COMPOSE_APP_SERVICE COMPOSE_POSTGRES_SERVICE COMPOSE_NGINX_SERVICE DEPLOY_IMAGE_RETENTION \
      DEPLOY_DB_BACKUP DEPLOY_DB_BACKUP_DIR DEPLOY_DB_BACKUP_RETENTION REMOTE_DONE_MARKER; do
      printf 'export %s=%q\n' "$var" "${!var-}"
    done
    cat <<'REMOTE'
set -euo pipefail

# Every docker compose call below reads /dev/null: bash reads this script from
# stdin, and a child that reads it (docker compose exec and run do, even with
# -T) swallows the rest of the script, which then ends early with status 0.
cd "$COMPOSE_DIR"

# The image that ran before the last deploy: what --rollback goes back to, and
# what the image cleanup never removes.
PREVIOUS_IMAGE_FILE=".recuento-previous-image"

# Status 0 if the Compose has service $1, 1 if not, 2 if the Compose cannot be
# read. Never piped into `grep -q`: under pipefail, grep exiting early can make
# docker compose fail on the closed pipe and turn a yes into a no.
has_service() {
  local services
  services="$(docker compose config --services </dev/null)" || return 2
  grep -qxF "$1" <<<"$services"
}

container_health() {
  local container_id
  container_id="$(docker compose ps -q "$COMPOSE_APP_SERVICE" </dev/null 2>/dev/null || true)"
  [ -n "$container_id" ] || {
    echo missing
    return
  }
  docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$container_id" 2>/dev/null || echo missing
}

running_image() {
  local container_id
  container_id="$(docker compose ps -q "$COMPOSE_APP_SERVICE" </dev/null 2>/dev/null || true)"
  [ -n "$container_id" ] || return 0
  docker inspect --format '{{.Config.Image}}' "$container_id" 2>/dev/null || true
}

# ID of the image the app container actually runs (not the name it was started
# with, which may be a tag that has moved since).
running_image_id() {
  local container_id
  container_id="$(docker compose ps -q "$COMPOSE_APP_SERVICE" </dev/null 2>/dev/null || true)"
  [ -n "$container_id" ] || return 0
  docker inspect --format '{{.Image}}' "$container_id" 2>/dev/null || true
}

# An immutable reference for image ID $1 ($2: the name it ran under): its
# registry digest, else its tag, but only while that tag still names $1. A tag
# can move: each deploy pushes ':latest', and two deploys from the same commit
# with a different working tree push the same sha tag, so the pull above may
# already point it at the new build. Prints nothing if neither is safe; the
# caller then keeps the previous rollback target.
immutable_image_ref() {
  local image_id="$1" name="$2" digests digest="" tag_id line
  digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image_id" 2>/dev/null </dev/null || true)"
  while IFS= read -r line; do
    case "$line" in
      "$IMAGE_NAME"@*)
        digest="$line"
        break
        ;;
    esac
  done <<<"$digests"
  if [ -n "$digest" ]; then
    printf '%s\n' "$digest"
    return
  fi
  case "$name" in
    "" | *:latest | *@*) ;;
    "$IMAGE_NAME":*)
      tag_id="$(docker image inspect --format '{{.Id}}' "$name" 2>/dev/null </dev/null || true)"
      if [ -n "$tag_id" ] && [ "$tag_id" = "$image_id" ]; then
        printf '%s\n' "$name"
      fi
      ;;
  esac
}

backup_database() {
  local conn dir stamp file size service_status=0
  local pg_host pg_port pg_db pg_user pg_pass_line

  if [ "$DEPLOY_DB_BACKUP" != "true" ]; then
    echo "== Skip the database dump (DEPLOY_DB_BACKUP=$DEPLOY_DB_BACKUP) =="
    return
  fi
  has_service "$COMPOSE_POSTGRES_SERVICE" || service_status=$?
  if [ "$service_status" -eq 2 ]; then
    echo "ERROR: docker compose config failed; not migrating without a dump." >&2
    exit 1
  fi
  if [ "$service_status" -ne 0 ]; then
    echo "WARNING: no '$COMPOSE_POSTGRES_SERVICE' service in this Compose; migrating WITHOUT a dump." >&2
    echo "         Back up the external database yourself before risky migrations." >&2
    return
  fi

  echo "== Dump the database before migrating =="
  # The app's own DATABASE_URL, split by the image's node into host, port,
  # database, user and a .pgpass line (decoded and escaped). The password then
  # never appears on a command line: `ps` on the VPS shows every argv,
  # including those of processes inside containers.
  # A parse error is caught: node's own error would print the URL, password
  # included.
  if ! conn="$(docker compose run --rm --no-deps -T "$COMPOSE_APP_SERVICE" -e '
    try {
      const url = new URL(process.env.DATABASE_URL || "")
      const dec = (value) => decodeURIComponent(value)
      const esc = (value) => value.replace(/[\\:]/g, "\\$&")
      const host = url.hostname, port = url.port || "5432"
      const db = dec(url.pathname.replace(/^\//, "")), user = dec(url.username)
      process.stdout.write([host, port, db, user, [host, port, db, user, dec(url.password)].map(esc).join(":")].join("\n"))
    } catch {
      process.stderr.write("DATABASE_URL is not a valid URL (percent-encode special characters in the password)\n")
      process.exit(1)
    }
  ' </dev/null)"; then
    echo "ERROR: could not read DATABASE_URL through $COMPOSE_APP_SERVICE; not migrating without a dump." >&2
    exit 1
  fi
  {
    IFS= read -r pg_host || true
    IFS= read -r pg_port || true
    IFS= read -r pg_db || true
    IFS= read -r pg_user || true
    IFS= read -r pg_pass_line || true
  } <<<"$conn"
  if [ -z "$pg_host" ] || [ -z "$pg_db" ] || [ -z "$pg_user" ]; then
    echo "ERROR: DATABASE_URL in $COMPOSE_APP_SERVICE is empty or incomplete; not migrating without a dump." >&2
    exit 1
  fi

  dir="$DEPLOY_DB_BACKUP_DIR"
  (umask 077 && mkdir -p "$dir")
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  file="$dir/recuento-$stamp-before-$IMAGE_TAG.dump"
  # The .pgpass line goes in on stdin (printf is a bash builtin, so it never
  # shows in `ps`) and lives in a 0600 temporary file inside the container.
  if ! (umask 077 && printf '%s\n' "$pg_pass_line" | docker compose exec -T \
    -e PGHOST="$pg_host" -e PGPORT="$pg_port" -e PGDATABASE="$pg_db" -e PGUSER="$pg_user" \
    "$COMPOSE_POSTGRES_SERVICE" sh -c '
      umask 077
      PGPASSFILE="$(mktemp)" || exit 1
      export PGPASSFILE
      cat >"$PGPASSFILE"
      pg_dump --format=custom --no-owner --no-password
      status=$?
      rm -f "$PGPASSFILE"
      exit "$status"
    ' >"$file.partial"); then
    rm -f "$file.partial"
    echo "ERROR: pg_dump failed; not migrating without a dump." >&2
    exit 1
  fi
  if [ ! -s "$file.partial" ]; then
    rm -f "$file.partial"
    echo "ERROR: pg_dump produced an empty file; not migrating without a dump." >&2
    exit 1
  fi
  mv "$file.partial" "$file"
  size="$(du -h "$file" | cut -f1)"
  echo "    $COMPOSE_DIR/$file ($size)"

  if [ "$DEPLOY_DB_BACKUP_RETENTION" -gt 0 ]; then
    find "$dir" -maxdepth 1 -name 'recuento-*.dump' -type f -printf '%T@ %p\n' |
      sort -rn | tail -n +"$((DEPLOY_DB_BACKUP_RETENTION + 1))" | cut -d' ' -f2- |
      while read -r old; do rm -f "$old"; done
  fi
}

wait_until_healthy() {
  local container_id status=missing
  container_id="$(docker compose ps -q "$COMPOSE_APP_SERVICE" </dev/null)"
  for _ in $(seq 1 50); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}no-healthcheck{{end}}' "$container_id" 2>/dev/null || echo missing)"
    case "$status" in
      healthy | no-healthcheck | missing) break ;;
    esac
    sleep 3
  done
  case "$status" in
    healthy) echo "    healthy" ;;
    no-healthcheck) echo "    no healthcheck defined, not waiting" ;;
    *)
      echo "ERROR: $COMPOSE_APP_SERVICE is $status. Last logs:" >&2
      docker compose logs --tail 80 "$COMPOSE_APP_SERVICE" </dev/null >&2 || true
      if [ "$DEPLOY_MODE" = "deploy" ] && [ -s "$PREVIOUS_IMAGE_FILE" ]; then
        echo "To go back to $(cat "$PREVIOUS_IMAGE_FILE"), run locally: bash ./deploy.sh --rollback" >&2
      fi
      exit 1
      ;;
  esac
}

persist_image() {
  echo "== Persist RECUENTO_IMAGE in .env =="
  # Without this, RECUENTO_IMAGE only exists in this SSH session. Any later bare
  # `docker compose up -d` (a reboot, a manual restart, bringing up another
  # service) would resolve ${RECUENTO_IMAGE:-...} back to its ':latest' fallback
  # and silently revert this container to whatever ':latest' is cached locally --
  # which can be arbitrarily stale, since deploys pull the sha tag, never
  # ':latest'. Compose auto-loads .env from the project dir on every invocation.
  # The upsert is anchored on ^RECUENTO_IMAGE= so other projects' keys in the
  # same shared .env are left untouched.
  local line="RECUENTO_IMAGE=$RECUENTO_IMAGE" tmp_env
  if [ -f .env ] && grep -q '^RECUENTO_IMAGE=' .env; then
    tmp_env="$(mktemp)"
    sed "s|^RECUENTO_IMAGE=.*|$line|" .env >"$tmp_env"
    cat "$tmp_env" >.env
    rm -f "$tmp_env"
  else
    # Never glue the line onto another project's last key.
    if [ -s .env ] && [ -n "$(tail -c1 .env)" ]; then
      printf '\n' >>.env
    fi
    printf '%s\n' "$line" >>.env
  fi
  echo "    $line"
}

reload_nginx() {
  if has_service "$COMPOSE_NGINX_SERVICE"; then
    echo "== Reload NGINX =="
    docker compose exec -T "$COMPOSE_NGINX_SERVICE" nginx -s reload </dev/null
  fi
}

cleanup_old_images() {
  local retention="$DEPLOY_IMAGE_RETENTION"
  local keep_ids kept=0 removed=0 image_id full_id previous

  if [ "$retention" -le 0 ]; then
    echo "== Skip old image cleanup =="
    return
  fi

  echo "== Clean old Docker images =="
  # Newest first, sorted here (the containerd image store does not list them
  # in creation order); the deployed image and the rollback target always stay.
  keep_ids=" $(docker image inspect --format '{{.Id}}' "$RECUENTO_IMAGE" 2>/dev/null || true) "
  if [ -s "$PREVIOUS_IMAGE_FILE" ]; then
    previous="$(cat "$PREVIOUS_IMAGE_FILE")"
    keep_ids="$keep_ids$(docker image inspect --format '{{.Id}}' "$previous" 2>/dev/null || true) "
  fi
  while read -r image_id; do
    [ -n "$image_id" ] || continue
    full_id="$(docker image inspect --format '{{.Id}}' "$image_id")"
    if [[ "$keep_ids" == *" $full_id "* ]] || [ "$kept" -lt "$retention" ]; then
      kept=$((kept + 1))
      continue
    fi
    if docker image rm -f "$image_id" >/dev/null 2>&1; then
      removed=$((removed + 1))
    fi
  done < <(docker image ls "$IMAGE_NAME" --format '{{.CreatedAt}}|{{.ID}}' | sort -r | cut -d'|' -f2 | awk '!seen[$0]++')
  echo "    kept $kept, removed $removed"
}

if [ "$DEPLOY_MODE" = "rollback" ]; then
  target="$ROLLBACK_TARGET"
  if [ -z "$target" ]; then
    if [ ! -s "$PREVIOUS_IMAGE_FILE" ]; then
      echo "ERROR: no $PREVIOUS_IMAGE_FILE in $COMPOSE_DIR; pass a tag: bash ./deploy.sh --rollback <tag>" >&2
      exit 1
    fi
    target="$(cat "$PREVIOUS_IMAGE_FILE")"
  fi
  export RECUENTO_IMAGE="$target"
  echo "== Roll back $(running_image || true) -> $RECUENTO_IMAGE =="
  echo "    Database migrations are NOT reverted."

  # Pull only if missing: a rollback must still work when the registry is
  # down or its credentials expired, and the target is normally still cached.
  if docker image inspect "$RECUENTO_IMAGE" >/dev/null 2>&1 </dev/null; then
    echo "== Image is already on this host; skip pull =="
  else
    echo "== Pull image =="
    docker compose pull "$COMPOSE_APP_SERVICE" </dev/null
  fi

  echo "== Recreate containers =="
  docker compose up -d --no-deps "$COMPOSE_APP_SERVICE" </dev/null

  echo "== Wait for the app to be healthy =="
  wait_until_healthy
  persist_image
  reload_nginx
  echo "$REMOTE_DONE_MARKER"
  exit 0
fi

# Per-project var (compose reads ${RECUENTO_IMAGE:-...}), never a bare IMAGE.
export RECUENTO_IMAGE="$IMAGE"
previous_image="$(running_image || true)"
previous_image_id="$(running_image_id || true)"
# Only an image that is up and healthy is worth going back to. After a failed
# deploy the broken container keeps running: fixing forward must not make it
# the rollback target (nor let the cleanup delete the last good image).
if [ -n "$previous_image" ]; then
  previous_health="$(container_health)"
  case "$previous_health" in
    healthy | no-healthcheck) ;;
    *)
      echo "== Running $previous_image is $previous_health; rollback target stays $(cat "$PREVIOUS_IMAGE_FILE" 2>/dev/null || echo unset) =="
      previous_image=""
      ;;
  esac
fi

echo "== Pull images =="
docker compose pull "$COMPOSE_APP_SERVICE" </dev/null

if [ "$APPLY_MIGRATIONS_ON_DEPLOY" = "true" ]; then
  if has_service "$COMPOSE_POSTGRES_SERVICE"; then
    echo "== Ensure postgres is running =="
    # Started if stopped, never recreated: on the VPS it is the PostgreSQL
    # shared by every project, and a plain `up -d` (or a run/up of the app
    # without --no-deps) recreates it whenever its config drifted.
    docker compose up -d --no-recreate --wait --wait-timeout 120 "$COMPOSE_POSTGRES_SERVICE" </dev/null
  fi

  backup_database

  echo "== Apply database migrations =="
  docker compose run -T --rm --no-deps "$COMPOSE_APP_SERVICE" /app/ops/migrate.mjs </dev/null
fi

if [ -n "$previous_image" ] && [ -n "$previous_image_id" ]; then
  new_image_id="$(docker image inspect --format '{{.Id}}' "$RECUENTO_IMAGE" 2>/dev/null </dev/null || true)"
  if [ "$previous_image_id" = "$new_image_id" ]; then
    echo "== Same image as the running one; rollback target stays $(cat "$PREVIOUS_IMAGE_FILE" 2>/dev/null || echo unset) =="
  else
    previous_ref="$(immutable_image_ref "$previous_image_id" "$previous_image")"
    if [ -n "$previous_ref" ]; then
      printf '%s\n' "$previous_ref" >"$PREVIOUS_IMAGE_FILE"
      echo "== Rollback target: $previous_ref (was running as $previous_image) =="
    else
      echo "== No immutable reference for $previous_image; rollback target stays $(cat "$PREVIOUS_IMAGE_FILE" 2>/dev/null || echo unset) =="
    fi
  fi
fi

echo "== Recreate containers =="
docker compose up -d --no-deps "$COMPOSE_APP_SERVICE" </dev/null

echo "== Wait for the app to be healthy =="
wait_until_healthy
persist_image
reload_nginx
cleanup_old_images

echo "$REMOTE_DONE_MARKER"
REMOTE
  } | "$SSH_BIN" "$VPS_HOST" 'bash -se'
}

DEPLOY_MODE=deploy
ROLLBACK_TARGET=""
case "${1:-}" in
  "") ;;
  --rollback)
    DEPLOY_MODE=rollback
    ROLLBACK_TARGET="${2:-}"
    ;;
  -h | --help)
    usage
    exit 0
    ;;
  *)
    usage >&2
    exit 1
    ;;
esac

# The remote side must say it finished: a script cut short (a swallowed stdin,
# a dropped connection) cannot pass for a successful deploy.
REMOTE_DONE_MARKER="== Remote deploy done =="

load_env_file ".env"

: "${VPS_HOST:?ERROR: VPS_HOST is required}"
: "${REMOTE_DIR:?ERROR: REMOTE_DIR is required}"
: "${NUXT_SITE_URL:?ERROR: NUXT_SITE_URL is required}"

require_command docker
resolve_ssh_bin
require_command git

IMAGE_NAME="${IMAGE_NAME:-ghcr.io/creup-dev/recuento}"
IMAGE_TAG="${IMAGE_TAG:-$(git rev-parse --short HEAD)}"
IMAGE="${IMAGE:-${IMAGE_NAME}:${IMAGE_TAG}}"
DOCKER_PLATFORM="${DOCKER_PLATFORM:-linux/amd64}"
APPLY_MIGRATIONS_ON_DEPLOY="${APPLY_MIGRATIONS_ON_DEPLOY:-true}"
COMPOSE_DIR="${COMPOSE_DIR:-$REMOTE_DIR}"
COMPOSE_APP_SERVICE="${COMPOSE_APP_SERVICE:-app}"
COMPOSE_POSTGRES_SERVICE="${COMPOSE_POSTGRES_SERVICE:-postgres}"
COMPOSE_NGINX_SERVICE="${COMPOSE_NGINX_SERVICE:-nginx}"
GHCR_LOGIN="${GHCR_LOGIN:-false}"
DEPLOY_IMAGE_RETENTION="${DEPLOY_IMAGE_RETENTION:-2}"
DEPLOY_DB_BACKUP="${DEPLOY_DB_BACKUP:-true}"
DEPLOY_DB_BACKUP_DIR="${DEPLOY_DB_BACKUP_DIR:-backups/recuento}"
DEPLOY_DB_BACKUP_RETENTION="${DEPLOY_DB_BACKUP_RETENTION:-10}"
BUILD_SITE_URL="${NUXT_DEPLOY_SITE_URL:-$NUXT_SITE_URL}"

for numeric in DEPLOY_IMAGE_RETENTION DEPLOY_DB_BACKUP_RETENTION; do
  if ! [[ "${!numeric}" =~ ^[0-9]+$ ]]; then
    printf 'ERROR: %s must be a non-negative integer\n' "$numeric" >&2
    exit 1
  fi
done

if [ "$DEPLOY_MODE" = "rollback" ]; then
  # A tag alone means this image name; a full reference is used as is.
  if [ -n "$ROLLBACK_TARGET" ] && [[ "$ROLLBACK_TARGET" != */* ]]; then
    ROLLBACK_TARGET="${IMAGE_NAME}:${ROLLBACK_TARGET}"
  fi
  log "Roll back on the VPS to ${ROLLBACK_TARGET:-the previous image}"
else
  run_verify
  check_open_vote "$BUILD_SITE_URL"

  if [ "$GHCR_LOGIN" = "true" ]; then
    : "${GHCR_USERNAME:?ERROR: GHCR_USERNAME is required when GHCR_LOGIN=true}"
    : "${GHCR_TOKEN:?ERROR: GHCR_TOKEN is required when GHCR_LOGIN=true}"
    log "GHCR login"
    echo "$GHCR_TOKEN" | docker login ghcr.io -u "$GHCR_USERNAME" --password-stdin
  fi

  log "Build and push: $IMAGE"
  build_and_push_image "$BUILD_SITE_URL"

  # The build takes minutes: a vote may have opened in the meantime.
  check_open_vote "$BUILD_SITE_URL"

  log "Deploy to VPS with docker compose"
fi

remote_log="$(mktemp)"
trap 'rm -f "$remote_log"' EXIT
remote_run "$DEPLOY_MODE" | tee "$remote_log"
if ! grep -qxF "$REMOTE_DONE_MARKER" "$remote_log"; then
  printf 'ERROR: the remote deploy stopped before its last step\n' >&2
  exit 1
fi

if [ "$DEPLOY_MODE" = "rollback" ]; then
  printf 'Rollback finished successfully\n'
else
  printf 'Deploy finished successfully\n'
fi
