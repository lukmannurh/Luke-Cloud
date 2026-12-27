# Security

## Reporting a vulnerability

Please report security issues privately through GitHub's private
vulnerability reporting for this repository (Security tab), rather
than opening a public issue. Include steps to reproduce and the
impact you observed. Do not include real user data, tokens, or
passwords in a report.

## Scope notes

- Registration is invite-only; invite codes are one-time, expire
  after 7 days, and are stored only as hashes.
- Telegram bot tokens are server-only environment variables and are
  never present in the browser bundle.
- File chunks are HMAC-signed by the server and checked against a
  registry before download or deletion.
- Database access is restricted by row-level security to the owner,
  share access needs a random capability token (hash stored,
  30-day expiry); anonymous listing is not possible. Pending
  Google accounts have no data access until invite activation.
- Recovery codes are single-use, stored only as SHA-256 hashes,
  rate-limited, and lock after repeated wrong attempts. A password
  reset revokes all existing sessions.
- Files are plaintext unless encrypted before upload (AES-GCM,
  passphrase never leaves the device); see PRIVACY.md. Reports that
  restate this documented limitation are not vulnerabilities.

## Supported versions

Only the deployed production version is supported.
