# Luke Cloud

Personal cloud storage web app. Files are stored as documents in private
Telegram channels; metadata (virtual file system) lives in Supabase Postgres.

## Architecture (post 2026-12-25 security overhaul)

- **Frontend**: React + Vite + TypeScript. The browser bundle contains no
  Telegram credentials and no MTProto client.
- **API** (`api/`, Vercel Functions): all Telegram access is server-side.
  - `POST /api/storage/upload` — authenticated (Supabase JWT), raw chunk
    body up to 4MB, stored via Bot API `sendDocument`. The client uploads
    3.5MB chunks and saves a versioned `raw_ref` (version 2) with Bot API
    `file_id`s.
  - `POST /api/storage/download` — segment download (up to 4MB per call).
    Access is decided by Supabase RLS with the caller's JWT (owner) or
    anonymously for shared nodes only. Legacy files (MTProto message-id
    refs) are fetched server-side with GramJS using a server bot token.
  - `POST /api/notify` — authenticated, chat allowlist, rate limited.
  - `POST /api/auth/*` — Supabase Auth proxy, origin-restricted CORS.
- **Database**: Supabase Postgres with RLS. `vfs_nodes` is owner-only plus
  shared-node read; `user` rows are own-row only (username checks go through
  the `username_available` RPC). See `supabase/migrations/`.

## Honest limits

- Files are **not end-to-end encrypted**. They are stored on Telegram
  servers as ordinary documents. Local credential records are encrypted
  with a per-device key in IndexedDB; that protects only this device.
- Upload/download move in ~4MB segments through serverless functions, so
  very large files take many requests. Bot API download of a chunk is
  capped by Telegram at 20MB per file; chunks are 3.5MB, so this is fine.
- Telegram channel storage depends on the bots remaining admins of the
  storage channels. Rotate bot tokens in BotFather if they ever leak and
  update the server env vars (`TELEGRAM_BOT_TOKEN*`, no `VITE_` prefix).

## Development

```bash
npm install
cp .env.example .env   # fill browser-visible values; server secrets stay in Vercel env
npm run dev
npm test
npm run type-check
npm run lint
npm run build
```

Deploy: Vercel project `lukman-cloud`. Server env vars required:
`TELEGRAM_BOT_TOKEN*`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`,
`CRON_SECRET`, plus `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`.

## Rotating Telegram bot tokens

Old bot tokens were exposed in the browser bundle before 2026-12-25 and
must be treated as compromised forever.

1. In BotFather, revoke each old bot token (`/revoke`) and create new
   tokens. Make sure each bot is still an admin of the five storage
   groups (Cloud Docs, Cloud Images, Cloud Videos, Cloud Compressed
   File, Cloud Storage 101).
2. In the Vercel dashboard: project **luke-cloud** → Settings →
   Environment Variables. Add the new tokens as server-only variables
   (Production + Preview), exactly these names:
   `TELEGRAM_BOT_TOKEN_P`, `TELEGRAM_BOT_TOKEN_W1` … `TELEGRAM_BOT_TOKEN_W5`.
   Never use a `VITE_` prefix for tokens — that embeds them in the
   public browser bundle.
3. Delete the old `VITE_TELEGRAM_BOT_TOKEN*` variables.
4. Redeploy (Deployments → ⋯ → Redeploy) so functions pick up new env.
5. Test one small upload and download in the app.

Signup is invite-only: `SIGNUP_INVITE_CODE` (server env) is checked by
the Supabase before-user-created hook (`/api/signup-hook`). Change the
code in Vercel env + redeploy to rotate it.
