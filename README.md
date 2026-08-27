# Feature Flag Manager

A complete TypeScript control-plane demo for managing feature flags and typed service configuration through an environment-first hierarchy.

```text
Environment
└── Service
    └── Config Group
        └── Config Entries (feature flags and typed configs)
```

The application supports the full workflow from browsing seeded configuration to creating and editing typed entries, applying scoped overrides, explaining effective values, and reviewing append-only revision history. The original product and engineering plan remains in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md), and the prescreen brief is included as `Interview Prescreen Project.doc`.

## Technology and architecture

- React 18 and Vite for the browser application
- Express for the JSON API and production static-file server
- TypeScript shared by the client, API, and domain modules
- SQLite through `better-sqlite3`, with Drizzle ORM schema types
- Zod validation at HTTP boundaries
- Vitest and Supertest for unit, persistence, and API integration tests
- Plain, responsive CSS with no runtime component library

The browser uses the API rather than accessing persistence directly:

```text
React UI → Express routes → application service → repositories → SQLite
                         ↘ pure evaluation engine
```

The evaluator in `src/domain/evaluation.ts` is side-effect free and independent of React, Express, and SQLite. Database mutations and their audit revisions execute in the same SQLite transaction.

React + Vite + Express was chosen instead of the Next.js stack proposed in the original plan. It works with the supported Node versions, keeps the client/server boundary explicit, and produces a single production server without adding framework-specific runtime behavior.

## Prerequisites

- Node.js `>=18.14 <19` or `>=20` (Node.js 20 or newer LTS is recommended)
- npm

`better-sqlite3` is a native dependency. On a platform without a matching prebuilt binary, installation may also require the platform's C/C++ build toolchain and Python.

## Install and run locally

From the repository root:

```bash
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Vite serves the UI on port `3000` and proxies `/api` to the Express development server on port `3001`.

Migration and seed commands are safe to rerun. By default, data is stored at `data/feature-flags.sqlite`. Set `FEATURE_FLAG_DB_PATH` (or `DATABASE_PATH`) to use another SQLite path.

To reset the demo completely, stop the application, remove the local database and its SQLite sidecar files, then rerun migration and seed. Those generated database files are ignored by Git.

## Production build and start

```bash
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm start
```

Open [http://localhost:3001](http://localhost:3001). The start script sets production mode so Express serves the built Vite assets and the API from the same port. Set `PORT` to choose a different port, and run `npm run build` before `npm start`.

## Verification

Run the full local verification suite:

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

For test-driven development, `npm run test:watch` runs Vitest in watch mode.

## Feature tour

The seed creates Development, Staging, and Production environments with Checkout and Notification services, Release Flags, Limits, and Delivery Flags groups, and examples of every supported type. It also includes region and cluster overrides that demonstrate deployment precedence.

The primary workflow is:

1. Select an environment and service, then choose or create a config group.
2. Search configs or filter them by type and enabled state.
3. Inspect configured/effective values, source, owner, version, and update time.
4. Create a Boolean, string, integer, number, or JSON config.
5. Edit its metadata, configured value, off value, enabled state, or archive status.
6. Open config details to add, update, or delete region and cluster overrides.
7. Preview evaluation for an optional region and cluster and inspect the matched scope and resolution reason.
8. Review the append-only timeline or restore a previous base-config snapshot as a new revision.

Archived configs are hidden from the default list rather than deleted. The API can include them with `?status=archived`.

## Configuration and evaluation semantics

Every config owns an immutable value type, enabled state, configured value, off value, and monotonically increasing version. Supported types are:

| Type | Rules |
| --- | --- |
| Boolean | A JSON Boolean; strings such as `"true"` are not coerced |
| String | A string, including an explicit empty string |
| Integer | A finite whole number |
| Number | A finite number |
| JSON | JSON-compatible, acyclic data no larger than 64 KiB when serialized |

Values are validated when written and decoded/validated when read. `false`, `0`, and `""` are explicit values, not missing data. A config's type cannot be changed after creation.

Evaluation selects the most specific matching record:

```text
cluster override → region override → environment-owned config
```

- An absent override means inherit and evaluation continues to the next level.
- An enabled selected record returns its typed value.
- A disabled selected record returns the config's typed off value.
- A cluster override wins over a matching region override.
- Environments never inherit from one another.
- Invalid stored data produces a safe disabled result using a valid off value when possible; raw invalid data is never returned.

Evaluation responses include the config path, enabled state, effective value, type, reason, matched scope, revision, and a safe error detail when applicable. The list view evaluates the environment-owned config; enter scope keys in the detail view to preview overrides.

Region and cluster are evaluation context rather than navigation parents. This lets one environment-owned service config apply across many deployments without duplicating its config groups. A region key might be `south-central`; a cluster key might be `south-central-a`. Matching is exact and intentionally does not infer a cluster's region.

## API

All responses are JSON envelopes containing `data` or `error` plus a `requestId`. The server accepts a valid incoming `X-Request-Id` or generates one and returns it in both the response body and `X-Request-Id` header.

```text
GET    /api/health
GET    /api/environments
GET    /api/environments/:environmentId/services
GET    /api/services/:serviceId/config-groups
POST   /api/services/:serviceId/config-groups
GET    /api/config-groups/:groupId/configs

