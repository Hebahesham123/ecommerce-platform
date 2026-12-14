#!/usr/bin/env bash
# The platform: many separate stores on this server, each one a full copy of the shop
# (its own database, files, website, theme and dashboard login). Nothing is shared
# between stores except the code they run and the front door that owns ports 80/443.
#
#   platform.sh create <slug> <domain> "<Store name>" [owner-login]
#   platform.sh list
#   platform.sh info <slug>
#   platform.sh stop <slug>          close the store (its address shows "closed")
#   platform.sh start <slug>         open it again
#   platform.sh password <slug>      new dashboard password for the owner
#   platform.sh backup <slug>|--all  database copy in /home/deploy/platform/backups/<slug>
#   platform.sh migrate <slug>|--all apply new migrations from the code
#   platform.sh roll <image-tag>     move every open store to a new build (deploy-web.sh)
#   platform.sh delete <slug> --yes  final backup, then remove the store for good
#   platform.sh setup                one-time: connect the front door (idempotent)
#
# BeautyBar itself is not a platform store: it stays in /opt/store as before.
# Store files: /home/deploy/platform/stores/<slug>/ (secrets, mode 700). Log: /home/deploy/platform/platform.log
set -euo pipefail
umask 077

PLAT=/home/deploy/platform
STORES=$PLAT/stores
EDGE=$PLAT/edge
BACKUPS=$PLAT/backups
LOG=$PLAT/platform.log
FRONT=/opt/store                       # BeautyBar's stack: its Caddy is the front door
SRC=${PLATFORM_SRC:-/opt/store/web-src} # the code (deploy-web.sh keeps it at GitHub main)
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
COMPOSE=$HERE/store-compose.yml
EDGE_NET=platform_edge
EDGE_SUBNET=172.30.0.0/24
FRONT_IP=172.30.0.2

