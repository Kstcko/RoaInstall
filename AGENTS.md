<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## RoaInstall architecture (confirmed)

- Original HTML/CSS/JavaScript is the actual frontend. The nine original pages (`index.html`, `Login.html`, `Register.html`, `Profile.html`, `Report.html`, `ResetPassword.html`, `services.html`, `Staff.html`, `Work.html`) are served from `public/` through Next.js `rewrites()` in `next.config.ts` (for example `/` → `/index.html`, `/login` → `/Login.html`).
- Root-level `*.html`, `api/`, `assets/`, `css/`, `data/`, and `js/` are the preserved original XAMPP source/reference files. Keep these paths stable; their relative URLs and PHP integrations may depend on them.
- Next.js is the backend: API Routes under `src/app/api/`, routing infrastructure, and application logic. TiDB Cloud is the database.
- Do not convert the original HTML frontend into JSX or redesign any page.

## RoaInstall project organization

- The repository root currently contains both the Next.js application and the legacy XAMPP application. Do not move either application or rename shared legacy paths without checking Git status, references, deployment configuration, and Apache behavior first.
- Put App Router route handlers under `src/app/api/`; shared server/client utilities under `src/lib/`; shared types under `src/types/` when needed.
- Keep SQL migrations only in `migrations/` and operational scripts only in `scripts/`.
- Keep Next.js, TypeScript, React, CSS, mysql2, and TiDB. Do not introduce a new framework, styling system, dependency, or duplicate implementation without a concrete need.
- Before adding a file, check whether an existing component, API, utility, or stylesheet already serves that purpose. Avoid duplicate files and one-off files at the repository root.
- Preserve all staged, modified, and untracked work. Never use reset, clean, restore, or checkout to discard it.
- When a change alters the project layout, update `docs/PROJECT_STRUCTURE.md`. In the final report, list created, modified, moved, and removed files by path; if none were moved or removed, say so.
