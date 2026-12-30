# Contributing to Luke Cloud

Thanks for your interest. Luke Cloud is a small personal project for a
trusted circle, so changes are reviewed by the owner before they are
merged.

## Issues and questions

Open a GitHub issue with steps to reproduce, the browser and device,
and what you expected. For security issues, use private reporting
instead: see [SECURITY.md](SECURITY.md).

## Before you start on code

- Keep changes focused; one topic per pull request.
- Do not weaken account isolation, invite checks, share-link checks,
  or recovery-code handling.
- User-facing text must exist in both English and Bahasa Indonesia;
  a test checks key parity.
- Test with dummy accounts and dummy files only, and clean them up.

## Building and checking

```bash
npm install
npm run dev
```

Copy `.env.example` to `.env.local` and fill in your own values.
Never commit real secrets, and never give a secret a `VITE_` prefix.

Before opening a pull request:

```bash
npm run build   # type-check and production build
npm test
npm run lint
```

## Pull requests

Describe what changed, why, and how you tested it. Screenshots help
for interface changes, on a phone width as well as desktop.

## License

Contributions are accepted under the [MIT License](LICENSE).
