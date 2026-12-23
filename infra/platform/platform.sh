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
#   platform.sh portal <domain>      the one sign-in page for every store's owner and staff
#   platform.sh portal refresh       write it again, picking up staff added since
#   platform.sh health               cron, every 5 min: restart a stuck database API
#   platform.sh share <slug>|--all   give stores BeautyBar's shared connections (AI, Meta app)
#
# BeautyBar itself is not a platform store: it stays in /opt/store as before (it is
# still listed on the shared sign-in page).
# Store files: /home/deploy/platform/stores/<slug>/ (secrets, mode 700). Log: /home/deploy/platform/platform.log
set -euo pipefail
umask 077

PLAT=/home/deploy/platform
STORES=$PLAT/stores
EDGE=$PLAT/edge
BACKUPS=$PLAT/backups
LOG=$PLAT/platform.log
PORTAL_CONF=$PLAT/portal.conf          # PORTAL_DOMAIN=<the shared sign-in page's address>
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

# ---------------------------------------------------------------------------- portal --
# One address where any owner signs in, as on Shopify: they type their username and are
# sent to their own store's sign-in page with it filled in; the password is typed there,
# so it only ever goes to their own store. This page knows usernames and addresses only:
# no password, hash or key. A username is unique across all stores (create checks it).
portal_domain() { { grep -m1 '^PORTAL_DOMAIN=' "$PORTAL_CONF" 2>/dev/null || true; } | cut -d= -f2-; }
portal_url() { local d; d=$(portal_domain); [ -n "$d" ] && echo "https://$d"; }
beautybar_domain() { grep -m1 '^DB_API_HOST=' "$FRONT/.env" | cut -d= -f2-; }
beautybar_owner() { { grep -m1 '^ADMIN_GATE_USER=' "$FRONT/web.env" 2>/dev/null || true; } | cut -d= -f2- | tr -d '"'; }
lower() { tr '[:upper:]' '[:lower:]'; }

# Staff who may sign in, read from a store's own database.
#
# The owner is in store.conf because platform.sh put them there; the staff a
# merchant adds later are only ever in their own store, so the sign-in page has
# to ask. It asks for nothing but names: no hash, no key leaves the store.
#
# A store whose staff migration has not been applied yet has no app_users
# table, and contributes nobody — the owner's line is unaffected, so the page
# keeps working exactly as before on every store that has not caught up. Same
# for a store that is stopped: its database is not running, and `|| true` keeps
# one closed store from taking the whole page down.
STAFF_SQL="select username from public.app_users where active and password_hash is not null order by username"

staff_of_front() {
  ( cd "$FRONT" && docker compose exec -T postgres psql -U postgres -d app -Atc "$STAFF_SQL" </dev/null ) 2>/dev/null || true
}
staff_of_store() { sql_value "$1" "$STAFF_SQL" 2>/dev/null || true; }

# "login domain" lines: BeautyBar first, then every store (closed ones too: their page says so).
# Each store contributes its owner and then its own staff.
portal_entries() { portal_entries_raw | awk '!seen[tolower($1)]++'; }

portal_entries_raw() {
  local s u dom
  u=$(beautybar_owner); dom=$(beautybar_domain)
  if [ -n "$u" ]; then
    printf '%s %s\n' "$u" "$dom"
    while read -r u; do [ -n "$u" ] && printf '%s %s\n' "$u" "$dom"; done < <(staff_of_front)
  fi
  for s in $(stores); do
    dom=$(conf "$s" DOMAIN)
    printf '%s %s\n' "$(conf "$s" OWNER)" "$dom"
    while read -r u; do [ -n "$u" ] && printf '%s %s\n' "$u" "$dom"; done < <(staff_of_store "$s")
  done
}
owner_taken() { # login -> 0 when any store (or BeautyBar) already signs in with it
  local want taken; want=$(printf '%s' "$1" | lower)
  taken=$(portal_entries | awk '{print $1}' | lower)   # whole list first: grep -q would cut the pipe
  grep -qxF "$want" <<<"$taken"
}

