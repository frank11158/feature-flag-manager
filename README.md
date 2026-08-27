# Feature Flag Manager

A TypeScript control plane for managing feature flags and typed service configuration through an environment-first hierarchy.

```text
Environment
└── Service
    └── Config Group
        └── Config
```

The application supports typed configs, deployment overrides, effective-value explanations, production safeguards, and append-only revision history. See [docs/PHILOSOPHY.md](docs/PHILOSOPHY.md) for the design principles and [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the broader engineering plan.

## What it supports

- Development, Staging, and Production environments
- Service and config-group navigation
- Boolean, string, integer, number, and JSON configs
- Search and filtering by type, enabled state, and lifecycle status
- Region and cluster overrides with deterministic precedence
- Evaluation previews that explain the effective value and matched scope
- Optimistic concurrency, production confirmation, and archival instead of deletion
- Append-only revisions with audited forward reverts

## How to run the project

### Prerequisites

- Node.js `>=18.14 <19` or `>=20` (Node.js 20+ LTS recommended)
- npm

`better-sqlite3` is a native dependency. If a prebuilt binary is unavailable, installation may require a C/C++ toolchain and Python.

### Local development

```bash
npm ci
npm run db:migrate
npm run db:seed
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Vite serves the UI and proxies `/api` to Express on port `3001`.

Migration and seed commands are safe to rerun. SQLite data is stored at `data/feature-flags.sqlite` by default. Set `FEATURE_FLAG_DB_PATH` or `DATABASE_PATH` to use another location.

### Production build

```bash
npm ci
npm run db:migrate
npm run db:seed
npm run build
npm start
```

Open [http://localhost:3001](http://localhost:3001). Set `PORT` to use another port.

### Verification

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

Use `npm run test:watch` while developing.

## Architecture

- React 18 and Vite for the browser application
- Express for the JSON API and production static files
- TypeScript shared across client, server, and domain code
- SQLite with `better-sqlite3` and Drizzle schema types
- Zod validation at HTTP boundaries
- Vitest and Supertest for unit, persistence, and API tests

```text
React UI → Express routes → application service → repositories → SQLite
                         ↘ pure evaluation engine
```

The UI always uses the API rather than reading persistence directly. The evaluator is side-effect free, and each mutation writes its audit revision in the same database transaction.

## Configuration model

Every config has a stable path:

```text
{environment}/{service}/{config-group}/{config-key}
```

Its value type is immutable. Writes and stored reads are strictly validated; values such as `false`, `0`, and `""` are treated as explicit values rather than missing data. JSON values must be compatible, acyclic, and no larger than 64 KiB when serialized.

Deployment evaluation uses one precedence rule:

```text
cluster override → region override → environment config
```

Region and cluster are evaluation context, not navigation parents. This avoids duplicating service configuration across deployments. Scope matching is exact; the manager does not infer a cluster's region.

An absent override means inherit. A disabled matched record returns the config's typed off value. Invalid stored data produces a safe disabled response rather than exposing corrupt data.

## Revisions and safety

Every config and override mutation appends a revision containing the actor, action, request ID, scope, version, timestamp, and before/after snapshots. Reverting restores an earlier base-config snapshot as a new revision; it never deletes later history and does not replace current deployment overrides.

Production mutations require confirmation in both the UI and API. Expected versions reject stale writes, and configs are archived instead of permanently deleted.

These safeguards are not authorization. This project has a fixed demo actor and no authentication, RBAC, CSRF protection, or approval workflow. Do not expose it to an untrusted network or store secrets in configs.

## API overview

All responses contain `data` or `error` plus a `requestId`.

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

### Evaluate a deployment

```bash
curl -X POST http://localhost:3001/api/evaluations \
  -H 'Content-Type: application/json' \
  -d '{
    "configId": "env-production-new-checkout-enabled",
    "region": "south-central",
    "cluster": "south-central-a"
  }'
```

The result identifies `CLUSTER_OVERRIDE`, `REGION_OVERRIDE`, or `ENVIRONMENT_CONFIG` and reports the matched scope and revision.

### Read history and revert

```bash
curl 'http://localhost:3001/api/configs/CONFIG_ID/revisions?limit=20'

curl -X POST http://localhost:3001/api/configs/CONFIG_ID/revert \
  -H 'Content-Type: application/json' \
  -H 'X-Confirm-Production: true' \
  -d '{"targetRevision": 1, "expectedVersion": 4}'
```

Revision history is newest-first and supports `beforeRevision` cursor pagination.

## Quality and observability

- Structured logs include request completion, validation failures, mutations, evaluation failures, database failures, and request IDs.
- Tests cover evaluation precedence, strict typing, persistence constraints, transactions, revisions, API validation, concurrency, and production confirmation.
- The UI uses semantic controls, visible labels and errors, keyboard-operable dialogs, focus restoration, and responsive layouts.
- Browser end-to-end and automated accessibility tests remain future work.

## Assumptions

- This is a configuration control plane, not a low-latency runtime data plane.
- One application process and one SQLite database are sufficient for the expected use.
- Environments own independent configs and revision histories; they do not inherit from one another.
- Region and cluster keys are normalized strings, not records in a deployment inventory.
- Config types are immutable; changing type requires a new key or controlled migration.
- Deleting an override means “inherit at this scope.”
- Config data is non-secret.

## Intentional tradeoffs

- **Single deployable application:** Easy to run and review, but the UI and API are not independently deployable.
- **SQLite and a synchronous driver:** Simple constraints and transactions, but unsuitable for distributed or high-throughput workloads.
- **Exact region/cluster overrides:** Predictable and explainable, but no topology discovery, percentage rollouts, or arbitrary targeting rules.
- **Full revision snapshots:** Easy to audit and revert, but larger than storing diffs and not externally immutable.
- **Evaluation API:** Demonstrates deterministic resolution, but is not a cached SDK, streaming provider, or highly available runtime service.
- **Minimal security surface:** Lockfile-pinned dependencies and safe mutation controls are included; authentication, authorization, CI security gates, and network hardening are not.

## Future roadmap

- Add Playwright end-to-end tests and automated accessibility checks.
- Add authentication, environment-scoped RBAC, CSRF protection, and production approval policies.
- Build an OpenFeature-compatible provider with caching, streaming updates, polling fallback, and last-known-good behavior.
- Add percentage rollouts, targeting rules, reusable segments, and scheduled changes.
- Add environment comparison, promotion, bulk rollback, and required change reasons.
- Add formal migration versioning, backup and restore guidance, rate limits, readiness checks, and bounded evaluation telemetry.
