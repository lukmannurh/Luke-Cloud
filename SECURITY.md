# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| Latest deployed release | Yes |
| Older releases | No |

## Reporting a vulnerability

Please report security issues privately through GitHub's private
vulnerability reporting for this repository (Security tab), rather
than opening a public issue. Include steps to reproduce and the
impact you observed. Do not include real user data, tokens, or
passwords in a report.

## Scope notes

- Registration is invite-only; invite codes are one-time, expire
  after 7 days, and are stored only as hashes.
- Storage credentials are server-only environment variables and are
  never present in the browser bundle.
- Each account can reach only its own files and items shared with
  it. Share access needs a random link token, stored only as a
  hash, expiring after 30 days. Pending Google accounts have no
  file access until invite activation.
- Recovery codes are single-use, stored only as hashes,
  rate-limited, and lock after repeated wrong attempts. A password
  reset revokes all existing sessions.
- Files are not end-to-end encrypted; see [PRIVACY.md](PRIVACY.md)
  for the data-handling details.