say() { echo "[$(date -u +%FT%TZ)] $*" | tee -a "$LOG" >&2; }
die() { echo "error: $*" >&2; exit 1; }
# stdin is passed through: psql_store reads SQL files from it.
dc() { local s=$1; shift; docker compose -p "store-$s" --project-directory "$PLAT" -f "$COMPOSE" --env-file "$STORES/$s/.env" "$@"; }
psql_store() { local s=$1; shift; dc "$s" exec -T postgres psql -U postgres -d app -v ON_ERROR_STOP=1 -q "$@"; }
sql_value() { dc "$1" exec -T postgres psql -U postgres -d app -Atc "$2" </dev/null; }
rand() { openssl rand -hex "${1:-32}"; }
b64url() { openssl base64 -A | tr '+/' '-_' | tr -d '='; }
jwt() { # role secret -> a 10-year API key, the same shape as scripts/make-jwt-keys.mjs
  local iat exp h p s
  iat=$(date +%s); exp=$((iat + 10 * 365 * 24 * 3600))
  h=$(printf '{"alg":"HS256","typ":"JWT"}' | b64url)
  p=$(printf '{"role":"%s","iss":"store","iat":%d,"exp":%d}' "$1" "$iat" "$exp" | b64url)
  s=$(printf '%s.%s' "$h" "$p" | openssl dgst -sha256 -hmac "$2" -binary | b64url)
  printf '%s.%s.%s' "$h" "$p" "$s"
}
password() { # readable, 16 characters, no look-alikes (no "head": a broken pipe would stop the script)
  local p
  p=$(openssl rand -base64 96 | LC_ALL=C tr -dc 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789')
  printf '%s' "${p:0:16}"
}
bcrypt_b64() { docker run --rm caddy:2.8.4 caddy hash-password --plaintext "$1" | tr -d '\n' | base64 -w0; }
valid_slug() { [[ $1 =~ ^[a-z][a-z0-9-]{1,30}$ ]]; }
need_store() { valid_slug "$1" && [ -f "$STORES/$1/.env" ] || die "no store called '$1' (platform.sh list)"; }
conf() { grep -m1 "^$2=" "$STORES/$1/store.conf" 2>/dev/null | cut -d= -f2-; }
# PLATFORM_IMAGE picks a build by hand (testing a branch); normally BeautyBar's live one.
current_image() { echo "${PLATFORM_IMAGE:-store-web:$(cat "$FRONT/.web-current")}"; }
front_reload() {
  ( cd "$FRONT" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile </dev/null ) >/dev/null 2>&1
}

edge_open() { # slug domain
  cat >"$EDGE/$1.caddy" <<EOF
# Store "$1", written by platform.sh. HTTPS here; the store's own gateway does the rest.
$2 {
	reverse_proxy store-$1-gw:80 {
		flush_interval -1
	}
}
$2:9443 {
	reverse_proxy store-$1-gw:9443
}
EOF
  chmod 644 "$EDGE/$1.caddy"
}
edge_closed() { # slug domain
  cat >"$EDGE/$1.caddy" <<EOF
# Store "$1" is closed (platform.sh stop $1).
$2, $2:9443 {
	respond "This store is closed." 503
}
EOF
  chmod 644 "$EDGE/$1.caddy"
}
edge_apply() { # slug: reload the front door; undo this store's file if it is refused
  if ! front_reload; then
    mv "$EDGE/$1.caddy" "$EDGE/$1.caddy.refused"
    front_reload || true
    die "the front door refused the address for '$1' (kept as $EDGE/$1.caddy.refused)"
  fi
}

wait_web() { # slug -> 0 when the website answers
  local i
  for i in $(seq 1 60); do
    dc "$1" exec -T web wget -qO- http://127.0.0.1:3000/robots.txt </dev/null >/dev/null 2>&1 && return 0
    sleep 3
  done
  return 1
}

# ---------------------------------------------------------------------------- setup --
cmd_setup() {
  install -d -m 755 "$PLAT" "$EDGE"
  install -d -m 700 "$STORES" "$BACKUPS"
  touch "$LOG"
  [ -f "$EDGE/_platform.caddy" ] || { echo "# Stores add their addresses here (platform.sh)." >"$EDGE/_platform.caddy"; chmod 644 "$EDGE/_platform.caddy"; }
  docker network inspect "$EDGE_NET" >/dev/null 2>&1 || docker network create --subnet "$EDGE_SUBNET" "$EDGE_NET" >/dev/null
  local changed=0
  if [ ! -f "$FRONT/docker-compose.override.yml" ]; then
    cat >"$FRONT/docker-compose.override.yml" <<EOF
# The platform (infra/platform/platform.sh): BeautyBar's Caddy is also the front door
# for every platform store. It reads their addresses from /home/deploy/platform/edge and
# reaches their gateways on the "$EDGE_NET" network.
services:
  caddy:
    volumes:
      - $EDGE:/etc/caddy/stores:ro
    networks:
      edge:
        ipv4_address: $FRONT_IP
networks:
  edge:
    name: $EDGE_NET
    external: true
EOF
    chmod 644 "$FRONT/docker-compose.override.yml"
    changed=1
  fi
  if ! grep -q '^import /etc/caddy/stores/\*.caddy' "$FRONT/Caddyfile"; then
    cp "$FRONT/Caddyfile" "$FRONT/Caddyfile.bak-before-platform"
    printf '\n# Platform stores (infra/platform/platform.sh): one file per store.\nimport /etc/caddy/stores/*.caddy\n' >>"$FRONT/Caddyfile"
    changed=1
  fi
  if [ "$changed" = 1 ]; then
    say "setup: connecting the front door (Caddy restarts for a few seconds)"
    ( cd "$FRONT" && docker compose up -d --no-deps caddy </dev/null )
  fi
  echo "ok: platform ready"
}

# --------------------------------------------------------------------------- create --
cmd_create() {
  local slug=${1:-} domain=${2:-} name=${3:-} owner=${4:-}
  valid_slug "$slug" || die "slug: lowercase letters, digits and dashes, 2-31 characters, starting with a letter"
  [[ $domain =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "domain looks wrong: '$domain'"
  [ -n "$name" ] || die "give the store's name"
  owner=${owner:-$slug}
  [[ $owner =~ ^[A-Za-z0-9._@-]{3,60}$ ]] || die "owner login: 3-60 letters, digits or . _ @ -"
  [ -e "$STORES/$slug" ] && die "a store called '$slug' already exists"
  grep -rqsx "DOMAIN=$domain" "$STORES"/*/store.conf && die "another store already uses $domain"
  [ "$domain" = "$(grep -m1 '^DB_API_HOST=' "$FRONT/.env" | cut -d= -f2-)" ] && die "$domain is BeautyBar's address"
  grep -q '^import /etc/caddy/stores/\*.caddy' "$FRONT/Caddyfile" || die "run 'platform.sh setup' first"
  [ -s "$FRONT/.web-current" ] || die "no website build yet (deploy-web.sh)"

  local dir=$STORES/$slug
  install -d -m 700 "$dir"
  say "create $slug ($domain, \"$name\")"

  local pg_pw auth_pw jwt_secret gate s3_key s3_secret owner_pw
  pg_pw=$(rand 24); auth_pw=$(rand 24); jwt_secret=$(rand 32); gate=$(rand 24)
  s3_key=$(rand 10); s3_secret=$(rand 24); owner_pw=$(password)
  local service anon
  service=$(jwt service_role "$jwt_secret"); anon=$(jwt anon "$jwt_secret")

  cat >"$dir/.env" <<EOF
STORE_SLUG=$slug
STORE_DOMAIN=$domain
WEB_IMAGE=$(current_image)
POSTGRES_PASSWORD=$pg_pw
AUTHENTICATOR_PASSWORD=$auth_pw
JWT_SECRET=$jwt_secret
DATABASE_GATE=$gate
EOF

  # Only what this store needs. None of BeautyBar's keys (Meta, Firebase, AI, n8n...):
  # the owner connects their own from the dashboard, or we add them here per store.
  cat >"$dir/web.env" <<EOF
NEXT_PUBLIC_SITE_URL=https://$domain
DATABASE_API_URL=http://caddy:8080
DATABASE_API_KEY=$service
DATABASE_GATE=$gate
NEXT_PUBLIC_SUPABASE_URL=https://$domain
NEXT_PUBLIC_SUPABASE_ANON_KEY=$anon
SUPABASE_SERVICE_ROLE_KEY=$service
STORAGE_DRIVER=s3
S3_ENDPOINT=https://$domain:9443
S3_PUBLIC_URL=https://$domain/media
S3_BUCKET=store-media
S3_ACCESS_KEY_ID=$s3_key
S3_SECRET_ACCESS_KEY=$s3_secret
STORE_SESSION_SECRET=$(rand 32)
ADMIN_SESSION_SECRET=$(rand 32)
ADMIN_LOGIN_MODE=session
ADMIN_GATE_USER=$owner
ADMIN_GATE_HASH=$(bcrypt_b64 "$owner_pw")
INBOX_API_SECRET=$(rand 24)
OTP_WEBHOOK_SECRET=$(rand 24)
META_CAPI_WEBHOOK_SECRET=$(rand 24)
# BeautyBar's n8n must never get this store's sign-in codes or orders. Until the store
# has its own, these lead nowhere (the code treats an unreachable address as not sent).
OTP_WEBHOOK_URL=http://127.0.0.1:9/not-set-up
ORDER_RELAY_WEBHOOK_URL=http://127.0.0.1:9/not-set-up
EOF

  cat >"$dir/s3.json" <<EOF
{
  "identities": [
    { "name": "anonymous", "actions": ["Read:store-media"] },
    { "name": "store-app",
      "credentials": [{ "accessKey": "$s3_key", "secretKey": "$s3_secret" }],
      "actions": ["Admin", "Read", "List", "Tagging", "Write"] }
  ]
}
EOF

  # The gateway follows BeautyBar's front door rules exactly, minus HTTPS (the front door
  # does it) and minus BeautyBar's n8n exception on the database API.
  {
    printf '{\n\tauto_https off\n\tservers {\n\t\ttrusted_proxies static %s\n\t}\n}\n\n' "$EDGE_SUBNET"
    grep -v 'not remote_ip 148\.230\.117\.48' "$FRONT/Caddyfile" | sed '/^# Platform stores/,$d'
  } >"$dir/Caddyfile"
  cp "$FRONT/default.vcl" "$dir/default.vcl"
  chmod 644 "$dir/Caddyfile" "$dir/default.vcl" "$dir/s3.json"

  printf 'NAME=%s\nDOMAIN=%s\nOWNER=%s\nCREATED=%s\n' "$name" "$domain" "$owner" "$(date -u +%FT%TZ)" >"$dir/store.conf"
  printf '%s\n' "$owner_pw" >"$dir/OWNER-PASSWORD"

  # The database: roles, then every migration in order, each in one transaction.
  dc "$slug" up -d postgres >/dev/null 2>&1
  local i
  for i in $(seq 1 40); do dc "$slug" exec -T postgres pg_isready -U postgres -d app </dev/null >/dev/null 2>&1 && break; sleep 2; done
  sleep 2
  psql_store "$slug" -v authenticator_password="$auth_pw" <"$HERE/bootstrap.sql" >/dev/null
  migrate_store "$slug" quiet || die "store '$slug' was made but a migration failed: see $LOG. Fix, then: platform.sh migrate $slug"
  psql_store "$slug" -v store_name="$name" <"$HERE/fresh-store.sql" >/dev/null

  dc "$slug" up -d >/dev/null 2>&1
  # The file store's bucket (its S3 API refuses uploads to a bucket that does not exist).
  for i in $(seq 1 30); do
    if echo "s3.bucket.create -name store-media" | dc "$slug" exec -T files weed shell >/dev/null 2>&1; then break; fi
    sleep 2
  done

  edge_open "$slug" "$domain"
  edge_apply "$slug"
  wait_web "$slug" || say "warning: $slug's website did not answer yet (platform.sh info $slug)"
  say "created $slug: https://$domain/admin-login  login: $owner  (password in $dir/OWNER-PASSWORD)"
  echo "Store:      https://$domain"
  echo "Dashboard:  https://$domain/admin-login"
  echo "Login:      $owner"
  echo "Password:   cat $dir/OWNER-PASSWORD"
}

# -------------------------------------------------------------------------- migrate --
# Apply, in order, every migration file this store has not had yet. Stops at the first
# failure: later migrations may depend on it.
migrate_store() {
  local slug=$1 quiet=${2:-} f n done_list count=0
  done_list=$(sql_value "$slug" "select name from platform_migrations" 2>/dev/null) || {
    say "migrate $slug: cannot read platform_migrations"; return 1; }
  for f in "$SRC"/supabase/migrations/*.sql; do
    n=$(basename "$f")
    grep -qxF "$n" <<<"$done_list" && continue
    if ! psql_store "$slug" -1 <"$f" >"$PLAT/.migrate-$slug.out" 2>&1; then
      say "migrate $slug: $n FAILED: $(grep -m1 ERROR "$PLAT/.migrate-$slug.out" || tail -1 "$PLAT/.migrate-$slug.out")"
      return 1
    fi
    sql_value "$slug" "insert into platform_migrations(name) values ('$n') on conflict do nothing" >/dev/null
    count=$((count + 1))
  done
  rm -f "$PLAT/.migrate-$slug.out"
  if [ "$count" -gt 0 ]; then
    sql_value "$slug" "notify pgrst, 'reload schema'" >/dev/null 2>&1 || true
    say "migrate $slug: applied $count"
  elif [ -z "$quiet" ]; then
    say "migrate $slug: nothing new"
  fi
  return 0
}

stores() { local d; for d in "$STORES"/*/; do [ -f "$d/.env" ] && basename "$d"; done; }
is_open() { [ -f "$EDGE/$1.caddy" ] && ! grep -q 'is closed' "$EDGE/$1.caddy"; }

cmd_migrate() {
  local t=${1:-} s rc=0
  if [ "$t" = "--all" ]; then
    for s in $(stores); do is_open "$s" || continue; backup_store "$s" >/dev/null && migrate_store "$s" || rc=1; done
    return $rc
  fi
  need_store "$t"; backup_store "$t" >/dev/null; migrate_store "$t"
}

# ----------------------------------------------------------------------------- roll --
# Called by deploy-web.sh after BeautyBar is live on a new build: each open store gets
# the new migrations, then the new build. A store whose migration fails keeps its old
# build (and says so); a store whose new build does not answer goes back to the old one.
cmd_roll() {
  local tag=${1:-} s old
  [ -n "$tag" ] || die "roll <image-tag>"
  docker image inspect "store-web:$tag" >/dev/null 2>&1 || die "no build store-web:$tag"
  for s in $(stores); do
    is_open "$s" || continue
    old=$(grep -m1 '^WEB_IMAGE=' "$STORES/$s/.env" | cut -d= -f2-)
    [ "$old" = "store-web:$tag" ] && continue
    if ! { backup_store "$s" >/dev/null && migrate_store "$s"; }; then
      say "roll $s: kept $old (migration failed)"; continue
    fi
    sed -i "s|^WEB_IMAGE=.*|WEB_IMAGE=store-web:$tag|" "$STORES/$s/.env"
    dc "$s" up -d --no-deps web >/dev/null 2>&1
    if wait_web "$s"; then
      say "roll $s: LIVE store-web:$tag"
    else
      sed -i "s|^WEB_IMAGE=.*|WEB_IMAGE=$old|" "$STORES/$s/.env"
      dc "$s" up -d --no-deps web >/dev/null 2>&1
      say "roll $s: store-web:$tag did not start, back on $old"
    fi
  done
}

# --------------------------------------------------------------------------- backup --
backup_store() {
  local s=$1 out stamp size
  install -d -m 700 "$BACKUPS/$s"
  stamp=$(date -u +%Y-%m-%dT%H%MZ)
  out="$BACKUPS/$s/app-$stamp.dump"
  dc "$s" exec -T postgres pg_dump -U postgres -d app -Fc </dev/null >"$out.part" || { rm -f "$out.part"; say "backup $s FAILED"; return 1; }
  mv "$out.part" "$out"
  size=$(stat -c %s "$out")
  find "$BACKUPS/$s" -name 'app-*.dump' -mtime +14 -delete
  echo "ok: $s $size bytes -> $out"
}
cmd_backup() {
  local t=${1:-} s rc=0
  if [ "$t" = "--all" ]; then for s in $(stores); do backup_store "$s" || rc=1; done; return $rc; fi
  need_store "$t"; backup_store "$t"
}

# ------------------------------------------------------------------------ the rest --
cmd_list() {
  local s state
  printf '%-16s %-40s %-8s %-26s %s\n' STORE ADDRESS STATE BUILD NAME
  for s in $(stores); do
    if is_open "$s"; then state=open; else state=closed; fi
    printf '%-16s %-40s %-8s %-26s %s\n' "$s" "$(conf "$s" DOMAIN)" "$state" \
      "$(grep -m1 '^WEB_IMAGE=' "$STORES/$s/.env" | cut -d= -f2-)" "$(conf "$s" NAME)"
  done
}

cmd_info() {
  local s=${1:-}; need_store "$s"
  echo "Store:     $(conf "$s" NAME)  ($s)"
  echo "Address:   https://$(conf "$s" DOMAIN)"
  echo "Dashboard: https://$(conf "$s" DOMAIN)/admin-login   login: $(conf "$s" OWNER)"
  echo "Created:   $(conf "$s" CREATED)"
  echo "State:     $(is_open "$s" && echo open || echo closed)"
  dc "$s" ps --format '  {{.Service}}: {{.Status}}' 2>/dev/null
  docker stats --no-stream --format '  {{.Name}} {{.MemUsage}}' $(dc "$s" ps -q 2>/dev/null) 2>/dev/null || true
  echo "Products:  $(sql_value "$s" 'select count(*) from inventory_items' 2>/dev/null || echo '?')"
  echo "Orders:    $(sql_value "$s" 'select count(*) from store_orders' 2>/dev/null || echo '?')"
  echo "Backups:   $(ls "$BACKUPS/$s" 2>/dev/null | wc -l) in $BACKUPS/$s"
}

cmd_stop() {
  local s=${1:-}; need_store "$s"
  edge_closed "$s" "$(conf "$s" DOMAIN)"; edge_apply "$s"
  dc "$s" stop >/dev/null 2>&1
  say "stop $s"
}

cmd_start() {
  local s=${1:-}; need_store "$s"
  sed -i "s|^WEB_IMAGE=.*|WEB_IMAGE=$(current_image)|" "$STORES/$s/.env"
  dc "$s" up -d >/dev/null 2>&1
  migrate_store "$s" || say "warning: $s has a migration waiting (platform.sh migrate $s)"
  edge_open "$s" "$(conf "$s" DOMAIN)"; edge_apply "$s"
  wait_web "$s" || say "warning: $s's website did not answer yet"
  say "start $s"
}

cmd_password() {
  local s=${1:-} pw; need_store "$s"
  pw=$(password)
  sed -i "s|^ADMIN_GATE_HASH=.*|ADMIN_GATE_HASH=$(bcrypt_b64 "$pw")|" "$STORES/$s/web.env"
  printf '%s\n' "$pw" >"$STORES/$s/OWNER-PASSWORD"
  dc "$s" up -d --no-deps --force-recreate web >/dev/null 2>&1
  say "password $s: changed"
  echo "New password: cat $STORES/$s/OWNER-PASSWORD"
}

cmd_delete() {
  local s=${1:-} sure=${2:-}; need_store "$s"
  [ "$sure" = "--yes" ] || die "this removes '$s' and everything in it. Run again with --yes"
  backup_store "$s" || die "final backup failed, nothing removed"
  rm -f "$EDGE/$s.caddy"; front_reload || true
  dc "$s" down -v >/dev/null 2>&1
  install -d -m 700 "$PLAT/deleted"
  mv "$STORES/$s" "$PLAT/deleted/$s-$(date -u +%Y%m%dT%H%MZ)"
  say "delete $s (settings kept in $PLAT/deleted, database copies in $BACKUPS/$s)"
}

case "${1:-}" in
  setup) cmd_setup ;;
  create) shift; cmd_create "$@" ;;
  list) cmd_list ;;
  info) cmd_info "${2:-}" ;;
  stop) cmd_stop "${2:-}" ;;
  start) cmd_start "${2:-}" ;;
  password) cmd_password "${2:-}" ;;
  backup) cmd_backup "${2:-}" ;;
  migrate) cmd_migrate "${2:-}" ;;
  roll) cmd_roll "${2:-}" ;;
  delete) cmd_delete "${2:-}" "${3:-}" ;;
  *) sed -n '2,19p' "$0"; exit 1 ;;
esac
