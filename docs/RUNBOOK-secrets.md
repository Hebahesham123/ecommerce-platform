# Changing a secret on the server

For `/opt/store/web.env` — the environment the `web` container reads. Written
down because the recreate command is not the obvious one, and because a secret
should never pass through a chat window, a ticket or a shell history.

## The recreate command

`docker compose up -d --force-recreate web` **does not work here.** The compose
file names `${WEB_IMAGE:-store-web:latest}`, and there is no `store-web:latest`
— `deploy-web.sh` tags every image by commit, so compose tries to pull
`store-web:latest` from a registry and fails with *pull access denied*.

Pass the image the container is already running, and `--no-deps` so Postgres
and PostgREST are left alone:

```bash
cd /opt/store
WEB_IMAGE=$(docker inspect store-web-1 -f '{{.Config.Image}}') \
  docker compose up -d --no-deps --force-recreate web
```

This is the same shape `infra/server/scripts/deploy-web.sh` uses
(`WEB_IMAGE="store-web:$NEW" docker compose up -d --no-deps web`), which is why
the deploy cron works and a hand-typed `--force-recreate` does not.

A plain `restart` is not enough for an environment change: `env_file` is read
when the container is **created**, so the container has to be recreated.

## Setting or rotating a value

Generate it on the server. It never needs to be seen, pasted or copied.

```bash
cd /opt/store

# 1. back up the file - it holds other secrets, so keep the copy root-only
sudo cp -a /opt/store/web.env /root/web.env.bak-$(date +%F-%H%M)
sudo chmod 600 /root/web.env.bak-*

# 2. is it set today?  (a count, never a value)
sudo grep -c '^STORE_SESSION_SECRET=' /opt/store/web.env || echo "not set"

# 3. generate and write it in one step, so it is never printed and never
#    enters your shell history
sudo sh -c 'S=$(openssl rand -base64 48 | tr -d "\n"); \
  sed -i "/^STORE_SESSION_SECRET=/d" /opt/store/web.env; \
  printf "STORE_SESSION_SECRET=%s\n" "$S" >> /opt/store/web.env; \
  unset S'

# 4. confirm it landed, and that the file is still root-only
sudo awk -F= '/^STORE_SESSION_SECRET=/{print "set, length " length($2) " (32 or more is required)"}' /opt/store/web.env
sudo stat -c '%a %U:%G' /opt/store/web.env       # expect 600 root:root

# 5. recreate the container (see above)
WEB_IMAGE=$(docker inspect store-web-1 -f '{{.Config.Image}}') \
  docker compose up -d --no-deps --force-recreate web
docker compose ps web

# 6. prove the running container has it, without printing it
docker compose exec -T web sh -lc '
  [ -n "$STORE_SESSION_SECRET" ] && echo "set, length ${#STORE_SESSION_SECRET}" || echo "NOT SET"
  if [ "$STORE_SESSION_SECRET" = "$SUPABASE_SERVICE_ROLE_KEY" ]
    then echo "STILL THE SERVICE KEY - stop and check step 3"
    else echo "different from the service key"
  fi'

# 7. the site is up
curl -s -o /dev/null -w "storefront %{http_code}\n" https://srv2120209.hstgr.cloud/shop
```

**Rollback**

```bash
sudo cp -a /root/web.env.bak-<stamp> /opt/store/web.env
cd /opt/store
WEB_IMAGE=$(docker inspect store-web-1 -f '{{.Config.Image}}') \
  docker compose up -d --no-deps --force-recreate web
```

## STORE_SESSION_SECRET, specifically

Three things are signed with it, and each one is somebody's identity:

| module | signs | rotating it signs out |
|---|---|---|
| `src/lib/store-session.ts` | the shopper's cookie, and the one-order grant | web shoppers |
| `src/lib/api/token.ts` | the mobile app's bearer token | every app user |
| `src/lib/courier-session.ts` | the courier's cookie | **every courier** |

So rotate it at a quiet hour and tell the couriers first — a courier locked out
mid-round is worse than a shopper verifying their number again.

The rule is **set, and at least 32 characters** (step 1.7). `openssl rand
-base64 48` below gives 64, so following this runbook satisfies it; a short
value typed by hand is refused.

There is **no fallback**. `signingSecret()` throws when the variable is unset
or too short,
because the alternative is an app that comes up looking healthy while signing
sessions with a key that is also the database credential: anyone holding that
could sign in as any customer or courier.

What a missing value actually looks like — measured, not assumed:

- the site stays up and pages render; nothing 500s
- **anything that mints an identity fails loudly**: OTP verification, mobile
  app sign-in, courier login all return `Missing STORE_SESSION_SECRET`
- **anything that reads one degrades quietly**: an unverifiable cookie is
  simply not a session, so every shopper, app user and courier is signed out
  and stays that way
- the log carries one line, once per process:
  `[signing] STORE_SESSION_SECRET is not set…`

So the symptom to recognise is "everyone is logged out and cannot log back in",
with that single line in `docker compose logs web`. Grep for it after any
deploy that touched `web.env`:

```bash
docker compose logs web | grep '[signing]' && echo "^ the secret is missing"
```

**Local development** needs the variable too, for the same reason — add any
random value to `.env.local`. Without it the storefront runs but nobody can
sign in, and the shopper-facing half of the site behaves as though every cookie
were forged:

```bash
printf 'STORE_SESSION_SECRET=%s
' "$(openssl rand -base64 48 | tr -d '
')" >> .env.local
```

On the Vercel copies, set a **different** random value rather than copying the
server's. They only redirect, so nothing needs to share sessions with them, and
a separate secret means a leak of that environment cannot mint sessions, bearer
tokens or courier cookies for the real site.
