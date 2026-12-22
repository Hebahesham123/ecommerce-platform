# The platform: many stores, each fully separate

Every store is a complete copy of the shop, made from the same code:
its own database, file store, website, page cache and gateway, on its own
private Docker network. Stores never share data, files, themes, settings,
customers or the dashboard login. BeautyBar is not a platform store; it keeps
running from `/opt/store`. Its Caddy is also the **front door**: it owns ports
80/443/9443, gets each store's HTTPS certificate and passes the store's
traffic on to that store's gateway.

```
internet ─▶ front door (BeautyBar's Caddy, /opt/store)
              ├─ BeautyBar's own site, as before
              └─ shop.example.com ─▶ store-<slug>-gw ─▶ web, cache, database API, files
                                     (its own network: postgres is never reachable from outside it)
```

## Running it (on the server, as `deploy`)

```bash
P=/opt/store/web-src/infra/platform/platform.sh
bash $P create acme shop.acme.com "Acme Store" acme   # slug, address, name, owner login
bash $P list
bash $P info acme
bash $P password acme       # new owner password (read it with: cat /home/deploy/platform/stores/acme/OWNER-PASSWORD)
bash $P stop acme           # the address shows "This store is closed"; data is kept
bash $P start acme
bash $P backup --all        # also nightly from cron
bash $P delete acme --yes   # final backup first; settings kept in /home/deploy/platform/deleted
bash $P portal login.example.com   # one-time: the shared sign-in page (no argument: show it)
```

### One sign-in page for every owner

`portal <domain>` puts one sign-in page at that address, as on Shopify. The owner
types their username and is sent to their own store's sign-in page with it filled
in; the password is typed there, so it only ever reaches their own store. The page
holds usernames and addresses only (no password, hash or key), and is rewritten on
every `create` and `delete`. BeautyBar is listed too. A username can belong to one
store only: `create` refuses one that is taken (`owner_taken`). Each store's own
sign-in page links back to it (`PLATFORM_LOGIN_URL` in its `web.env`; for
BeautyBar add that line to `/opt/store/web.env` by hand).

Before `create`, the store's address must point at the server (an `A` record to
the server's IP), or the front door cannot get its HTTPS certificate. For a test
store with no domain, `<name>.72-60-135-114.sslip.io` already points here.

## How a store is made

1. Fresh secrets: database passwords, API keys, the gate, file-store keys, session
   keys, and the owner's dashboard password (bcrypt, like BeautyBar's).
2. An empty database: `bootstrap.sql` (roles and the Supabase stand-ins the
   migrations expect), then **every migration in `supabase/migrations`, in order**.
   Which ones a store has had is in its `platform_migrations` table.
3. Its gateway's `Caddyfile` is BeautyBar's front-door rules (dashboard sign-in,
   database gate, `/media`, uploads), in plain HTTP behind the front door.
4. None of BeautyBar's outside keys (Meta, Firebase, AI, n8n, Paymob...). The SMS
   sign-in and order hooks lead nowhere until the store has its own.

## Updates

`deploy-web.sh` builds GitHub `main` once. After BeautyBar is live on it, it runs
`platform.sh roll <build>`: each open store is backed up, gets any new
migrations, then the new build. A store whose migration fails keeps its old
build; one whose new build does not start goes back to the old one. Both are
written to `/home/deploy/platform/platform.log` and `deploy-web.log`.

So a migration must work on an **empty** store as well as on BeautyBar's data.

## Size

A small store uses about 0.7–0.9 GB of memory. This server (16 GB) holds
BeautyBar plus roughly 12–15 stores; past that, add a server.
