# RoaInstall Project Structure

RoaInstall serves an original HTML/CSS/JavaScript frontend through a Next.js backend, with TiDB Cloud as the database. This document describes the current repository layout and how the pieces fit together.

## Architecture

- **Frontend (actual website):** the nine original HTML pages, their CSS, and their browser JavaScript. The pages served to users live in `public/` and are reached through Next.js `rewrites()` in `next.config.ts`:
  - `/` → `/index.html`
  - `/login` → `/Login.html`
  - `/register` → `/register.html` (Register.html)
  - `/profile` → `/Profile.html`
  - `/report` → `/Report.html`
  - `/reset-password` → `/ResetPassword.html`
  - `/install` and `/services` → `/services.html`
  - `/staff` → `/Staff.html`
  - `/install/new` and `/work` → `/Work.html`
- **API Compatibility Layer:** `public/js/api-compat.js` adapts the original browser code to the Next.js API (adds CSRF headers, same-origin credentials, and maps legacy calls to API routes). It is loaded by every served page.
- **Backend:** Next.js App Router route handlers under `src/app/api/`, plus shared server utilities in `src/lib/`.
- **Database:** TiDB Cloud, accessed through `src/lib/db.ts` using a single `DATABASE_URL`.

## Folder layout

```text
โปรแกรมจัดการงาน/
├── src/
│   ├── app/
│   │   ├── api/                 # Next.js API route handlers (auth, jobs, reports, staff, notifications, site-updates, profile)
│   │   ├── layout.tsx           # Root layout (used by the default not-found page)
│   │   ├── globals.css          # App-wide base styles
│   │   └── legacy-*.css         # Legacy styles imported by the root layout
│   └── lib/                     # db, auth, permissions, csrf, rate-limit, audit, email, request helpers
├── migrations/                  # Ordered SQL migrations (001–009)
├── scripts/                     # Operational scripts (create-admin.mjs)
├── public/                      # Served frontend: 9 HTML pages + css/ + js/ (includes api-compat.js)
├── api/                         # Legacy PHP API (preserved for XAMPP callers)
├── assets/                      # Legacy static assets
├── css/                         # Original legacy CSS (source/reference)
├── data/                        # Legacy runtime data (not committed)
├── js/                          # Original legacy browser JavaScript (source/reference)
├── *.html                       # Original legacy pages (source/reference)
├── docs/PROJECT_STRUCTURE.md    # This document
├── .kilo/plans/                 # Kilo task plans (not source code)
├── next.config.ts               # Next.js config and HTML rewrites
├── package.json                 # Scripts and dependencies
├── tsconfig.json                # TypeScript config
└── .env.example                 # Placeholder env names only; never put secrets here
```

## Conventions

| File type | Location |
| --- | --- |
| API route handler | `src/app/api/<resource>/route.ts` |
| Shared server/client utility | `src/lib/` |
| Shared TypeScript type | `src/types/` or beside its only consumer |
| SQL migration | `migrations/` with the next sequence number |
| Local maintenance script | `scripts/` |
| Served frontend page/asset | `public/` (HTML, `public/css`, `public/js`) |
| Legacy PHP endpoint | `api/` (keep compatibility paths) |
| Legacy HTML/CSS/JS/assets | Keep in their existing root paths |

## Database

- Schema is defined by ordered migrations in `migrations/` (001–009). Migrations are applied manually after reviewing the target TiDB database.
- `site_settings` (key/value store, e.g. `developer_visible_to_admins`) and the `users.avatar` / `users.avatar_style` columns are created by migration 009.
- Runtime code must not create or alter schema; schema changes belong in migrations.

## Safety notes

- `.env`, `.env.local`, database dumps, and runtime files under `data/` are not source files; do not expose or move them into Git.
- Do not apply migrations to Production, and do not commit, push, or deploy without explicit authorization.
- The original HTML frontend must not be converted to JSX or redesigned. Preserve the HTML/CSS/JavaScript behavior and the API Compatibility Layer.