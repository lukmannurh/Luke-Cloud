# Contributing

Thanks for your interest. This is a small personal project, so
changes are reviewed by the owner before they are merged.

## Setup

```bash
npm install
npm run dev
```

Copy `.env.example` to `.env.local` for local development and fill
in your own Supabase project values. Never commit real secrets, and
never give a secret a `VITE_` prefix.

## Before opening a pull request

```bash
npm run build   # type-check and production build
npm test
npm run lint
```

- Keep changes focused; one topic per pull request.
- Do not weaken row-level security, chunk signing, invite checks,
  or recovery-code handling.
- User-facing text must exist in both English and Bahasa Indonesia
  (`src/lib/preferences.tsx`); a test checks key parity.
- Test with dummy accounts and dummy files only, and clean them up.

## Reporting bugs

Open a GitHub issue with steps to reproduce, the browser and device,
and what you expected. For security issues, see SECURITY.md instead.
