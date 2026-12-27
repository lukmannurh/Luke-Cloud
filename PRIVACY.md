# Privacy

Luke Cloud is a private, invite-only file storage app.

## What is stored, and where

- **File contents** are stored with the configured storage provider.
  Optional per-file encryption can be enabled before upload; without
  it, the storage provider can technically access file contents.
- **File metadata** (file and folder names, sizes, owners, sharing
  state, trash state) is stored in the app database.
- **Account data** (username, display name, email where provided,
  password hash, language and theme preferences) is stored in the
  auth service and app database. Passwords are stored only as
  hashes.
- **Recovery codes** are stored only as SHA-256 hashes. The code
  itself is shown once when generated.
- **Invite codes** are stored only as hashes.

## What is not done

- No advertising, no analytics trackers, and no sale of data.
- The service worker caches only the app shell and static assets.
  API responses, sign-in data, and private files are never cached.
- Language and theme choices are kept in the browser
  (`localStorage`) and in the account profile.

## Sharing

A share link makes that file or folder readable by anyone who has
the link, without signing in, until the owner stops sharing or
moves the item to Trash. Share links are not listed publicly.

## Deletion

Deleting an item moves it to Trash for 30 days. Permanent deletion
(from Trash, or by the daily server purge after 30 days) removes
the stored chunks and the metadata rows. Copies made by other
users, and anything the storage provider retains after deletion,
are outside this app's control.
