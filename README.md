# AppHub

Private distribution of my own apps (Android and iOS ad hoc): device registration, approvals,
installation links and updates. Planning, decisions and status: [PROJECT.md](PROJECT.md).

- `worker/` – Cloudflare Worker (`apphub.streamwatchiptv.workers.dev`), D1 database `apphub`, R2 bucket `apphub`.
  Deploy: `cd worker && npx wrangler deploy`; schema: `npx wrangler d1 migrations apply apphub --remote`.
  Secrets only via `wrangler secret put` (currently `INVITE_TOKEN`).

Never commit keys, tokens, UDIDs or provisioning profiles.
