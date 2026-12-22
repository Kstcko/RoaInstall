# RoaInstall Project Structure

RoaInstall is a Next.js application using TiDB Cloud through server-side Route Handlers. The original HTML/CSS/JavaScript frontend served by Next.js lives in `public/`. Legacy sources and Kilo-specific plans are stored outside the repository in the local archive at `C:\RoaInstall-External\`.

## Architecture

- **Frontend (actual website):** the nine original HTML pages, their CSS, and their browser JavaScript. The pages served to users live in `public/` and are reached through Next.js `rewrites()` and `redirects()` in `next.config.ts`:
  - `/` → `/Login.html` (`rewrites()`)
  - `/index.html` → `/login` (temporary `redirects()`)
  - `/login` → `/Login.html`
  - `/register` → `/Register.html`
  - `/profile` → `/Profile.html`
  - `/report` → `/Report.html`
  - `/reset-password` → `/ResetPassword.html`
  - `/install` and `/services` → `/services.html`
  - `/staff` → `/Staff.html`
  - `/install/new` and `/work` → `/Work.html`
- `/install` and `/services` share the legacy `services.html` document; the browser selects the Dashboard or all-jobs view from the current route. Authenticated pages share the permission-filtered navigation shell in `public/js/core/app-shell.js` and `public/css/app-shell.css`.
- **API Compatibility Layer:** `public/js/api-compat.js` adapts the functional browser pages to the Next.js API (adds CSRF headers, same-origin credentials, and maps legacy calls to API routes). The registration page is informational and does not call an API.
- **Backend:** Next.js App Router route handlers under `src/app/api/`, plus shared server utilities in `src/lib/`.
- **Database:** TiDB Cloud by default, accessed through the lazy shared pool in `src/lib/db.ts`. `src/lib/database-config.mjs` validates `DATABASE_URL` or discrete `DATABASE_*` settings and owns the `mysql2` pool options. The same setup is used by the admin bootstrap script.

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
├── scripts/                     # Operational scripts (create-admin.mjs)
├── tests/integration/           # Isolated TiDB integration-test setup and fixtures
├── public/                      # Served frontend: 9 HTML pages + css/ + js/ (includes api-compat.js)
├── data/                        # Local protected data; user data and backups are not source files
├── docs/PROJECT_STRUCTURE.md    # This document
├── AGENTS.md                    # Repository guidance retained for Copilot/agent tooling
├── next.config.ts               # Next.js config and HTML rewrites
├── vitest.integration.config.ts  # Separate Integration Test runner configuration
├── package.json                 # Scripts and dependencies
├── tsconfig.json                # TypeScript config
└── .env.example                 # Placeholder env names only; never put secrets here
```

External archive locations on this workstation:

- Legacy sources: `C:\RoaInstall-External\legacy\`
- Kilo-specific plans and metadata: `C:\RoaInstall-External\development-tools\kilo\`
- The archive is outside Git and is not required by Next.js Runtime, Build, Tests, or Vercel.

## Conventions

| File type | Location |
| --- | --- |
| API route handler | `src/app/api/<resource>/route.ts` |
| Shared server/client utility | `src/lib/` |
| Shared TypeScript type | `src/types/` or beside its only consumer |
| Database schema change | Reviewed SQL executed directly against the intended TiDB database |
| Local maintenance script | `scripts/` |
| Integration tests | `tests/integration/` with `vitest.integration.config.ts`; dedicated Integration variables and target guard required |
| Served frontend page/asset | `public/` (HTML, `public/css`, `public/js`) |
| Shared authenticated navigation/layout | `public/js/core/app-shell.js` and `public/css/app-shell.css` |
| Repository development guidance | `AGENTS.md` |
| Legacy source archive | `C:\RoaInstall-External\legacy\` (not part of the application) |
| Kilo plans archive | `C:\RoaInstall-External\development-tools\kilo\` |

## Database

- The actual TiDB database is the schema source of truth. SQL migration files are not stored in this repository; inspect the target database before making any schema change.
- TLS certificate verification is enabled by default. Configuration is server-only and supports TiDB, MySQL, and MariaDB connection settings; SQL remains MySQL-family specific.
- Current permission data is role-based. The `user` role remains a legacy alias; new role rows and individual-user overrides require a separately approved migration.
- The live TiDB schema includes `site_settings`, `users.avatar` / `users.avatar_style`, and per-user announcement read tracking. Verify these columns and tables directly in the intended TiDB database.
- Runtime code must not create or alter schema. Schema changes are reviewed and executed directly in the intended TiDB database.

## Safety notes

- `.env`, `.env.local`, database dumps, and runtime files under `data/` are not source files; do not expose or move them into Git.
- Do not modify Production schema during Preview work, and do not commit, push, or deploy outside the explicitly authorized Preview branch.
- The HTML frontend in `public/` is part of the current application. Do not convert it to JSX or redesign it; preserve its behavior and the API Compatibility Layer.
- Root Legacy sources and Kilo plans are archived outside the repository and must not be treated as Next.js runtime dependencies.