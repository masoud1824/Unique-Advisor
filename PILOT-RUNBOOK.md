# Private pilot

Staging is a different project and a different database. Leave staging on `UA_HOST_ENV=staging`, `UA_RELEASE_ENV=staging`, and `UA_OUTBOUND_BLOCK=1`. Do not point the pilot at the staging database, the acceptance desk, or a live customer database.

This file has no secrets. Do not paste database URLs, keys, or passwords into chat or into Git.

The pilot deploy branch is `pilot/deploy`. Do not deploy `portability/vercel-neon` to this project. That branch still has the staging `vercel.json`, including the function pattern that Vercel rejects and the quarter-hour cron. Pushing `pilot/deploy` does not redeploy staging.

`vercel.json` on this branch has no `functions` glob and no cron. Nitro writes one server, `__server`, with `maxDuration` 60. A pattern such as `src/routes/api/**/*.ts` is not a Vercel function and fails the deploy. Jobs are not registered.

## Owner sign-in

Superadmin is `/admin`.

The seed writes a one-time bootstrap to `pilot-access.local.txt` on the computer that runs the seed. That file is gitignored. It is not the lasting password.

On first open, `/admin` asks for that bootstrap, a new password of at least 8 characters, and a recovery email. The word `superadmin` is rejected. After the password is saved, the bootstrap stops working. Delete the file.

Recovery: `/admin` can email a one-time code to the recovery email. The code is sent only through a connected Microsoft mailbox, only to an address in `UA_PILOT_TEST_RECIPIENTS`, and it expires in 30 minutes. The code is not shown on screen. If no mailbox is connected, nothing is sent and the password is not changed. Until a mailbox is connected, the way back is the bootstrap, and only before the first password is saved.

Each Superadmin action sends the current password to the server. `gateOperator` checks it. An advisor password does not pass that check. There is no shared default on the pilot, and the reset-to-default button is not shown.

Advisor desk codes are separate. They are also in the bootstrap file because those fictional advisors have no mailbox yet. They are not the Superadmin password.

## Callbacks that this code actually uses

Register these on the pilot `https` origin only. Do not register a path that is not in this list.

| Path | Provider | Used for |
| --- | --- | --- |
| `/api/microsoft/callback` | Microsoft identity / Graph | The advisor mailbox and, when the requested scope is calendar-only, Outlook calendar. The app rejects any other return path. |
| `/api/zoom/callback` | Zoom | Zoom sign-in. On the pilot this is `https://unique-advisor-pilot-unique-advisor.vercel.app/api/zoom/callback`, even if `PUBLIC_APP_URL` still names another host. Keep the Zoom app's original development callback registered as well. |
| `/api/link/callback` | Dropbox, and the other link providers | Dropbox file access. The same path is what the app sends for Google Calendar, Google Drive, Box, OneDrive, and Dropbox Sign OAuth. The start route refuses a return path that is not `/api/link/callback`. |

`/api/box/callback` is a Box.com route, not Dropbox. The current sign-in start will not use it. Do not register it.

`/api/google/callback` exists and calls the same finisher, but sign-in start will not send Google there. Register `/api/link/callback` for Google.

`/api/dropbox-sign/event` is an inbound Dropbox Sign webhook, not a browser redirect. Register it only if Dropbox Sign is turned on later.

Application registration is separate from each advisor pressing Connect. Tokens are stored for that advisor. They are not printed in the health check.

## Required variables

Set these on the pilot project's Production slot only. Leave Preview and Development empty of these values.

New, and not copied from staging:

| Name | Value |
| --- | --- |
| `DATABASE_URL` | New pooled Postgres URL for a database whose name contains `pilot` and does not contain staging, production, acceptance, or live. `sslmode=require`. |
| `DATABASE_URL_UNPOOLED` | The direct URL for that same new database. |
| `BETTER_AUTH_SECRET` | A new long random secret. |
| `CRON_SECRET` | A new secret of at least 16 characters. Jobs stay off, but the cron route still checks this. |
| `PUBLIC_APP_URL` | `https://unique-advisor-pilot-unique-advisor.vercel.app`, with no path. The pilot Zoom redirect uses that origin even when this variable is still the older project host. |
| `BETTER_AUTH_URL` | The same origin. |
| `UA_PILOT_TEST_RECIPIENTS` | Comma-separated test inboxes. Mail to any other address is refused. |

Fixed values:

| Name | Value |
| --- | --- |
| `UA_DATA_PLANE` | `postgres` |
| `UA_HOST_ENV` | `pilot` |
| `UA_RELEASE_ENV` | `pilot` |
| `UA_PILOT_DROPBOX_PREFIX` | `/Pilot Tests` unless you choose another folder |

Optional, and a secret if set:

| Name | Rule |
| --- | --- |
| `XAI_API_KEY` | Needed for Grok. A key already used on staging can spend from the same account if you reuse it. Prefer a separate key. Do not paste it here. |
| `UA_AI_ENABLED` | `1` only if Grok should answer. A key alone does not turn the model on. |

Do not set these on the pilot:

- `UA_OUTBOUND_BLOCK`
- `UA_JOBS_EXECUTE`
- `UA_PILOT_JOBS`
- `UA_CLAUDE_PROTOTYPE`
- `UA_BUDGET_HALT`, `UA_BUDGET_HALT_OPENAI`, `UA_BUDGET_HALT_MAIL`, `UA_BUDGET_HALT_SIGNATURE`

