# RoaInstall Implementation Plan

**Repository:** https://github.com/Kstcko/RoaInstall  
**Project root:** `C:\xampp\htdocs\โปรแกรมจัดการงาน`  
**Next.js app:** `web/`  
**Database:** TiDB Cloud (MySQL compatible)  
**Status:** Plan finalized — implementation-ready. Source code not yet touched.  
**Plan file:** `.kilo\plans\1796009864059-roainstall-technical-audit.md`

---

## Governing Conditions (10 rules, all mandatory)

| # | Condition | Enforcement |
|---|-----------|-------------|
| 1 | Git Baseline + preserve all Modified/Deleted/Untracked files | Phase 0 records `git status` + `git diff` + untracked list; no existing file overwritten or lost |
| 2 | Inspect Migration History + real Test DB schema before any migration | Phase 1 verifies actual TiDB schema + checks 001 vs 002 redundancy; migrations run only on test DB |
| 3 | No `rejectUnauthorized: false` | TLS must use CA Certificate / TiDB-supported config only |
| 4 | CSRF on all mutating API endpoints + tests for valid/invalid/missing token | Phase 2 + Phase 3 |
| 5 | Permission Matrix tests for Admin/Store/User/Head Technician (allow + deny) | Phase 3 |
| 6 | E2E role-based workflows: Login, Job CRUD, Assign Technician, Change Status, Trash/Restore, Reports, Profile, Staff Management | Phase 4 |
| 7 | No automatic session revocation on login until impact analysis + confirmed requirement | Phase 2 task 2.4 is analysis-only |
| 8 | No unnecessary UI/CSS changes; before/after appearance comparison | Phase 4 + Phase 5 |
| 9 | Never use Production Database for testing or migration | All phases |
| 10 | No commit/push/deploy/apply production migration until verified + explicitly authorized | Phase 5 gate |

---

## Decisions (made now, documented for implementer)

| Decision | Recommendation | Rationale |
|----------|---------------|-----------|
| Test framework | **Vitest** + `@testing-library/react` + `supertest` | Modern, works with Next.js 16/React 19, fast |
| CSRF approach | **Double-submit cookie** (CSRF token cookie + header/body match) | Simple to implement in Next.js Route Handlers without middleware; works with cookie-auth |
| Session fixation | **Analysis only** — do not implement auto-revoke | Cond 7 requires impact analysis + confirmed requirement first |
| Migration on test DB | **Deferred to Phase 1 finding** — inspect schema first, then decide | 001 creates `login_attempts`; 002 also creates it with `IF NOT EXISTS` (possibly redundant) |

---

## Execution Order (Phases 0 → 5)

```
Phase 0: Git Baseline (read-only)
  → Phase 1: Test DB + Schema Inspection (no migration run yet)
  → Phase 2: Security Hardening (TLS w/ CA cert, CSRF, rate-limit, session analysis)
  → Phase 3: Automated Tests (unit + API + permission matrix + CSRF token tests)
  → Phase 4: E2E Role-Based Verification (all pages/forms, before/after UI diff)
  → Phase 5: Git Diff Verification + Pre-Commit Gate
```

**Migration Path is OUT OF SCOPE** — requires separate user authorization after all phases pass.

---

## Phase 0: Git Baseline (Read-Only)

**Goal:** Capture complete pre-work state so no existing change is ever lost.

| # | Task | Command | Verification |
|---|------|---------|--------------|
| 0.1 | Record branch and remote state | `git branch -a`; `git log --oneline -10` | Branch = `integration` |
| 0.2 | Record full git status | `git status --short` | Modified/Deleted/Untracked list saved |
| 0.3 | Record full git diff of Modified files | `git diff` | Diff content saved as baseline |
| 0.4 | Record untracked file inventory | `git ls-files --others --exclude-standard` | New file list saved |
| 0.5 | Confirm `.env.local` absent | `ls .env.local` → not found | No secrets on disk |
| 0.6 | Confirm lint passes | `npm run lint` | Exit code 0 |
| 0.7 | Confirm build passes | `npm run build` | TypeScript clean; 30 routes |

**Success gate:** All 0.x pass; baseline artifacts stored for Phase 5 comparison.

---

## Phase 1: Test Database Provisioning & Schema Inspection (No Migration Yet)

**Goal:** Set up isolated test TiDB database; inspect real schema; verify 001 vs 002 redundancy before any migration decision. Production DB never touched.