POST   /api/config-groups/:groupId/configs
GET    /api/configs/:configId
PATCH  /api/configs/:configId
GET    /api/configs/:configId/revisions
POST   /api/configs/:configId/revert

PUT    /api/configs/:configId/overrides
DELETE /api/configs/:configId/overrides/:overrideId

POST   /api/evaluations
```

Config listing supports `q`, `type`, `enabled=true|false`, and `status=active|archived`. Revision listing supports `limit` and `beforeRevision` cursor pagination.

Mutations reject unknown or incorrectly typed fields and return field-level validation errors. Config updates and override mutations require expected version values; stale versions and duplicate keys return `409`. Missing resources return `404`, oversized request bodies return `413`, and database details are not exposed to clients.

### Evaluate for a deployment

```bash
curl -X POST http://localhost:3001/api/evaluations \
  -H 'Content-Type: application/json' \
  -d '{
    "configId": "env-production-new-checkout-enabled",
    "region": "south-central",
    "cluster": "south-central-a"
  }'
```

The result reports `CLUSTER_OVERRIDE`, `REGION_OVERRIDE`, or `ENVIRONMENT_CONFIG` so the caller can explain which deployment scope supplied the value.

### Read revision history

```bash
curl 'http://localhost:3001/api/configs/env-production-new-checkout-enabled/revisions?limit=20'
```

The response contains newest-first `revisions` plus `nextBeforeRevision`. Pass that cursor as `beforeRevision` to read the next page. Each revision includes its action, version, path, actor, request ID, scope, timestamp, and before/after snapshots.

### Revert a config

```bash
curl -X POST http://localhost:3001/api/configs/env-production-new-checkout-enabled/revert \
  -H 'Content-Type: application/json' \
  -H 'X-Confirm-Production: true' \
  -d '{
    "targetRevision": 1,
    "expectedVersion": 4
  }'