portal_write() {
  local d; d=$(portal_domain); [ -n "$d" ] || return 0
  {
    cat <<EOF
# The shared sign-in page for every store's owner, written by platform.sh (portal).
$d {
	header {
		Cache-Control "no-store"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "no-referrer"
		Content-Security-Policy "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'"
	}
	# The page lowercases what was typed; an unknown username comes back with ?e=1.
	map {query.u} {portal_go} {
EOF
    local u dom
    while read -r u dom; do
      [ -n "$u" ] && [ -n "$dom" ] || continue
      printf '\t\t"%s" "https://%s/admin-login?user=%s"\n' "$(printf '%s' "$u" | lower)" "$dom" "$u"
    done < <(portal_entries)
    cat <<'EOF'
		default "/?e=1"
	}
	redir /go {portal_go} 303
	handle / {
		header Content-Type "text/html; charset=utf-8"
		respond <<HTML
			<!doctype html>
			<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
			<meta name="robots" content="noindex"><title>Sign in to your store</title>
			<style>
			body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; background:#f1f1f1; font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif; color:#1a1a1a; padding:16px; box-sizing:border-box }
			.c { width:100%; max-width:400px; background:#fff; border-radius:16px; padding:36px 32px 32px; box-shadow:0 2px 12px rgba(0,0,0,.06),0 0 0 1px rgba(0,0,0,.04); box-sizing:border-box }
			h1 { font-size:22px; margin:0 0 4px } p { margin:0; color:#616161; font-size:14px }
			label { display:block; font-size:13px; color:#303030; margin:24px 0 6px }
			input { width:100%; height:50px; border:1px solid #d4d4d4; border-radius:8px; padding:0 14px; font-size:16px; box-sizing:border-box; outline:none }
			input:focus { border-color:#2b1b10; box-shadow:0 0 0 1px #2b1b10 }
			button { margin-top:16px; width:100%; height:50px; border:0; border-radius:8px; background:#303030; color:#fff; font-size:15px; font-weight:600; cursor:pointer }
			button:hover { background:#1a1a1a }
			.e { display:none; margin-top:18px; background:#fee9e8; color:#8e1f0b; border-radius:8px; padding:10px 14px; font-size:14px }
			.ar { direction:rtl; margin-top:6px }
			</style></head>
			<body><main class="c">
			<h1>Sign in to your store</h1><p>Enter your username to continue.</p><p class="ar">اكتب اسم المستخدم للدخول إلى متجرك.</p>
			<div class="e" id="e">We couldn't find that username. · اسم المستخدم غير موجود.</div>
			<form method="get" action="/go" id="f">
			<label for="u">Username · اسم المستخدم</label>
			<input id="u" name="u" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required autofocus dir="ltr">
			<button type="submit">Continue · متابعة</button>
			</form></main>
			<script>
			if (location.search.indexOf('e=1') !== -1) document.getElementById('e').style.display = 'block';
			document.getElementById('f').addEventListener('submit', function () { var u = document.getElementById('u'); u.value = u.value.trim().toLowerCase(); });
			</script>
			</body></html>
			HTML 200
	}
	handle {
		redir * / 303
	}
}
EOF
  } >"$EDGE/_portal.caddy.new"
  chmod 644 "$EDGE/_portal.caddy.new"
  [ -f "$EDGE/_portal.caddy" ] && cp "$EDGE/_portal.caddy" "$EDGE/_portal.caddy.prev"
  mv "$EDGE/_portal.caddy.new" "$EDGE/_portal.caddy"
  if ! front_reload; then
    if [ -f "$EDGE/_portal.caddy.prev" ]; then mv "$EDGE/_portal.caddy.prev" "$EDGE/_portal.caddy"; else mv "$EDGE/_portal.caddy" "$EDGE/_portal.caddy.refused"; fi
    front_reload || true
    say "portal: the front door refused the new sign-in page; kept the previous one"
    return 1
  fi
  rm -f "$EDGE/_portal.caddy.prev"
}

# Each store's sign-in page links back to the shared one ("Not your store?").
set_portal_link() { # web.env file
  local f=$1 url; url=$(portal_url) || return 0
  if grep -q '^PLATFORM_LOGIN_URL=' "$f"; then sed -i "s|^PLATFORM_LOGIN_URL=.*|PLATFORM_LOGIN_URL=$url|" "$f"
  else printf 'PLATFORM_LOGIN_URL=%s\n' "$url" >>"$f"; fi
}

cmd_portal() {
  local d=${1:-} s
  if [ -z "$d" ]; then
    [ -n "$(portal_domain)" ] || die "portal <domain>: no shared sign-in page yet"
    echo "Sign-in page: $(portal_url)"; portal_entries | awk '{printf "  %-24s https://%s\n", $1, $2}'; return 0
  fi
  # A member added in a store's dashboard today is not on the page until it is
  # written again. `portal refresh` is that, and nothing else: same domain,
  # same stores, the names read fresh from each database.
  if [ "$d" = refresh ]; then
    [ -n "$(portal_domain)" ] || die "portal refresh: no shared sign-in page yet"
    portal_write || die "the shared sign-in page was not rewritten"
    say "portal: refreshed"
    echo "Sign-in page: $(portal_url)"; portal_entries | awk '{printf "  %-24s https://%s\n", $1, $2}'
    return 0
  fi
  [[ $d =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "domain looks wrong: '$d'"
  [ "$d" = "$(beautybar_domain)" ] && die "$d is BeautyBar's address"
  grep -rqsx "DOMAIN=$d" "$STORES"/*/store.conf && die "$d is a store's address"
  local old; old=$(portal_domain)
  printf 'PORTAL_DOMAIN=%s\n' "$d" >"$PORTAL_CONF"
  if ! portal_write; then
    if [ -n "$old" ]; then printf 'PORTAL_DOMAIN=%s\n' "$old" >"$PORTAL_CONF"; else rm -f "$PORTAL_CONF"; fi
    die "the shared sign-in page was not set up"
  fi
  for s in $(stores); do
    set_portal_link "$STORES/$s/web.env"
    is_open "$s" && dc "$s" up -d --no-deps --force-recreate web >/dev/null 2>&1
  done
  say "portal: https://$d (BeautyBar's own link appears after its next deploy: add PLATFORM_LOGIN_URL=https://$d to $FRONT/web.env)"
  echo "Sign-in page: https://$d"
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
  owner_taken "$owner" && die "the login '$owner' is already used by another store; give a different one as the 4th argument"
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
  set_portal_link "$dir/web.env"
  share_env "$dir/web.env" "$domain"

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
  portal_write || say "warning: $slug is not on the shared sign-in page yet (platform.sh portal $(portal_domain))"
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

# ---------------------------------------------------------------------------- share --
# The connections every store uses from BeautyBar, decided on 2026-12-22: AI writing and
# translation (BeautyBar's AI key, billed to it) and the Meta app behind "Connect
# Facebook/Instagram" (each store still connects its own page, Instagram and catalog).
# Copied line for line from BeautyBar's web.env, so a key BeautyBar rotates reaches the
# stores on the next "share --all". Never shared: sign-in codes and the order relay
# (BeautyBar's n8n and WhatsApp number), Firebase (each app has its own), ad accounts.
SHARED_VARS="ANTHROPIC_API_KEY OPENAI_API_KEY AI_PROVIDER AI_MODEL META_APP_ID META_APP_SECRET META_CONFIG_ID META_GRAPH_VERSION"
SHARED_NOTE="# Shared from BeautyBar by platform.sh share: AI writing, and the Meta app."
share_env() { # web.env domain
  local f=$1 domain=$2 v line tmp
  tmp=$(mktemp)
  grep -vE "^($(tr ' ' '|' <<<"$SHARED_VARS")|META_PUBLIC_URL)=" "$f" | grep -vxF "$SHARED_NOTE" >"$tmp" || true
  {
    echo "$SHARED_NOTE"
    for v in $SHARED_VARS; do
      line=$(grep -m1 -E "^$v=." "$FRONT/web.env" || true)
      if [ -n "$line" ]; then echo "$line"; fi
    done
    # The Meta app sends the owner back to the store's own address after connecting.
    echo "META_PUBLIC_URL=https://$domain"
  } >>"$tmp"
  cat "$tmp" >"$f"
  rm -f "$tmp"
}

cmd_share() {
  local target=${1:-} s list
  if [ "$target" = "--all" ]; then list=$(stores); else need_store "$target"; list=$target; fi
  for s in $list; do
    share_env "$STORES/$s/web.env" "$(conf "$s" DOMAIN)"
    if is_open "$s"; then dc "$s" up -d --no-deps --force-recreate web >/dev/null 2>&1; wait_web "$s" || say "warning: $s's website did not answer yet"; fi
    say "share $s: AI and Meta app connected"
  done
}

# --------------------------------------------------------------------------- health --
# From cron every 5 minutes. PostgREST (the database API) can get stuck with its
# connection pool full of connections the database no longer has: every read and save
# then times out ("Could not query the database for the schema cache") while the
# database itself is fine. Seen on test1 on 2026-12-22; a restart cured it at once.
# So: ask each store's API for one row, from its own website; two failures 20s apart
# restart that store's PostgREST (BeautyBar's too), and the log says so.
# Only a timeout or 5xx counts: 401/403/404 mean the API answered.
PROBE='const k=process.env.DATABASE_API_KEY;fetch("http://caddy:8080/rest/v1/store_settings?select=id&limit=1",{headers:{apikey:k,Authorization:"Bearer "+k},signal:AbortSignal.timeout(15000)}).then(r=>console.log(r.status)).catch(()=>console.log(0))'
api_status() { # slug|--front -> the HTTP status, 0 for no answer, "" when the website itself is down
  if [ "$1" = "--front" ]; then
    ( cd "$FRONT" && timeout 25 docker compose exec -T web node -e "$PROBE" </dev/null 2>/dev/null ) | tr -dc '0-9' || true
  else
    timeout 25 docker compose -p "store-$1" --project-directory "$PLAT" -f "$COMPOSE" --env-file "$STORES/$1/.env" \
      exec -T web node -e "$PROBE" </dev/null 2>/dev/null | tr -dc '0-9' || true
  fi
}
api_fine() { case "$1" in ""|2??|401|403|404) return 0 ;; *) return 1 ;; esac; }
health_one() { # slug|--front label
  local a b c
  a=$(api_status "$1"); api_fine "$a" && return 0
  sleep 20
  b=$(api_status "$1"); api_fine "$b" && return 0
  say "health $2: database API answered ${a:-?} then ${b:-?}; restarting its PostgREST"
  if [ "$1" = "--front" ]; then ( cd "$FRONT" && docker compose restart postgrest </dev/null >/dev/null 2>&1 ) || true
  else dc "$1" restart postgrest </dev/null >/dev/null 2>&1 || true; fi
  sleep 10
  c=$(api_status "$1")
  if api_fine "$c"; then say "health $2: back (answered ${c:-?})"; else say "health $2: STILL DOWN after restart (answered ${c:-?})"; fi
}
cmd_health() {
  exec 9>"$PLAT/.health.lock"
  flock -n 9 || exit 0   # the previous run is still going
  local s
  health_one --front BeautyBar
  for s in $(stores); do is_open "$s" && health_one "$s" "$s"; done
  return 0
}

cmd_delete() {
  local s=${1:-} sure=${2:-}; need_store "$s"
  [ "$sure" = "--yes" ] || die "this removes '$s' and everything in it. Run again with --yes"
  backup_store "$s" || die "final backup failed, nothing removed"
  rm -f "$EDGE/$s.caddy"; front_reload || true
  dc "$s" down -v >/dev/null 2>&1
  install -d -m 700 "$PLAT/deleted"
  mv "$STORES/$s" "$PLAT/deleted/$s-$(date -u +%Y%m%dT%H%MZ)"
  portal_write || true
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
  portal) cmd_portal "${2:-}" ;;
  health) cmd_health ;;
  share) cmd_share "${2:-}" ;;
  *) sed -n '2,24p' "$0"; exit 1 ;;
esac
