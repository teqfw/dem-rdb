# Issue 7: better-sqlite3 support

## Analysis and plan

The adapter accepted only `sqlite3` and passed the Knex client name to SQLite
type checks. Supporting `better-sqlite3` requires the same SQLite dialect across
model validation, schema creation, value projection and history initialization.

1. Declare the supported clients and verification expectations in the context.
2. Recognize the new client and use the shared SQLite dialect in the adapter.
3. Exercise both real drivers and retain the single-connection constraint.
4. Document driver installation and configuration for consumers.

## Verification checklist

- [x] `npm test`: 56 passed, including both clients' history initialization and
  reopen, core values and selections, vector storage and reopen, and pool limit.
- [x] `npm run typecheck` passed.
- [x] `teqfw-esm-validator` base and type-regular profiles passed for Adapter.
- [x] `adsm-ctx validate .` passed with no errors or warnings.
- [x] Consumer guidance identifies the driver and Knex client, with no production
  dependency on either SQLite driver.
- [ ] `npm run verify`: MariaDB settings and a disposable database were absent;
  MariaDB integration was not run. PostgreSQL integration was not in scope.

The initial test run lacked the sqlite3 native binding because npm blocked its
install script. A local `node-gyp rebuild` restored the test prerequisite and the
subsequent suite passed. npm reported one high-severity audit finding during
installation; dependency remediation is outside this issue.
