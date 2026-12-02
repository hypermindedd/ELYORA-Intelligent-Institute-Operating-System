# Institute pilot workspace

This app serves the first directive workflow for teachers and students. The public campus preview continues to use its existing entry point.

## Configure an authorized test environment

1. Install the pinned dependencies with `npm ci`. Provision the database using [the service role instructions](../../db/access/README.md). The server login inherits only `ei_scope_api`.
2. In the Institute's Clerk test instance, enable Organizations and use v2 session tokens. Register the pilot site's origin in Clerk. Configure the Clerk publishable key and JWT verification public key, and provide the assigned test identities. Use the Clerk user IDs as Institute membership actor IDs.
3. Provision each institution, membership and teacher–student assignment through the existing governance path. The identity adapter maps a verified active Clerk organization to a database tenant and derives role from the current Institute membership.
4. Configure the authorized exercise catalog. Each record supplies `id`, `label`, `labelFa`, `programId`, `programVersion`, `targetLanguageCode`, `localeVariant`, `instructionLocale`, `topicId`, `activityType` and `maxMinutes`. Available exercises are a pilot-wide allowlist. Use the same approved set across the enrolled pilot institutions.
5. Start with `npm run pilot`. The app binds to loopback. For shared staging, serve that port through your HTTPS reverse proxy and use the exact public origin as the configured authorized party.

| Environment variable | Value |
|---|---|
| `CLERK_PUBLISHABLE_KEY` | Publishable key for the authorized instance |
| `CLERK_JWT_KEY` | Clerk JWT verification public key in PEM |
| `EI_PILOT_ORIGIN` | Full pilot web origin, including the port when applicable |
| `EI_CLERK_ORGANIZATIONS` | JSON mapping of Clerk organization IDs to Institute tenant IDs |
| `EI_SCOPE_DATABASE_URL` | Server-side DSN for the limited runtime database login |
| `EI_PILOT_EXERCISES_PATH` | Local path to the authorized catalog JSON file |
| `PORT` | Loopback port, defaults to 4174 |

In teacher view, create a draft and explicitly approve it. The student view shows approved directives inside their timebox. Reloading after revocation or loss of the assignment refreshes the authorized view. The installed browser fixture uses synthetic signed identities and covers the real application and database request path. Clerk-hosted login and the production proxy require an exercise against the authorized environment.

[HTTP contract](../../contracts/openapi/scope-workspace.v1.json) · [Decision and rollback](../../docs/adr/ADR-EI-015.md)