Do not copy `DATABASE_URL` or `BETTER_AUTH_SECRET` from staging.

## Commands

From a checkout of this commit, with the direct URL only in that shell:

```sh
UA_HOSTED_SEED=yes UA_HOST_ENV=pilot UA_RELEASE_ENV=pilot npm run db:migrate
UA_HOSTED_SEED=yes UA_HOST_ENV=pilot UA_RELEASE_ENV=pilot node scripts/release/seed-hosted.mjs
```

Migrate applies pending SQL files once and records them in `_migrations`. Run it again after a later deploy only when new migration files exist. It does not delete rows.

Seed runs once. If advisors or an operator row already exist, it stops and does not change passwords or insert another copy. Deploying again does not run the seed.

The seed writes `pilot-access.local.txt` with mode `0600`. Do not commit it.

## Check

`GET /api/health` should show `ok: true`, `hostEnv: "pilot"`, `releaseEnv: "pilot"`, `pilot: true`, `jobs: "off"`, and a short `commit`. It must not show a database URL, a key, or a password.

Open `/admin`, complete owner setup, then delete the bootstrap file. Open `/a/staging-practice/desk` with the advisor code. The slug is the fictional fixture name. The host is the pilot.

## What a stop flag actually blocks

| Flag | Blocks | Does not block |
| --- | --- | --- |
| `UA_OUTBOUND_BLOCK=1` | Pilot mail, including an approved card or newsletter. Pilot Dropbox upload. New Zoom and calendar writes. Scheduled jobs. | A model reply, if `UA_AI_ENABLED=1` and the model budget is open. |
| `UA_BUDGET_HALT=1` | Model calls. Pilot mail. Scheduled mail and signature jobs. | It is not a separate switch for Zoom. Zoom is stopped by the outbound flag above, not by this one. |
| `UA_BUDGET_HALT_OPENAI=1` | Model calls only. | Mail, Dropbox, Zoom, and jobs. |
| `UA_BUDGET_HALT_MAIL=1` | Pilot mail and the mail part of scheduled jobs. | The model, Dropbox, and Zoom meeting creation. An invitation email is still refused. |
| `UA_BUDGET_HALT_SIGNATURE=1` | Scheduled signature calls. | Ordinary mail and the model. |

`UA_BUDGET_HALT_OPENAI` is not an emergency stop for sending.

## Test restrictions

Mail has one To. The Graph body this app builds has no CC and no BCC. The To address is checked for cards, newsletters, e-letters, drip mail, support mail, and calendar invitations, on both Microsoft Graph and the SMTP path.

A Zoom meeting or calendar event is created only on the advisor's own connected account. If the guest address is not a test destination, the meeting is not created. This does not by itself limit which of that advisor's calendars is used. Connecting a personal calendar means events can land there.

Dropbox upload checks the folder on the server. A path outside `UA_PILOT_DROPBOX_PREFIX` is refused. The default prefix is `/Pilot Tests`.

## Jobs, Claude, and later deploys

Scheduled jobs stay off unless both `UA_PILOT_JOBS=1` and `UA_JOBS_EXECUTE=1` are set. Do not set them yet.

The Claude prototype stays off on the pilot even if `UA_CLAUDE_PROTOTYPE=1` is present.

A later deploy of this project replaces the running code and keeps the database. OAuth tokens, drafts, and accounts stay. Run `npm run db:migrate` only to apply new migration files. Do not run the seed again.

Code rollback is a redeploy of an older deployment of this same project. It does not undo a migration. Database recovery is a `pg_dump` of this pilot's direct URL, restored only into this pilot. Do not restore it into staging.

## Hosting and database location

I could not see the existing Vercel account, so I am not telling you to buy a second subscription.

Vercel's terms, section 4, say: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." A private pilot of this platform is not personal non-commercial use. If the current team is already Pro, create the pilot project on that team. If the current team is Hobby, this pilot is not eligible for Hobby. Pro is listed at $20 per developer seat each month on [Vercel pricing](https://vercel.com/pricing), with usage beyond the included credit billed separately. Do not upgrade until you accept that price. The published Hobby and Pro pages were checked 7 December 2026.

The quarter-hour cron in `vercel.json` is for later jobs. Jobs are off, so that cron does not need to succeed for the first pilot. Hobby can reject a frequent cron. That is a reason to leave jobs off, not a reason to buy Pro today.

Neon regions, last updated 21 November 2026, are `aws-us-east-1`, `aws-us-east-2`, `aws-us-west-2`, `aws-eu-central-1`, `aws-eu-west-2`, `aws-ap-southeast-1`, `aws-ap-southeast-2`, and `aws-sa-east-1`. No Canada region is listed. The region cannot be changed later. `aws-us-east-1` was the nearest listed region to Montréal compute, not a decision that client information should sit in the United States. Do not create the pilot database until you choose a region. For later client records, a Postgres server in Canada can be used because this app uses ordinary `pg`. That choice is not made here.

Vercel functions can run in Montréal (`yul1`) while the database is somewhere else. `yul1` rates are a Pro feature. I am not turning that on.

## Not done

No Vercel project, database, OAuth app, mailbox, or live send was created. The checks for these rules were local tests of the gates. They were not live integration tests.
