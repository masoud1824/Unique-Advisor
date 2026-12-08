# Private pilot

This is a separate host from staging. Staging stays `UA_HOST_ENV=staging`, `UA_RELEASE_ENV=staging`, and `UA_OUTBOUND_BLOCK=1`. Do not point this pilot at the staging database, the acceptance desk, or any live customer database.

The pilot code is on `portability/vercel-neon`. A push of that branch does not create the pilot project and does not migrate staging.

## What this environment does

- The desk is marked Private Pilot. It does not show the staging “nothing can be sent” banner.
- Mail is sent only to addresses in `UA_PILOT_TEST_RECIPIENTS`. If that list is empty, nothing is sent.
- Dropbox saves stay under `UA_PILOT_DROPBOX_PREFIX` (default `/Pilot Tests`).
- Scheduled birthday and campaign jobs stay off until `UA_PILOT_JOBS=1` and `UA_JOBS_EXECUTE=1` are both set.
- `UA_OUTBOUND_BLOCK=1` or `UA_BUDGET_HALT=1` is the emergency stop.
- The shared password `superadmin` does not open Superadmin, and the reset-to-default button is hidden.
- The Claude prototype stays off even if `UA_CLAUDE_PROTOTYPE=1`.
- The seed loads the fictional fixture only. It refuses a database whose name does not contain `pilot`, and any name containing staging, production, acceptance, or live.

## What is not done from here

No Vercel project, Neon database, OAuth app, or mailbox was created. Those need your accounts. Creating them is not a charge by itself if you stay on the free tiers below. Do not turn on Vercel Pro or Neon Launch until you accept the price.

- Vercel Hobby is $0. This repo’s `vercel.json` asks for the Montréal region and a quarter-hour cron. Hobby can reject that cron. Leave the cron unwired until jobs are turned on, or approve Vercel Pro at $20 per user each month.
- Neon Free is $0 and is enough for this pilot. Launch is usage-priced and is not required.
- Microsoft, Google, Dropbox, and Zoom charges are their own accounts. This app does not buy those subscriptions.

## Create the pilot

1. In Neon, create a new project in `aws-us-east-1`. Name the database `ua_pilot`. Copy the pooled URL and the direct URL. Both need `sslmode=require`. Do not reuse the staging URL.
2. Create a new Vercel project from `masoud1824/Unique-Advisor`, branch `portability/vercel-neon`. Do not use the existing staging project. Framework Other. Node 22. Install `npm install --omit=dev --no-audit --no-fund`. Build `npm run build`. Do not add a deploy command that migrates.
3. On that project’s Production slot only, set:
   - `DATABASE_URL` pooled, `DATABASE_URL_UNPOOLED` direct
   - `UA_DATA_PLANE=postgres`
   - `UA_HOST_ENV=pilot`
   - `UA_RELEASE_ENV=pilot`
   - do not set `UA_OUTBOUND_BLOCK`
   - do not set `UA_JOBS_EXECUTE` or `UA_PILOT_JOBS`
   - `CRON_SECRET` of 16 characters or more
   - `PUBLIC_APP_URL` and `BETTER_AUTH_URL` to the new `https` origin
   - `BETTER_AUTH_SECRET`
   - `XAI_API_KEY` and `UA_AI_ENABLED=1` if this pilot should call Grok
   - `UA_PILOT_TEST_RECIPIENTS` with the test inboxes, comma-separated
   - `UA_PILOT_DROPBOX_PREFIX=/Pilot Tests`
4. From your computer, with the direct URL only in that shell:
   `UA_HOSTED_SEED=yes UA_HOST_ENV=pilot UA_RELEASE_ENV=pilot npm run db:migrate`
   then the same variables with `node scripts/release/seed-hosted.mjs`.
   The access codes are written to `pilot-access.local.txt`. Do not commit or paste that file.
5. Open `GET /api/health`. Expect `ok: true`, `hostEnv: "pilot"`, `pilot: true`, `jobs: "off"`. It must not show a database URL or a key.
6. Advisor desk: `/a/staging-practice/desk` with the advisor code from the local file. The slug stays `staging-practice` because the fictional fixture uses that name. The host is still the pilot.
7. Superadmin: `/admin` with the operator password from the local file. `superadmin` must fail.

## Connect a mailbox

Register these callback paths on the pilot origin before connecting an account: `/api/microsoft/callback`, `/api/google/callback`, `/api/zoom/callback`, `/api/box/callback`, `/api/link/callback`. Application registration is separate from your own sign-in. Tokens stay on the server. Tell me which one account to connect first. You do not need both Microsoft and Google.

## Recovery

`GET /api/health` shows the short commit. Code rollback is a redeploy of an older deployment of this same project. That does not undo a migration. Database recovery is a restore of this pilot’s own dump, taken from `DATABASE_URL_UNPOOLED` with `pg_dump`. Do not restore it into staging or production.
