# DEPLOY.md — First deployment (pilot)

The pilot runs on three free services: the API on **Render**, the database on **Neon**, the web app on **Vercel**. The browser talks only to the Vercel address; Vercel forwards `/api/*` to Render, so the refresh cookie is first-party. The reasons are in `progress.md` → Decisions log (2026-11-10 and 2026-11-12).

```
browser ──► Vercel (web app + rewrite /api/*) ──► Render (NestJS API) ──► Neon (Postgres)
```

Do **not** put real hatchery data in this deployment until the nightly backup (T20c) is running and a restore drill has passed. See "Limits of the free plans" below.

## Limits of the free plans (read once)

| Service | What to expect |
|---|---|
| Render free web service | Spins down after 15 minutes without traffic; the next request takes about a minute. 750 free instance hours per month (one service running all month is about 744). No shell, no persistent disk. Render may restart it at any time. It cannot send mail on ports 25, 465 or 587 (email is off anyway). Render's own docs say not to use the free tier for production applications. |
| Neon free | The database suspends after 5 minutes without queries (cannot be changed on the free plan) and wakes in a moment. 100 compute-hours per month, 1 GB storage, 5 GB transfer. Point-in-time restore reaches back only 6 hours. |
| Vercel Hobby | Meant for personal, non-commercial use. Check Vercel's current terms before real customer data goes through it; the paid plan or another host may be needed. |

Because the frontend asks `GET /sync/state` about once a minute while the app is open, Neon will stay awake during working hours. Watch the compute-hours gauge in the Neon console during the first week (see "Watching the free quotas").

## 0. Before you start

* Accounts: GitHub (this repository), Neon, Render, Vercel.
* A password manager. The seed password and the database password cannot be recovered from the app.
* The repository is clean and green on your machine:

```bash
git status --short
pnpm build
pnpm swagger:check
pnpm test
```

## 1. Neon: the database

1. Create a project: name `app-hatchery`, Postgres 17, region AWS Asia Pacific (Singapore) if it is listed (Render will be in Singapore too).
2. Open **Connect**, switch **Connection pooling** off, and copy the **direct** connection string (its host has no `-pooler`). The app and the migrations both use the direct string; pooling waits until the traffic needs it.
3. Make it the final `DATABASE_URL`: keep `sslmode=require`, remove `channel_binding=require` if present, and add `connect_timeout=15&connection_limit=5`:

```
postgresql://USER:PASSWORD@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&connect_timeout=15&connection_limit=5
```

A password with special characters must be URL-encoded. Store the string in the password manager.

## 2. Secrets

```bash
openssl rand -base64 48
```

The output is `JWT_SECRET` (a fresh one; never reuse the development value). Choose a strong password for the super admin (at least 8 characters, a letter and a number; the seed refuses less) and keep it in the password manager.

## 3. Render: the API

New → Web Service → connect the GitHub repository. Labels in the dashboard may differ slightly; the values matter.

| Setting | Value |
|---|---|
| Region | Singapore |
| Branch | `master` |
| Root directory | empty |
| Runtime | Node (the version comes from `.node-version`: 24) |
| Instance type | Free |
| Health check path | empty (`/health` queries the database; frequent checks would keep Neon awake all month) |
| Auto-deploy | on commit |

Build command (one line):

```
corepack enable && corepack prepare pnpm@12.3.4 --activate && pnpm install --frozen-lockfile --prod=false && pnpm prisma generate && pnpm build && pnpm prisma migrate deploy && pnpm prisma db seed
```

Start command:

```
pnpm start:prod
```

Render has no shell, so the migrations and the seed run in the build. The seed is safe to repeat: it updates the three role templates and creates the super admin only when none exists (an existing super admin is never touched).

### Environment variables

Set them in the Render dashboard only; nothing secret goes into the repository. Do not set `PORT` (Render sets it).

| Variable | Value |
|---|---|
| `NODE_ENV` | `production` |
| `DATABASE_URL` | the string from step 1 |
| `JWT_SECRET` | the value from step 2 |
| `TOKEN_EXPIRATION` | `15m` |
| `COOKIE_SECURE` | `true` |
| `COOKIE_SAME_SITE` | `lax` |
| `REFRESH_COOKIE_PATH` | `/api/auth/refresh` |
| `TRUST_PROXY` | `0` for the first deploy; the measured value from "Finding TRUST_PROXY" afterwards |
| `FRONTEND_URL` | the Vercel address, for example `https://your-app.vercel.app` (no wildcard, no trailing slash) |
| `CORS_ORIGINS` | the same Vercel address |
| `APP_URL` | the Render address, for example `https://your-service.onrender.com` |
| `EMAIL_ENABLED` | `false` |
| `LOG_LEVEL` | `info` |
| `SEED_SUPER_ADMIN_USERNAME` | for example `admin` |
| `SEED_SUPER_ADMIN_EMAIL` | the super admin's address |
| `SEED_SUPER_ADMIN_PASSWORD` | the password from step 2 |