| # | Task | Details |
|---|------|---------|
| 1.1 | Provision test TiDB database (separate from production) | Dedicated test DB name/cluster; test `DATABASE_URL` only |
| 1.2 | Inspect actual test DB schema | `SHOW TABLES`; `SHOW CREATE TABLE <table>` for: roles, permissions, role_permissions, users, install_jobs, job_status_logs, auth_sessions, login_attempts, password_reset_tokens, install_job_items, site_updates, user_notifications, audit_logs, install_reports |
| 1.3 | Document tables/columns: exist vs missing vs differ vs migrations 001–008 | Compare against migration SQL files |
| 1.4 | Check 001 vs 002 redundancy | 001 creates `login_attempts`; 002 also creates it with `IF NOT EXISTS`. Document whether 002 is redundant and whether running both is safe. |
| 1.5 | Check migration history tracking table | Look for `schema_migrations` or similar; document if none exists |
| 1.6 | Document TiDB TLS / CA certificate requirements | Obtain CA cert from TiDB dashboard; confirm TiDB-supported TLS config |
| 1.7 | Create `.env.local` for test only | Test `DATABASE_URL`, `AUTH_SECRET` (32+ random bytes), `APP_BASE_URL=http://localhost:3000`, Resend sandbox keys — **never commit** |

**Decision point:** Based on schema inspection, decide whether migrations 001–008 need to be applied to test DB, in what order, and whether 002 is redundant. **No migration is run in this phase.**

**Success gate:** Test DB reachable; schema inventory documented; 001-vs-002 redundancy documented; TLS/CA requirements documented; `.env.local` (test) created.

---

## Phase 2: Security Hardening

**Goal:** Remediate Critical/High security risks. No automatic session revocation without impact analysis.

| # | Task | File(s) | Notes |
|---|------|---------|-------|
| 2.1 | TLS config: use CA certificate (NOT `rejectUnauthorized: false`) | `web/src/lib/db.ts` | Add `ca` from TiDB dashboard; keep `rejectUnauthorized: true` |
| 2.2 | Add CSRF protection to ALL mutating API endpoints | All `src/app/api/*/route.ts` mutating handlers (POST/PATCH/PUT/DELETE) | Double-submit cookie: token cookie + header/body match |
| 2.3 | Harden rate-limit: prevent `x-real-ip` spoofing | `web/src/lib/rate-limit.ts` | Enforce proxy overwrite or use non-spoofable key |
| 2.4 | Session fixation: impact analysis only — do NOT auto-revoke | `web/src/lib/auth.ts` (`createSession`) | Document impact of revoking pre-existing sessions on login; require confirmed requirement before implementing |
| 2.5 | Align photo size limits (client 4MB vs server 3MB) | `InstallReportForm.tsx`, `api/reports/install/route.ts` | Data integrity fix |
| 2.6 | Fix `.toLocaleLowerCase()` → `.toLowerCase()` | `api/jobs/[jobId]/items/route.ts:58` | Locale-dependent dedup fix |

**Success gate:** TLS uses CA cert (no `rejectUnauthorized: false`); CSRF on all mutating endpoints; rate-limit key hardened; session impact analysis documented; photo limits aligned; `.toLowerCase()` fix applied.

---

## Phase 3: Automated Test Suite

**Goal:** Test coverage for API, Authentication, Role Permissions, and CSRF tokens.

| # | Task | Details |
|---|------|---------|
| 3.1 | Add Vitest + supertest to `package.json` devDependencies | Production dependencies unchanged |
| 3.2 | Tests for `/api/auth/login`: success, wrong password, rate lockout | Against test DB |
| 3.3 | Tests for `/api/auth/session`: valid, expired, missing cookie | Against test DB |
| 3.4 | CSRF token tests on mutating endpoints: valid token, invalid token, missing token | All mutating API routes |
| 3.5 | Permission Matrix: Admin, Store, User, Head Technician — ALLOW + DENY cases | `hasPermission`/`requirePermission` for all role×permission combinations |
| 3.6 | Job CRUD API tests: create, view, update, status change, trash/restore | With permission matrix per role |
| 3.7 | Password reset request/confirm flow tests | Against test DB |
| 3.8 | Add `npm test` script | Lint + build + test all pass |
| 3.9 | Run full test suite; all tests pass | Exit code 0 |

**Success gate:** `npm test` passes; CSRF token matrix (valid/invalid/missing) covered; 4-role permission matrix (allow + deny) covered; auth flows covered.

---

## Phase 4: E2E Role-Based Verification (Every Page & Form)

**Goal:** Verify every page and form works against real test DB; compare UI before/after.

