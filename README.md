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
  - `POST /api/storage/delete` — owner-only; deletes chunk messages,
    then the VFS row.
  - `POST /api/notify` — authenticated, chat allowlist, rate limited.
  - Chunk authorization: `raw_ref` is client-writable, so it is never
    trusted alone. Upload HMAC-signs each chunk (bound to the uploader)
    and registers it in `storage_chunks` (RLS deny-all; RPC-only access,
    backfilled from pre-registry `raw_ref` values). Download/delete only
    serve chunks on the five storage channels that carry a valid server
    signature for the node owner or a registry row for that node.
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

Deploy: Vercel project `luke-cloud`. Server env vars required:
`TELEGRAM_BOT_TOKEN*`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`,
`CRON_SECRET`, plus `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY`.
Optional: `CHUNK_SIGNING_SECRET` (chunk HMAC key; defaults to deriving
from the primary bot token — set it before rotating that token, or
re-trust registry rows in SQL after rotation).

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

Signup is invite-only with **one-time codes**: the owner generates a
code per person (Flint runs the local invite script), each code works
for exactly one new account and expires after 7 days. Only the
SHA-256 hash is stored (`public.invite_codes`); the Supabase
before-user-created hook (`/api/signup-hook`) consumes the code
atomically, so it cannot be reused. There is no shared static code;
`SIGNUP_INVITE_CODE` is no longer read and can be deleted from Vercel
env.