Leave `SWAGGER_ENABLED` unset (Swagger is off in production). Leave `READING_FUTURE_TOLERANCE_MS` and `READING_EDIT_WINDOW_HOURS` unset (defaults: 10 minutes and 24 hours).

Keep the three `SEED_SUPER_ADMIN_*` variables even after the first login: the seed runs in every build and stops with an error when one is missing. After the super admin changes the password in the app, the value in `SEED_SUPER_ADMIN_PASSWORD` is no longer the real password and is ignored.

`FRONTEND_URL` needs the Vercel address before the first deploy. Create the Vercel project first (or fix the name you will give it) so you know the address.

## 4. First deploy: what the logs must show

Open the service's **Logs** during the first deploy and look for, in order:

* `prisma migrate deploy` listing the migrations and ending with "All migrations have been successfully applied".
* The seed: `Super admin created: <username>`.
* The app starting: the controllers mapped and no `UnknownDependenciesException`, no `Invalid environment configuration`.

A failed migration or seed fails the deploy; the previous version keeps running.

## 5. Checking the API directly

Set the address once in your terminal:

```bash
API=https://your-service.onrender.com
```

The first request after a sleep takes about a minute.

```bash
curl -s -o /dev/null -w '%{http_code}\n' $API/health
curl -s -o /dev/null -w '%{http_code}\n' $API/api
curl -s -o /dev/null -w '%{http_code}\n' $API/queues
```

Expect `200` (the database answers), then `404` and `404` (Swagger and the queue dashboard are off). Then the login and the cookie:

```bash
read -r -p 'Super admin username: ' SA_USER
read -r -s -p 'Super admin password: ' SA_PASS; echo
curl -s -i -X POST $API/auth/login -H 'Content-Type: application/json' -d "{\"username\":\"$SA_USER\",\"password\":\"$SA_PASS\"}" | grep -i '^HTTP/\|^set-cookie'
```

Expect `HTTP/2 200` and a `Set-Cookie: refresh_token=…; Path=/api/auth/refresh; …; HttpOnly; Secure; SameSite=Lax`.

## 6. Vercel: the rewrite

This is in the frontend repository (the frontend owner makes the change; tell them through `COORDINATION.md`). The app must call the API with the base `/api` (no other address). In `next.config.js`:

```js
module.exports = {
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: 'https://your-service.onrender.com/:path*',
      },
    ];
  },
};
```

(A Vue or other single-page project uses `vercel.json` with the same `source` and `destination` under `"rewrites"`, placed **before** the single-page fallback rule, which must exclude `/api/`.) Through a rewrite Vercel puts the visitor's address first in `x-forwarded-for`, but it keeps a value the visitor sent, so that first entry can be forged.

Check it through the Vercel address:

```bash
WEB=https://your-app.vercel.app
JAR=$(mktemp)
curl -s -c $JAR -X POST $WEB/api/auth/login -H 'Content-Type: application/json' -d "{\"username\":\"$SA_USER\",\"password\":\"$SA_PASS\"}" | jq -c '.data | keys'
curl -s -b $JAR -X POST $WEB/api/auth/refresh | jq -c '.data | keys'
rm -f $JAR
```

Expect `["access_token"]` twice. The second call proves the browser-style cookie (its path `/api/auth/refresh`) comes back through the rewrite.

## 7. Setting `TRUST_PROXY`

