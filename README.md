# Luke Cloud

Private cloud storage for family and friends, as an installable web app
(PWA) with file sharing, previews, and offline support.

Live: https://luke-cloud.vercel.app

![Luke Cloud sign-in screen](docs/screenshot.png)

## Features

- Upload, download, rename, move, copy, and delete files and folders
- Up to **1.8 GB per file**, uploaded in 3.5 MB chunks (4 chunks in
  parallel) with progress, automatic per-chunk retry, and resume:
  re-selecting the same file after a failure or reload continues
  from the chunks already stored instead of starting over.
  0-byte files are supported. Files over 1.8 GB are rejected before
  the upload starts. Note the practical cost: at 1 MB/s a 1.8 GB
  upload takes about 30 minutes, and the tab must stay open
- Large downloads stream to disk where the browser supports it
  to the browser's default download folder, fetched in
  parallel 4 MB segments and written in order
- File-type filter (images, video, audio, documents, archives)
  and image thumbnails in the grid
- Drive-style preview for images, video, audio, PDF, and text
  files, with zoom, seeking, and page navigation where relevant
- Trash with 30-day restore
- Delete your account from Profile, including files and shares
- Pooled uploads: chunks are spread across workers
  (least-loaded first); a rate-limited worker is rested and its
  chunk moves to another worker
- Files are organized by type: documents, images, videos,
  archives, and everything else
- First-visit setup: language (Indonesian or English), theme
  (light, dark, or follow the device), and text size, chosen once
  and changeable later in Profile
- Invite-only registration: one-time invite codes, one account per
  code, codes expire after 7 days. New Google accounts stay pending
  (no file access) until they enter a one-time invite code
- Profile: display name, password change (current password required),
  and a one-time recovery code that can reset the password without
  signing in
- Share links per file or folder: random capability tokens (only the
  hash is stored), 30-day expiry, rotation on re-share, revocable
  for a whole folder subtree
- English and Bahasa Indonesia interface, light and dark themes
  (default follows the system)
- PWA: installable on a phone home screen, with an offline page

## Security

- Files are not end-to-end encrypted. See [PRIVACY.md](PRIVACY.md)
  for where file contents are stored.
- Storage credentials stay on the server. Row-level security
  limits each user to their own files and items shared with them.
- Invite and recovery codes are single-use and stored as hashes.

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
