# Privacy

Luke Cloud is a private, invite-only file storage app.

## What is stored, and where

- **File contents** are stored as documents in private Telegram
  groups, on Telegram's servers. Files are not end-to-end encrypted
  unless you encrypt them before upload (then only ciphertext is stored);
  Telegram can technically access them, as can anyone who controls
  the bots or the groups.
- **File metadata** (file and folder names, sizes, owners, sharing
  state, trash state) is stored in Supabase Postgres.
- **Account data** (username, display name, email where provided,
  password hash, language and theme preferences) is stored in
  Supabase Auth and Postgres. Passwords are stored only as hashes
  by Supabase Auth.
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
the Telegram chunk messages and the metadata rows. Copies made by
other users, and anything Telegram retains on its own servers after
message deletion, are outside this app's control.