`TRUST_PROXY` is the number of proxies the app trusts, counted from the app outwards. Too low: every user shares one rate-limit bucket (the proxy's address). Too high: a client can fake its address.

Through the Vercel rewrite a request reaches the app through four hops: Vercel, Cloudflare, Render's own proxy, and the connection itself. Measured on this deployment, `forwardedFor` reads `visitor, vercel, cloudflare, render`. Vercel keeps an `X-Forwarded-For` the visitor sent and puts it first, in place of the real address, so the first entry cannot be trusted.

Use **`TRUST_PROXY=3`**. The app then reports the Vercel address as `ip` and ignores everything to its left.

1. Set `TRUST_PROXY=3` in Render (it restarts the service).
2. Call the API through Vercel with a forged header: `curl -s -o /dev/null -X POST $WEB/api/auth/refresh -H "X-Forwarded-For: 1.2.3.4"`.
3. In the Render logs, find that request. `forwardedFor` starts with `1.2.3.4`; `ip` must be an address of Vercel (not `1.2.3.4`).

Consequence: `ip` is a Vercel address, not the visitor. IP-based limits (the login limit per address) are shared by everyone who comes through Vercel; limits per user are unaffected. Getting the real visitor address safely needs a header the visitor cannot forge; see the parking lot.

## 8. First-deploy checklist

Run once, before real data; tick each line.

* [ ] `GET /health` is 200, `/api` and `/queues` are 404.
* [ ] Super admin login works through the Vercel address; the cookie has `Path=/api/auth/refresh`, `HttpOnly`, `Secure`, `SameSite=Lax`; refresh works.
* [ ] `TRUST_PROXY=3`; with a forged `X-Forwarded-For: 1.2.3.4` the `ip` in the log is a Vercel address, not `1.2.3.4`.
* [ ] The super admin changes the password in the app (`PATCH /users/me/password`), and the new one is in the password manager.
* [ ] The smoke test below passes.
* [ ] The Neon compute-hours gauge is noted (day 0).
* [ ] T20c (nightly backup and a restore drill) is done **before** real hatchery data is entered.

### Smoke test

Creates an organization named `ZZ smoke test` with its admin, one tank and one reading, and reads them back. The organization stays in the database (there is no delete endpoint); the super admin can recognise it by the name.

```bash
S=$(date +%s)
J='Content-Type: application/json'
SA=$(curl -s -X POST $WEB/api/auth/login -H "$J" -d "{\"username\":\"$SA_USER\",\"password\":\"$SA_PASS\"}" | jq -r .data.access_token)
curl -s -X POST $WEB/api/organizations -H "Authorization: Bearer $SA" -H "$J" -d "{\"name\":\"ZZ smoke test $S\",\"admin\":{\"username\":\"smoke$S\",\"email\":\"smoke$S@example.com\",\"temporaryPassword\":\"Temp1234\"}}" | jq -c '.data.name'
T0=$(curl -s -X POST $WEB/api/auth/login -H "$J" -d "{\"username\":\"smoke$S\",\"password\":\"Temp1234\"}" | jq -r .data.access_token)
AD=$(curl -s -X PATCH $WEB/api/users/me/password -H "Authorization: Bearer $T0" -H "$J" -d '{"currentPassword":"Temp1234","newPassword":"Final1234"}' | jq -r .data.access_token)
TANK=$(curl -s -X POST $WEB/api/tanks -H "Authorization: Bearer $AD" -H "$J" -d '{"name":"Tank A"}' | jq -r .data.id)
RID=$(python3 -c 'import uuid;print(uuid.uuid4())')
NOW=$(date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%SZ)
curl -s -X POST $WEB/api/readings/sync -H "Authorization: Bearer $AD" -H "$J" -d "{\"items\":[{\"id\":\"$RID\",\"tankId\":\"$TANK\",\"recordedAt\":\"$NOW\",\"ph\":7.5,\"temperatureC\":29,\"salinityPpt\":30,\"oxygenMgL\":5}]}" | jq -c '.data.totals'
curl -s $WEB/api/readings -H "Authorization: Bearer $AD" | jq -c '.data.items | length'
curl -s $WEB/api/sync/state -H "Authorization: Bearer $AD" | jq -c '.data | keys'
curl -s -o /dev/null -w '%{http_code}\n' $WEB/api/tanks
```

Expect: the organization name; `{"created":1,"duplicate":0,"rejected":0}`; `1`; `["organization","organizationRoles","readings","tanks"]`; `401` (no token).

## 9. Free-plan behaviour

* After 15 idle minutes Render sleeps; the first request takes about a minute and a browser may show Render's loading page. The sync is offline-first, so nothing is lost, but the frontend must retry a request that fails or times out around a wake-up.
* Neon wakes in a moment after 5 idle minutes; the first query is slower, and `connect_timeout=15` covers it.

### Watching the free quotas

* Neon console → the project's usage: compute hours (limit 100 per month), storage (1 GB), transfer (5 GB). The frontend's one-minute `GET /sync/state` keeps the database awake while the app is open; if compute hours pass about 70 before day 10 of the billing month, ask the frontend to poll less often (for example every 3 to 5 minutes) while in the foreground.
* Render console → the free instance hours (limit 750).
* An exhausted quota suspends the service until the next month.

## 10. Updating

* A push to `master` deploys by itself; the build applies new migrations (`prisma migrate deploy`). Never use `prisma migrate dev` against production.
* A failed build leaves the previous version running.
* Rolling back the code (Render → Events → rollback) does not roll back the database. Write migrations so the previous version still works with the new schema (add first, remove later).
* Before a risky migration, take a manual snapshot in Neon (the free plan keeps one) and make sure last night's backup exists.
* A change to an environment variable restarts the service.

## 11. Moving to a dedicated server later

All configuration is environment variables, so a move is: restore the latest backup into the new Postgres, set the same variables, run `pnpm prisma migrate deploy`, point the frontend rewrite at the new address.

## 12. Not covered yet (parking lot in `progress.md`)

* Nightly encrypted backup and the restore drill (T20c).
* A liveness endpoint that does not touch the database, for a health check or an uptime pinger.
* `render.yaml` (Blueprint) to recreate the service from the repository.
* Neon's pooled connection string when the traffic grows.
* Protecting `/queues` with a login before `EMAIL_ENABLED=true`.
* A shared secret header from Vercel that the API checks, so the API only accepts requests that came through Vercel (Vercel's "restricting your origin" guide).