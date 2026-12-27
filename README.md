# Luke Cloud

Private file storage for family and friends, as an installable web app
(PWA). Files are stored as documents in private Telegram groups; file
metadata (names, folders, owners) is stored in Supabase Postgres.

Live: https://luke-cloud.vercel.app

![Luke Cloud sign-in screen](docs/screenshot.png)

## Features

- Upload, download, rename, move, copy, and delete files and folders
- Up to **500 MB per file**, uploaded in 3.5 MB chunks with progress
  and automatic per-chunk retry; 0-byte files are supported
- Large downloads stream to disk where the browser supports it
  (File System Access or a service-worker stream), in 4 MB segments
- Drive-style preview: images with zoom and previous/next, MP4/WebM
  video and audio streamed with HTTP Range seeking (no whole-file
  download), PDF with page navigation and zoom, text/Markdown/CSV/
  JSON (first 256 KB), and documents/archives as info + download.
  Unsupported formats show a clear message
- Trash: deleted items can be restored for 30 days, then they are
  permanently deleted; sharing stops as soon as an item is trashed
- Six-bot Telegram pool: chunks are spread across bots
  (least-loaded first); a bot that hits a rate limit is rested and
  its chunk moves to another bot
- Five storage groups by file type: Docs, Images, Videos,
  Compressed, and 101 (everything else)
- Invite-only registration: one-time invite codes, one account per
  code, codes expire after 7 days. New Google accounts stay pending
  (no file access) until they enter a one-time invite code
- Profile: display name, password change (current password required),
  and a one-time recovery code that can reset the password without
  signing in
- Share links per file or folder: random capability tokens (only the
  hash is stored), 30-day expiry, rotation on re-share, revocable
  for a whole folder subtree
- Optional client-side end-to-end encryption per file (AES-GCM,
  PBKDF2 passphrase that never leaves the device); server and
  Telegram only store ciphertext
- English and Bahasa Indonesia interface, light and dark themes
  (default follows the system)
- PWA: installable on a phone home screen, with an offline page

## Security and limitations

- Files are plaintext on Telegram servers **unless** you enable
  encryption before upload. Encrypted files hide content, but the
  file name and approximate size stay visible, and a forgotten
  passphrase cannot be recovered. See [PRIVACY.md](PRIVACY.md).
- Telegram bot tokens exist only on the server (Vercel environment
  variables) and never reach the browser bundle.
- Every file chunk is signed by the server (HMAC) and recorded in a
  registry. A forged chunk reference cannot be used to read or
  delete another user's file.
- The database uses row-level security: a user can access only their
  own files and folders, plus items another user has shared.
- Recovery codes are shown once, stored only as a SHA-256 hash, work
  once, and are rate-limited. Resetting a password revokes all
  existing sessions for that account.
- This depends on Telegram. If a bot is removed from a group or
  Telegram changes Bot API rules, uploads and downloads can stop.
  There is no service-level agreement.
- Telegram Bot API limits are 50 MB per sent document and 20 MB per
  downloaded file; 3.5 MB chunks stay well below both.
- A daily server cron purges Trash older than 30 days for all
  users, removes pending accounts that never activated, and revokes
  expired share links.

## How to use

1. Ask the owner for an invite code.
2. Open the site, choose **Create account**, and enter a name,
   username, password, and the invite code.
3. Sign in and upload from **New** (or the **+** button on mobile).
4. To share, open the item menu and choose **Share link**. Use
   **Stop sharing** to revoke the public link.
5. Change your name, password, language, theme, and recovery code
   under **Profile**.

## Architecture

- **Frontend**: React, Vite, and TypeScript. The service worker
  caches only the app shell and static assets, never API responses,
  auth, or private files. Dashboard views load on demand.
- **API** (`api/`, Vercel Functions): all Telegram access is
  server-side.
  - `POST /api/storage/upload` - one chunk (max 4 MB) per request,
    Bot API `sendDocument`, bot-pool rotation, HMAC chunk signing.
  - `POST /api/storage/download` - one segment (max 4 MB) per
    request; owner (activated) or share-token access.
  - `POST /api/storage/preview-token` + `GET /api/storage/stream` -
    short-lived signed Range streaming for preview seeking.
  - `POST /api/auth/activate` - pending Google account activation
    with a one-time invite code (atomic, rate-limited).
  - `POST /api/storage/delete` - permanent delete from Trash only;
    removes chunk messages, then the database rows.
  - `POST /api/auth/recovery` - generate or redeem a recovery code.
  - `POST /api/notify` - admin-only notifications, chat allowlist.
- **Database**: Supabase Postgres with row-level security.
  Migrations are in `supabase/migrations/`.

## Run your own

You need a Supabase project, a Vercel project, and Telegram bots that
are admins of five storage groups.

```bash
npm install
npm run dev     # development
npm run build   # type-check and production build
npm test        # unit tests
npm run lint
```

Required environment variables are listed in `.env.example`. Secret
values belong in Vercel environment variables only. Never commit
them, and never give a secret a `VITE_` prefix: `VITE_` variables
are embedded in the public browser bundle.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security reports:
[SECURITY.md](SECURITY.md).

## Licence

[MIT](LICENSE)
