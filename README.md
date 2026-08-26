# Feature Flag Manager

A small TypeScript application for managing feature flags and typed service configuration through an environment-first hierarchy.

> **Project status:** Planning is complete; application scaffolding and implementation are the next step. The commands below describe the intended developer workflow and will be finalized when the code is added.

## Product model

```text
Environment
└── Service
    └── Config Group
        └── Config Entries (feature flags and typed configs)
```

Example config path:

```text
production/checkout-service/release-flags/new-checkout-enabled
```

The first iteration focuses on a complete workflow: navigate the hierarchy, create a typed config, enable or disable it, apply an optional scoped override, preview its effective value, and inspect its revision history.

See [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) for the detailed product and engineering plan.

## Planned features

- Environment-first navigation
- Services and named config groups
- Boolean, string, integer, number, and JSON values
- Enable, disable, and inherit semantics
- Team and tenant overrides
- Deterministic resolution with an explanation of the matched scope
- Version and audit history
- Structured diagnostic logging with request IDs
- Accessible forms and keyboard navigation
- Seeded demonstration data

## Proposed technology

- TypeScript
- Next.js and React
- SQLite with Drizzle ORM
- Zod validation
- Vitest
- Tailwind CSS or CSS modules

The application will use one TypeScript codebase for the user interface, API, and domain logic. The evaluation engine will remain a pure module so its precedence and type behavior can be tested independently.

## Intended local setup

Prerequisites:

- A current Node.js LTS release
- npm

Once the application has been scaffolded:

```bash
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

Open `http://localhost:3000`.

Planned verification commands:

```bash
npm test
npm run lint
npm run build
```

These commands are design targets, not yet implemented scripts.

## Configuration semantics

Each config has:

- A fixed value type
- An enabled state
- A configured value
- An off value
- A monotonically increasing version

Planned override precedence is:

```text
tenant override
        ↓
team override
        ↓
config value in the selected environment
        ↓
off value when disabled
```

An absent override means inherit. Values such as `false`, `0`, and `""` remain valid explicit values.

Environments do not silently inherit from one another. Development, staging, and production each own their configuration and revision history. A later promotion workflow can explicitly compare and copy revisions between environments.

## Planned API surface

```text
GET    /api/environments
GET    /api/environments/:environmentId/services
GET    /api/services/:serviceId/config-groups
GET    /api/config-groups/:groupId/configs

POST   /api/config-groups/:groupId/configs
GET    /api/configs/:configId
PATCH  /api/configs/:configId
GET    /api/configs/:configId/revisions

PUT    /api/configs/:configId/overrides
DELETE /api/configs/:configId/overrides/:overrideId

POST   /api/evaluations
```

Every mutation will be validated at the API boundary. Config changes and their audit revisions will be written in the same database transaction.

## Initial assumptions

- This is a control-plane demonstration, not a production data plane.
- A single demo operator is sufficient for the first iteration.
- Authentication and RBAC are intentionally out of scope.
- SQLite is appropriate for a local, single-process prescreen application.
- Team and tenant identifiers are seeded or entered as simple keys.
- Config value types cannot be changed after creation.
- Config values must not contain credentials or other secrets.
- Production receives a stronger warning and confirmation treatment.

## Intentional tradeoffs

- **Single application:** Easier to run and review than separate frontend and backend services.
- **SQLite:** Provides real persistence and transactions without deployment overhead, but it is not the final distributed control-plane store.
- **Explicit overrides:** Easy to explain and test; arbitrary rules and percentage rollouts are deferred.
- **Evaluation preview:** Demonstrates resolution behavior without claiming to provide a production SDK.
- **Snapshot revisions:** Before/after state is straightforward to inspect; storage optimization and external immutable audit retention are future concerns.

## If there were another day

- Add deterministic percentage rollouts and reusable targeting segments.
- Add authentication, environment-scoped RBAC, and production approvals.
- Implement typed environment comparison and promotion.
- Add optimistic-concurrency conflict handling throughout the UI.
- Provide rollback from a prior revision.
- Build an OpenFeature-compatible provider and cached runtime API.
- Add streaming updates with polling and last-known-good fallbacks.
- Export bounded evaluation metrics without leaking sensitive context.
- Add integration and browser-level accessibility tests.

## Prescreen source

The original exercise is included as `Interview Prescreen Project.doc`. It requests a TypeScript implementation and prioritizes thoughtful UX, API design, accessibility, maintainability, validation, observability, documentation, and explicit engineering tradeoffs.
