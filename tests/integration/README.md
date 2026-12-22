# Integration Test Infrastructure

Integration tests are separate from Unit Tests. The Integration Vitest config
includes a read-only preflight, a read-only database-isolation canary, and a
functional API smoke test. The functional smoke test writes User, Session, SO,
S/N, and Progress fixtures to the verified Integration database and invokes
Logout to revoke its fixture Session. Cleanup deletes only records whose
successful creation was confirmed by the current IntegrationTestDataRegistry.
Therefore, `npm run test:integration` is not read-only and writes data to the
Integration database.

## Database target and credentials

The Integration runner uses only the dedicated `INTEGRATION_DATABASE_*`
variables below. It never falls back to `DATABASE_URL` or the normal
`DATABASE_*` variables.

The Integration Vitest config reads `.env.local` before global setup and
copies only the allowlisted `INTEGRATION_DATABASE_*` and
`INTEGRATION_TEST_LOCK_PATH` keys into `process.env`. Existing process
environment values take precedence. Missing or unreadable `.env.local` stops
the runner with a sanitized error. The default `npm test` configuration does
not import or invoke this Integration loader.

The Integration setup also replaces `@/lib/db` within the Integration Vitest
environment. `getDatabase()` delegates only to
`getVerifiedIntegrationDatabase()` and fails closed until that Pool passes its
target and TLS checks; it never falls back to process `DATABASE_*` values.
The default Unit Test configuration does not load this Integration-only mock.
`database-isolation.integration.ts` is a read-only canary for API Route and
shared Auth usage, including the unavailable-Pool failure path.

Choose exactly one connection form:

- URL form: `INTEGRATION_DATABASE_URL`
- Discrete form: `INTEGRATION_DATABASE_HOST`, `INTEGRATION_DATABASE_PORT`,
  `INTEGRATION_DATABASE_USER`, `INTEGRATION_DATABASE_PASSWORD`, and
  `INTEGRATION_DATABASE_NAME`

Both forms require `INTEGRATION_DATABASE_SSL_MODE=verify`. The optional TLS
and pool settings are `INTEGRATION_DATABASE_SSL_CA` and
`INTEGRATION_DATABASE_POOL_SIZE`. The URL must name
`roainstall_integration`; the discrete form must set
`INTEGRATION_DATABASE_NAME=roainstall_integration`.

Use a database account provisioned specifically for the Integration database
with no Production access. The code can isolate which environment-variable
names it reads, but cannot prove that a credential copied into an Integration
variable is not also a Production credential.

Before any Test body runs, the runner validates the configuration without
creating a Pool, creates the Pool only after the configured database and TLS
mode pass, then executes only `SELECT DATABASE()` to verify the actual target.
If validation fails, it does not create a Pool. If connection verification
fails or returns another database, it closes the Pool and aborts the suite.
The verified Pool is closed after the suite.

## Test-data ownership and cleanup

Set `INTEGRATION_TEST_LOCK_PATH` to an absolute lock-file path shared by every
Integration Test process that could use this database. The runner acquires
that file exclusively before any Database Pool is opened. An existing or
malformed lock is never removed automatically; verify its owner is no longer
running before an operator removes a stale lock. For multiple hosts, the path
must be on a filesystem that provides exclusive file creation across those
hosts; otherwise do not run the suite concurrently.

Create records with `IntegrationTestDataRegistry.insert(table, values)`.
The registry chooses the UUID primary key, limits the table and validates
column identifiers, persists a `planned` record before the parameterized
INSERT, and marks it `created` only after the same call reports exactly one
inserted row. It does not accept a caller-supplied result as ownership proof.
Use `nextFixtureKey` for unique labels. The registry stores only run metadata
and IDs in `data/.integration-test-runs/`; it does not store credentials or
insert values. That directory is ignored by Git.

Active cleanup is limited to IDs whose successful INSERTs were confirmed by
the current in-memory registry. Before deleting, it reads Foreign Key edges
from `INFORMATION_SCHEMA.KEY_COLUMN_USAGE` for the verified Integration
database and computes child-before-parent order. If metadata is unavailable,
invalid, cyclic, or includes unsupported self-references, cleanup stops before
deleting anything. Deletes use an allowlisted table and exact `id=?` only.
There is no table-wide cleanup.

The planned manifest makes an interrupted Insert visible. If a Process stops
while an entry is `planned`, or while cleanup is in progress, that entry is
reported as requiring manual review and is never deleted by stale-run
recovery. `findStaleIntegrationRuns` only reads manifests; stale cleanup is
not automatic and there is no API that deletes stale-run records. If ownership
cannot be independently confirmed, leave the Database row untouched.

Each manifest write is serialized and uses a unique temporary file. The
exclusive run lock rejects a second process using the same lock path, and
registry-generated primary keys and fixture keys are unique within each run.

## Deferred test scope

Do not add tests for SO Number Sequence, Global Rate Limit,
Concurrent Assignment/Suspend/Demote, or real-database Transaction/Rollback
in this phase. They require separate isolation and safety review.