| # | Page/Form | Role(s) | Test Scenario |
|---|-----------|---------|---------------|
| 4.1 | `/` (Home) | All | Renders, nav links work |
| 4.2 | `/login` | All | Success → `/install`; failure shows error |
| 4.3 | `/reset-password` | All | Request link; confirm with token |
| 4.4 | `/install` | All | Job list, search, filter, sort, pagination |
| 4.5 | `/install/new` | Admin/Store/User | Create job + equipment items; Assign Technician |
| 4.6 | Job Edit | Admin/Store/User | Edit job fields; change supervisor/assistant |
| 4.7 | Job Status Change | User/Head Technician | Change waiting→progress→done; reauth for done |
| 4.8 | `/trash` | Store | Restore; permanent delete (after 30 days) |
| 4.9 | `/report` | All | Job summary, filters, CSV export, Install Report form, report detail |
| 4.10 | `/profile` | All | Display name/password change; logout |
| 4.11 | `/staff` | Admin | Create user; list; toggle active; change role; send reset link |
| 4.12 | `/staff/permissions` | Admin | Permission matrix UI per role (admin excluded) |
| 4.13 | `/register` | All | Info page renders; links to login |
| 4.14 | `/services` → `/install` | All | Redirect works |
| 4.15 | `/work` → `/install/new` | All | Redirect works |
| 4.16 | UI/CSS before/after comparison | All | Screenshot/diff of key pages vs baseline; confirm no unintended appearance change |

**Success gate:** All E2E scenarios pass per role; UI/CSS appearance unchanged vs baseline; no production DB used.

---

## Phase 5: Git Diff Verification & Pre-Commit Gate

**Goal:** Confirm only intended changes exist before any commit is considered.

| # | Task | Details |
|---|------|---------|
| 5.1 | Run `git status --short` | Compare against Phase 0 baseline |
| 5.2 | Run `git diff` | Review all changes; confirm no existing Modified/Deleted/Untracked file lost |
| 5.3 | Confirm `.env.local` not staged/committed | `.gitignore` covers `.env*` |
| 5.4 | Confirm `npm run lint`, `npm run build`, `npm test` all pass | All green |
| 5.5 | Confirm test DB used only; production DB untouched | No migration applied to production |

**Success gate:** All 5.x pass; baseline files preserved; all checks green; ready for separate authorization.

---

## Migration Path (OUT OF SCOPE — requires explicit user authorization)

Not executed in this plan. If authorized later:
1. Back up production TiDB database.
2. Inspect production schema.
3. Apply migrations 001–008 in order to production (only after backup + review; check 001-vs-002 redundancy first).
4. Run `npm run admin:create` against production.
5. Update production env (never commit `DATABASE_URL`).
6. Re-run smoke tests (read-only).

---

## Remaining Risks (after plan execution)

| Risk | Residual | Mitigation status |
|------|----------|-------------------|
| TLS `rejectUnauthorized: true` without CA | Mitigated in 2.1 | Requires TiDB dashboard CA cert |
| `x-real-ip` spoofing for rate-limit | Mitigated in 2.3 | Requires proxy config or alternative key |
| Session fixation (concurrent sessions) | **NOT mitigated** — analysis only (Cond 7) | Requires explicit requirement confirmation |
| Base64 photos in TiDB (row size limits) | Partially mitigated | Object storage offload is out of scope |
| No migration version tracking table | Unmitigated | Out of scope |
| No cleanup job for expired sessions/tokens | Unmitigated | Out of scope |
| Production database exposure | Mitigated (Cond 9) | Enforced by plan constraints |

---

## Per-Phase Success Verification Summary

| Phase | Verification | Pass Criteria |
|-------|-------------|---------------|
| Phase 0 | `git status`, `git diff`, `git ls-files --others`, `npm run lint`, `npm run build` | Baseline recorded; lint/build clean |
| Phase 1 | Test DB connection; `SHOW CREATE TABLE` output; 001-vs-002 redundancy doc; CA cert doc | Schema documented; migration decision recorded (no migration run) |
| Phase 2 | Code review of TLS/CSRF/rate-limit/session files; CA cert present (no `rejectUnauthorized: false`) | All security fixes applied; session impact analysis documented |
| Phase 3 | `npm test` exit code 0 | CSRF token matrix (valid/invalid/missing); 4-role permission matrix (allow+deny); auth flows covered |
| Phase 4 | E2E test results per role/page; UI before/after diff | All workflows pass; appearance unchanged |
| Phase 5 | `git status`, `git diff` vs baseline; `npm run lint`/`build`/`test` | Baseline files preserved; all green; pre-commit gate passed |

---

**Plan file:** `.kilo\plans\1796009864059-roainstall-technical-audit.md`  
**Mode:** Plan Mode — no source code changes, no implementation, no migration, no commit/push/deploy.