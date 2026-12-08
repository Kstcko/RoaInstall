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
2. Copy `.env.example` to `.env.local` and set database settings, `AUTH_SECRET`, `APP_BASE_URL`, `RESEND_API_KEY`, and a verified `RESEND_FROM_EMAIL`. Keep all credentials in server-only environment variables; never prefix them with `NEXT_PUBLIC_`.
3. Back up and inspect the target database schema, then apply the reviewed migrations in order. A new database uses `migrations/001_initial_schema.sql`; an existing database may need migrations `002_login_attempts.sql` through `013_site_update_reads.sql`. Migrations 004–013 add install-role grants, job equipment rows, announcements, notifications, audit logs, install reports, profile/site settings, nullable supervisors, the Head Technician assignment restriction, larger avatar storage, and per-user announcement read tracking. Do not apply migrations automatically or to production; review the target TiDB schema and rollback plan first.
4. Create the first administrator with `npm run admin:create`.
5. Start the app with `npm run dev`.

`AUTH_SECRET` must contain at least 32 characters in production. Login throttling is shared through the database. Known accounts use their user ID so username and email aliases share one limit; unknown identifiers use the trusted Vercel IP bucket in Vercel production and a shared fallback bucket elsewhere. The app does not rely on arbitrary client-provided IP headers.

Password reset sends a single-use link through Resend. Verify the sender domain with Resend before using a production sender address. Reset tokens are stored only as hashes and expire after 30 minutes. Using a token invalidates it; requesting another link does not invalidate earlier unexpired links.

## Database configuration and compatibility

The application and `npm run admin:create` use `src/lib/database-config.mjs` to validate settings and create a shared-configured `mysql2` pool. The application lazily initializes one pool per server process, with a default limit of 10 connections; set `DATABASE_POOL_SIZE` to change it (1–100). The admin bootstrap process uses the same validated settings and pool options.

Use either:

- `DATABASE_URL` in the existing `mysql://USER:PASSWORD@HOST:PORT/DATABASE` format. TiDB Cloud commonly uses port `4000`; URL credentials must percent-encode reserved characters. The URL’s default port remains `4000` for compatibility.
- All of `DATABASE_HOST`, `DATABASE_USER`, `DATABASE_PASSWORD`, and `DATABASE_NAME`, with optional `DATABASE_PORT` (defaults to `3306`). Use this form for MySQL or MariaDB as well as TiDB.

Do not set the URL and discrete connection fields together. `DATABASE_SSL_MODE` defaults to `verify`, which requires a trusted server certificate; provide a custom CA bundle with `DATABASE_SSL_CA`. `TIDB_CA_CERT` remains supported as a legacy alias. `DATABASE_SSL_MODE=disabled` is available only as an explicit opt-out for isolated local development; never use it for hosted databases. Invalid settings and driver failures produce sanitized internal database error codes, not errors containing credentials. The pool is created only on first database use; this does not connect during configuration validation.

The driver and runtime SQL are MySQL-family specific, not a generic database adapter. The current TiDB setup is the only database target exercised by this project; MySQL and MariaDB have not been integration-tested in this task. SQL uses `?` placeholders, `UTC_TIMESTAMP`, `DATE_ADD`/`DATE_SUB`, `TIMESTAMPDIFF`, `IF`, `INSERT IGNORE`, `ON DUPLICATE KEY UPDATE`, `LIMIT`/`OFFSET`, and MySQL schema features including `ENUM`, `BOOLEAN`, InnoDB, and MySQL collations. In particular, migrations use `utf8mb4_0900_ai_ci`; validate collation availability and SQL behavior against the exact MySQL or MariaDB server version before switching. PostgreSQL and SQLite are not supported.

Run database unit tests with `npm test -- src/lib/db.test.ts`; they mock the pool and never connect to a real database. Never point tests at production or the `roainstall` database.

The role foundation retains `user` as a legacy role code and recognizes `technician` and `intern` in types without renaming or inserting role rows. Admin permission checks include all permission records while normal roles continue to follow `role_permissions`. Individual-user permission overrides are not active yet. A future additive, reviewed migration should add the new role rows and an override table with nullable/absent override meaning “inherit role grant,” explicit allow/deny precedence, an admin override bypass, and no removal of existing permission codes. Existing `user` account conversion must be separately approved after reviewing assignments and grants. Preserve the active-admin locking safeguard. These schema changes remain pending approval; no migration is applied automatically.

## Checks

- `npx tsc --noEmit`
- `npm test`
- `npm run lint`
- `npm run build`

Database migrations are intentionally manual. The application code expects schema from migrations 002–013 for login attempts, password reset, install-role grants, job equipment, announcements, notifications, audit logging, install reports, profile settings, nullable supervisors, assignment permissions, avatar storage, and announcement read tracking. Review the current schema and back up the intended non-production database before requesting approval to apply pending migrations. New roles and individual permission overrides require a separately reviewed migration that has not been created or applied.
