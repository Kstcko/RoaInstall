# RoaInstall Web

Next.js application for installation job management. The PHP application in the repository root is a separate application.

## Local development

1. Install dependencies with `npm ci`.
2. Copy `.env.example` to `.env.local` and set `DATABASE_URL`, `AUTH_SECRET`, `APP_BASE_URL`, `RESEND_API_KEY`, and a verified `RESEND_FROM_EMAIL`.
3. Back up and inspect the target database schema, then apply the reviewed migrations in order. A new database uses `migrations/001_initial_schema.sql`; an existing database may need `002_login_attempts.sql`, `003_password_reset_tokens.sql`, `004_install_role_grants.sql`, `005_install_job_items.sql`, `006_updates_and_notifications.sql`, `007_audit_logs.sql`, and `008_install_reports.sql`. Migrations 004–008 add install-role grants, job equipment rows, announcements, notifications, audit logs, and install report records. Do not apply them to production until the target TiDB version/schema and rollback plan are reviewed.
4. Create the first administrator with `npm run admin:create`.
5. Start the app with `npm run dev`.

`AUTH_SECRET` must contain at least 32 characters in production. Login throttling is shared through the database and uses the `x-real-ip` header supplied by the trusted reverse proxy. Configure the proxy to overwrite that header; do not accept a client supplied value in production.

Password reset sends a single-use link through Resend. Verify the sender domain with Resend before using a production sender address. Reset tokens are stored only as hashes, expire after 30 minutes, and are invalidated after use or when another link is requested.

## Checks

- `npm run lint`
- `npm run build`

Database migrations are intentionally manual. The application code now expects tables from migrations 005–008 for equipment, site announcements, notifications, audit logging, and install reports. Review and apply them to the intended TiDB database before deploying code that depends on those features.
