<div align="center">
  <img src="public/icons/icon-192.png" alt="Luke Cloud icon" width="96">
  <h1>Luke Cloud</h1>
  <p><strong>Private cloud storage for family and friends.</strong></p>
  <p>An invite-only web app for files up to 1.8 GB, with sharing links, previews, trash, and an installable phone experience. No app store, no public sign-up.</p>

  <p>
    <a href="https://github.com/lukmannurh/Luke-Cloud/releases/latest"><img src="https://img.shields.io/github/v/release/lukmannurh/Luke-Cloud?style=flat-square&color=6c5ce7" alt="Latest release"></a>
    <img src="https://img.shields.io/badge/platform-Web%20%7C%20PWA-333?style=flat-square" alt="Platforms: Web and PWA">
    <a href="LICENSE"><img src="https://img.shields.io/github/license/lukmannurh/Luke-Cloud?style=flat-square&color=333" alt="License: MIT"></a>
  </p>

  <p>
    <a href="https://luke-cloud.vercel.app">Open Luke Cloud</a> ·
    <a href="#features">Features</a> ·
    <a href="#screenshots">Screenshots</a> ·
    <a href="#getting-started">Getting started</a> ·
    <a href="#run-your-own">Run your own</a> ·
    <a href="PRIVACY.md">Privacy</a> ·
    <a href="SECURITY.md">Security</a>
  </p>
</div>

<p align="center">
  <img src="docs/screenshot-mobile.png" alt="Luke Cloud on a phone, showing folders, file-type filters, and search" width="360">
</p>

## Why Luke Cloud

Luke Cloud is a small, private file home for a trusted circle. Accounts are invite-only, the interface is in Bahasa Indonesia or English, and the app is built to stay light on modest phones and slow connections.

## Table of contents

- [Features](#features)
- [Screenshots](#screenshots)
- [Getting started](#getting-started)
- [Usage](#usage)
- [Run your own](#run-your-own)
- [Notes](#notes)
- [Privacy and security](#privacy-and-security)
- [Contributing](#contributing)
- [License](#license)

## Features

**Files**

- **Upload and download:** files up to **1.8 GB**, with real-time progress, automatic retry, and resume after a failure or reload. Downloads go straight to the browser's download folder.
- **Organize:** folders, rename, move, copy, search, sorting, and grid or list view.
- **Find things fast:** file-type filters with counts for images, video, audio, documents, archives, and everything else, plus image thumbnails in the grid.
- **Preview:** images, video, audio, PDF, and text open in the app, with zoom, seeking, and page navigation where relevant.
- **Trash:** deleted items can be restored for 30 days, with undo right after deleting.

**Sharing and accounts**

- **Invite-only:** one-time invite codes, one account per code, expiring after 7 days. New Google accounts stay pending, with no file access, until they enter an invite code.
- **Share links:** share a file or folder with a link that expires after 30 days and can be revoked at any time.
- **Recovery:** a one-time recovery code, shown once, can reset a forgotten password.
- **Your account, your call:** change your name, password, language, theme, and text size in Profile, or delete your account and files yourself.

**On your phone**

- **Installable:** add Luke Cloud to the home screen like a normal app, with an offline page when the connection drops.
- **First-visit setup:** language, theme (light, dark, or follow the device), and text size, chosen once and changeable later.
- **Two languages:** full Bahasa Indonesia and English interface.

## Screenshots

<table>
  <tr>
    <td align="center"><img src="docs/screenshot-drive.png" alt="Files" width="240"></td>
    <td align="center"><img src="docs/screenshot-preview.png" alt="Shared file" width="240"></td>
    <td align="center"><img src="docs/screenshot-upload.png" alt="Upload" width="240"></td>
    <td align="center"><img src="docs/screenshot-profile.png" alt="Profile" width="240"></td>
  </tr>
  <tr>
    <td align="center">Files</td>
    <td align="center">Shared file</td>
    <td align="center">Upload</td>
    <td align="center">Profile</td>
  </tr>
</table>

## Getting started

Luke Cloud is private, so there is no public registration.

1. Ask the owner for an invite code.
2. Open [luke-cloud.vercel.app](https://luke-cloud.vercel.app) and choose your language and theme.
3. Create your account with a username, password, and the invite code.
4. Save the recovery code shown once. It is the way back in if the password is forgotten.

## Usage

| To… | Do this |
| --- | --- |
| **Upload** | Tap **+** or **New**, pick the file, and wait for the success notice. Keep the tab open for large files. |
| **Download** | Use the download icon on a file. It lands in the browser's download folder, like any other download. |
| **Share** | Open the item menu, choose **Share link**, and send the link. **Stop sharing** revokes it. |
| **Recover a deleted file** | Open **Trash** and restore it within 30 days. |
| **Change settings** | Language, theme, text size, name, and password live under **Profile**. |

## Run your own

You need Node.js, a Supabase project, a Vercel project, and your own storage configuration. Copy `.env.example`, fill in your own values, and keep every secret in server-side environment variables only. Never give a secret a `VITE_` prefix: those values are embedded in the public browser bundle.

```bash
npm install
npm run dev     # development
npm run build   # type-check and production build
npm test        # unit tests
npm run lint
```

## Notes

- Files are not end-to-end encrypted. See [PRIVACY.md](PRIVACY.md) for what is stored and where.
- A 1.8 GB upload takes a while on a slow connection, about 30 minutes at 1 MB/s, and the tab must stay open.
- Share links work for anyone who has the link until they expire or are revoked, so send them only to people you trust.

## Privacy and security

No advertising, no analytics trackers, and no sale of data. Invite, recovery, and share codes are stored only as hashes, and each account can reach only its own files and items shared with it. Details: [PRIVACY.md](PRIVACY.md) and [SECURITY.md](SECURITY.md).

## Contributing

Found a bug or have an idea? [Open an issue](https://github.com/lukmannurh/Luke-Cloud/issues). Pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Security issues go through private reporting, not public issues: see [SECURITY.md](SECURITY.md).

## License

Luke Cloud is licensed under [MIT](LICENSE).