```

Revert restores the target revision's base-config fields—name, description, enablement, configured/off values, owner, tags, and lifecycle status—but leaves current region and cluster overrides unchanged. It creates a new `CONFIG_REVERTED` revision instead of deleting later history. `expectedVersion` prevents reverting over a concurrent change, and production requires the confirmation header.

## Production safeguards

Production has a persistent warning in the UI. Every production mutation requires an explicit confirmation checkbox, and the API independently requires `X-Confirm-Production: true`. Optimistic concurrency prevents an editor from silently overwriting a newer config or override version. Configs are archived rather than permanently deleted.

These safeguards reduce accidental changes but are not authorization. The application is a local demonstration with one fixed audit actor (`demo-user`), no authentication, no RBAC, no CSRF protection, and no approval workflow. Do not expose it to an untrusted network or store credentials, tokens, personal data, or other secrets in configs.

## Accessibility

The UI uses semantic headings, navigation, forms, tables, lists, buttons, and native modal dialogs. Inputs have visible labels and associated validation messages; status is expressed in text as well as color; focus styles remain visible; dialogs restore focus; failed validation moves focus to the first invalid field; and save/evaluation outcomes use live regions. Loading, empty, and error states are explicit and retryable. The primary workflow is keyboard-operable.

On smaller screens, navigation and forms reflow while the wide data table remains available through a contained horizontal scroller. Automated browser accessibility scanning is not included, so a keyboard and screen-reader smoke test remains part of release verification.

## Observability and audit history

The server writes structured JSON logs for request completion, validation rejection, config and override mutations, evaluation failure, database failure, and startup. Completion logs include method, path, status, duration, and request ID. Evaluation context attributes are intentionally not logged to avoid leaking deployment identifiers or creating unbounded telemetry dimensions.

Every create, edit, enable, disable, archive, revert, override upsert, and override deletion appends a revision in the same database transaction as the mutation. Revisions capture the fixed demo actor, action, time, scope, before/after state, version, and request ID.

## Test strategy

The Vitest suite covers:

- Pure evaluation precedence, inheritance, disabled behavior, falsy values, type mismatch, and safe failure behavior
- Strict validation for all five types, finite numbers, whole integers, JSON structure, cycles, and the 64 KiB limit
- SQLite schema constraints, uniqueness, serialization, transactions, monotonically increasing versions, and append-only revisions
- API hierarchy and filters, response/request IDs, every value type, duplicate and invalid input, production confirmation, optimistic concurrency, override ownership/precedence/deletion, safe error envelopes, and corrupt stored data

UI behavior is currently verified with typechecking, linting, production builds, and manual browser smoke checks. End-to-end browser tests are a known next step.

## Assumptions

- This is a control-plane demonstration, not a low-latency production evaluation data plane.
- One local process and one SQLite database are sufficient for the expected use.
- A single documented operator is sufficient; region and cluster scopes are normalized deployment keys rather than records in a deployment inventory.
- Environments own independent config records and revision histories.
- Config value types are immutable; a type change should use a new key or a controlled migration.
- Override deletion represents “inherit” at that scope.
- Config data is non-secret.

## Intentional tradeoffs and known constraints

- **Single deployable application:** React and Express share domain types and one production origin, which is simple to run and review; the UI and API are not independently deployable here.
- **SQLite:** Provides persistence, constraints, WAL mode, and real transactions with minimal setup; it is not a distributed or multi-region store.
- **Synchronous database driver:** `better-sqlite3` keeps transaction behavior straightforward for a small local service, but long operations would block the Node.js process.
- **Explicit overrides:** Exact region/cluster keys are easy to explain and test; labels, topology discovery, percentage rollouts, and arbitrary targeting rules are deliberately deferred.
- **Snapshot revisions:** Complete before/after state is easy to inspect but uses more storage than diffs and is not an externally immutable audit system.
- **Evaluation preview:** Demonstrates deterministic resolution but is not a cached SDK, OpenFeature provider, or highly available runtime endpoint.
- **No automated dependency/security gate:** Dependencies are lockfile-pinned, but this submission does not include CI, automated `npm audit`, dependency updates, authentication, or network hardening. A production deployment would add those controls and threat-model the API first.

## If there were another day

- Add Playwright end-to-end tests and automated accessibility checks.
- Add authentication, environment-scoped RBAC, CSRF protection, and production approval policies.
- Add deterministic percentage rollouts, targeting rules, reusable segments, and scheduled changes.
- Implement typed environment comparison, promotion, and bulk rollback.
- Add a required change reason or ticket reference and external immutable audit export.
- Build an OpenFeature-compatible provider with cached snapshots, streaming updates, polling fallback, and last-known-good behavior.
- Add bounded evaluation metrics and tracing without leaking sensitive context.
- Add formal schema migration versioning, backup/restore guidance, rate limits, and operational health/readiness checks.
