# RoaInstall

Next.js 16 application for installation job management, using TiDB Cloud through server-side Route Handlers. Next.js serves the original HTML/CSS/JavaScript frontend from `public/`. Root-level Legacy PHP, HTML, CSS, JavaScript, and Kilo plans are archived outside this repository and are not used by the current application.

## Repository and archives

- The repository contains the Next.js application, its `public/` frontend, migrations, scripts, tests, and development documentation.
- Legacy source files are archived at `C:\RoaInstall-External\legacy\`.
- Kilo-specific plans and metadata are archived at `C:\RoaInstall-External\development-tools\kilo\`.
- Repository guidance for GitHub Copilot and other coding agents remains in `AGENTS.md`.
- The external archive is local to this workstation and is not part of the Git repository or Vercel deployment.

## Local development

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and set `DATABASE_URL`, `AUTH_SECRET`, `APP_BASE_URL`, `RESEND_API_KEY`, and a verified `RESEND_FROM_EMAIL`. `SESSION_TTL_HOURS` is optional (defaults to 24); `TIDB_CA_CERT` is optional when a custom TiDB CA bundle is required.
3. Back up and inspect the target database schema, then apply the reviewed migrations in order. A new database uses `migrations/001_initial_schema.sql`; an existing database may need migrations `002_login_attempts.sql` through `013_site_update_reads.sql`. Migrations 004–013 add install-role grants, job equipment rows, announcements, notifications, audit logs, install reports, profile/site settings, nullable supervisors, the Head Technician assignment restriction, larger avatar storage, and per-user announcement read tracking. Do not apply migrations automatically or to production; review the target TiDB schema and rollback plan first.
4. Create the first administrator with `npm run admin:create`.
5. Start the app with `npm run dev`.

`AUTH_SECRET` must contain at least 32 characters in production. Login throttling is shared through the database. Known accounts use their user ID so username and email aliases share one limit; unknown identifiers use the trusted Vercel IP bucket in Vercel production and a shared fallback bucket elsewhere. The app does not rely on arbitrary client-provided IP headers.

Password reset sends a single-use link through Resend. Verify the sender domain with Resend before using a production sender address. Reset tokens are stored only as hashes and expire after 30 minutes. Using a token invalidates it; requesting another link does not invalidate earlier unexpired links.

## Checks

- `npx tsc --noEmit`
- `npm test`
- `npm run lint`
- `npm run build`

Database migrations are intentionally manual. The application code expects schema from migrations 005–013 for equipment, site announcements, notifications, audit logging, install reports, profile settings, nullable supervisors, assignment permissions, avatar storage, and announcement read tracking. Review and apply them to the intended Preview TiDB database before using features that depend on those changes.
