# Feature Flag Manager Implementation Plan

> **Project status:** The MVP described here is implemented. This document is preserved as the original planning artifact; the finished application uses React + Vite + Express rather than the initially proposed Next.js stack. The shipped targeting model now uses deployment overrides (`cluster → region → environment`) instead of the original customer-oriented tenant/team example, and supports audited base-config reverts. See the repository README for the authoritative setup, feature, API, and verification instructions.

## 1. Purpose

Build a small, maintainable feature flag and typed configuration manager for the prescreen project. The first iteration should demonstrate thoughtful product design, deterministic configuration resolution, validation, accessibility, observability, and clear engineering tradeoffs without attempting to reproduce a commercial feature-management platform.

The prescreen brief limits purpose-built work to approximately 60 minutes, so the implementation is organized around one complete vertical slice and a documented production roadmap.

## 2. Product goals

The initial application should let an operator:

1. Select an environment.
2. Select a service in that environment.
3. Select a config group belonging to the service.
4. Browse and search its configs and feature flags.
5. Create a typed config.
6. Enable, disable, or update that config.
7. Preview the effective result and understand why it resolved that way.
8. Review the change history and audit details.

The most important product characteristic is explainability. A user should be able to distinguish a configured value from an effective value and identify the scope and revision that produced the result.

## 3. Domain hierarchy

Environment is the top-level navigation and ownership boundary.

```text
Environment
└── Service
    └── Config Group
        └── Config Entries
            ├── feature flag
            ├── typed configuration
            └── operational setting
```

Example:

```text
Production
├── checkout-service
│   ├── release-flags
│   │   ├── new-checkout-enabled = true
│   │   └── checkout-layout = "compact"
│   └── limits
│       ├── max-cart-items = 100
│       └── request-timeout-ms = 3000
└── notification-service
    └── delivery-flags
        ├── sms-enabled = false
        └── email-provider = "sendgrid"
```

### Terminology

- **Environment:** A deployment context such as development, staging, or production.
- **Service:** A software service that consumes configuration.
- **Config group:** A named namespace that organizes related configs. This is the UI term for the proposed "config name" level.
- **Config:** A typed leaf-level value. A Boolean config can act as a conventional feature flag; other types support operational configuration and variants.
- **Override:** An optional value at a more specific evaluation scope. Overrides are modeled separately from the navigation hierarchy.
- **Effective value:** The final value returned after applying enablement and override precedence.

Every config has a stable, fully qualified path:

```text
{environment}/{service}/{config-group}/{config-key}
```

For example:

```text
production/checkout-service/release-flags/new-checkout-enabled
```

The path should appear in config details, API responses, audit events, structured logs, and evaluation results.

## 4. Scope

### MVP requirements

- Environment-first navigation
- Service and config-group selection
- Searchable config list
- Config creation
- Enable and disable controls
- Boolean, string, integer, number, and JSON values
- Typed editing and server-side validation
- Configured and effective value display
- Optional team and tenant overrides
- Deterministic override precedence
- Evaluation preview with resolution details
- Version number and revision timeline
- Append-only audit events for mutations
- Request IDs and structured diagnostic logs
- Seed data that demonstrates inheritance and overrides
- Accessible forms, dialogs, navigation, and status indicators
- Unit tests for the evaluation engine
- README with setup, assumptions, tradeoffs, and future work

### Explicitly deferred

- Authentication and role-based access control
- Production approval workflows
- Percentage rollouts
- Arbitrary targeting rules and reusable segments
- Scheduled changes
- Client SDKs and an OpenFeature provider
- Streaming configuration updates
- Webhooks and notifications
- Multi-region storage and replication
- Bulk operations
- Complete rollback and promotion workflows

Deferring these features is intentional. A correct, understandable vertical slice is more valuable for the prescreen than several incomplete platform capabilities.

## 5. Configuration semantics

### Supported value types

| Type | Example | Validation |
| --- | --- | --- |
| Boolean | `true` | Must be a Boolean; no string coercion |
| String | `"compact"` | Must be a string |
| Integer | `100` | Must be a finite whole number |
| Number | `0.25` | Must be a finite number |
| JSON | `{"theme":"dark"}` | Must be valid JSON with documented size limits |

The value type is immutable after creation. Changing a type can invalidate stored values and overrides, so a production system should use a new key or a controlled migration instead.

Each config contains:

- An enabled state
- A typed configured value
- A typed off value
- An immutable value type

If a resolved configuration is disabled, evaluation returns the off value.

### Override precedence

The initial resolution order is:

```text
tenant override
        ↓
team override
        ↓
config value in the selected environment
        ↓
off value when the resolved configuration is disabled
```

Each override supports three conceptual states:

- **Inherit:** No value at this scope; continue to the next level.
- **Enabled:** Stop at this scope and return its typed value.
- **Disabled:** Stop at this scope and return the config's off value.

The absence of an override means inherit. False, zero, and an empty string are valid values and must never be mistaken for absence.

### Cross-environment behavior

Environments do not silently inherit values from one another. Matching keys can exist in development, staging, and production, but each environment owns its own record and revision history.

This avoids accidentally allowing a development value to become a production fallback. A later promotion workflow can explicitly compare and copy revisions between environments.

### Evaluation response

The evaluator should return details rather than only a raw value:

```json
{
  "configKey": "checkout-layout",
  "enabled": true,
  "value": "compact",
  "type": "string",
  "reason": "TENANT_OVERRIDE",
  "matchedScope": {
    "environment": "production",
    "service": "checkout-service",
    "configGroup": "release-flags",
    "tenant": "acme"
  },
  "revision": 7
}
```

Suggested resolution reasons:

- `TENANT_OVERRIDE`
- `TEAM_OVERRIDE`
- `ENVIRONMENT_CONFIG`
- `DISABLED`
- `CONFIG_NOT_FOUND`
- `TYPE_MISMATCH`
- `EVALUATION_ERROR`

## 6. User experience

### Main page

Use cascading navigation:

```text
[Environment] → [Service] → [Config Group] → Config list
```

The page should contain:

- A prominent environment selector
- A production warning treatment
- A service sidebar or selector
- A config-group selector
- Search and type/status filters
- A create-config action
- A config table or compact card list
- Clear empty, loading, and error states

Each config row should show:

- Key and description
- Data type
- Enabled state
- Effective value
- Effective source
- Owner team
- Version
- Last modified time

### Config detail panel

- Fully qualified path
- Description, tags, and owner
- Type, configured value, and off value
- Enablement control
- Team and tenant overrides
- Effective-value preview
- Resolution explanation
- Revision and audit timeline

### Config creation

- Display name
- Machine-readable key, generated but editable
- Description
- Type
- Off value
- Initial enabled state
- Initial value
- Owner team
- Optional tags

### Accessibility

- Use semantic headings, forms, tables, and buttons.
- Provide a visible label and error association for every input.
- Keep dialogs and menus keyboard-accessible.
- Provide visible focus indicators.
- Express status in text, not only color.
- Do not use a switch whose meaning depends only on position.
- Announce successful saves and validation failures appropriately.

## 7. Technical architecture

### Proposed stack

- Next.js with the App Router
- React and TypeScript
- SQLite
- Drizzle ORM
- Zod validation
- Vitest
- Tailwind CSS or restrained CSS modules
- A small structured JSON logging utility

### Component boundaries

```text
Browser UI
   ↓
Next.js route handlers / server actions
   ↓
Application services
   ├── config service
   ├── evaluation service
   └── audit service
   ↓
Repository layer
   ↓
SQLite
```

The evaluator should be a pure TypeScript domain function. It must not depend on React, HTTP request objects, or database calls. The application service loads the required records and supplies them to the evaluator.

Suggested source organization:

```text
src/
├── app/
│   ├── api/
│   └── page.tsx
├── components/
├── domain/
│   ├── config.ts
│   ├── evaluation.ts
│   └── value-validation.ts
├── server/
│   ├── db/
│   ├── repositories/
│   ├── services/
│   └── logging/
└── test/
```

## 8. Data model

### `environments`

- `id`
- `key`
- `name`
- `kind`: `development | staging | production | custom`
- `sortOrder`
- `createdAt`

### `services`

- `id`
- `environmentId`
- `key`
- `name`
- `description`
- `ownerTeam`
- `createdAt`

Unique constraint: `(environmentId, key)`.

### `config_groups`

- `id`
- `serviceId`
- `key`
- `name`
- `description`
- `createdAt`

Unique constraint: `(serviceId, key)`.

### `configs`

- `id`
- `configGroupId`
- `key`
- `name`
- `description`
- `valueType`: `boolean | string | integer | number | json`
- `enabled`
- `valueJson`
- `offValueJson`
- `ownerTeam`
- `tagsJson`
- `status`: `active | archived`
- `version`
- `createdAt`
- `updatedAt`

Unique constraint: `(configGroupId, key)`.

Values are stored in a consistent serialized representation and decoded through the declared value type. Reads and writes must both validate the stored value.

### `config_overrides`

- `id`
- `configId`
- `scopeType`: `team | tenant`
- `scopeKey`
- `enabled`
- `valueJson`
- `version`
- `createdAt`
- `updatedAt`

Unique constraint: `(configId, scopeType, scopeKey)`.

### `config_revisions`

- `id`
- `configId`
- `revision`
- `action`
- `actor`
- `scopeJson`
- `beforeJson`
- `afterJson`
- `requestId`
- `createdAt`

For the unauthenticated MVP, `actor` can be a documented constant such as `demo-user`.

Every mutation should update the config and append its revision in one database transaction.

## 9. API design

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

Future API:

```text
POST /api/configs/:configId/promotions
```

API conventions:

- Validate every mutation at the HTTP boundary.
- Return field-level validation errors.
- Return `404` for missing resources.
- Return `409` for duplicate keys and stale versions.
- Use optimistic concurrency through the version field.
- Attach a request ID to the response, logs, and revisions.
- Never silently coerce input types.
- Avoid returning raw database errors to the client.

## 10. Evaluation engine

Proposed pure function:

```ts
evaluateConfig({
  definition,
  teamOverride,
  tenantOverride,
}): EvaluationDetails
```

Algorithm:

1. Confirm the requested config exists in the selected hierarchy.
2. Validate the tenant and team context.
3. Select a tenant override if present.
4. Otherwise select a team override if present.
5. Otherwise select the environment-owned config.
6. Return the off value when the selected record is disabled.
7. Validate the resolved value against the declared type.
8. Return the value, state, reason, matched scope, and revision.
9. Return a safe error result if stored data is invalid.

Evaluation failures should not throw unhandled errors or return an unvalidated value.

## 11. Observability and version history

### Management audit

Record every create, update, enable, disable, override, and override deletion with:

- Actor
- Action
- Timestamp
- Config path and scope
- Before and after values
- Revision
- Request ID

### Structured application logs

Log events such as:

- `request.completed`
- `validation.rejected`
- `config.created`
- `config.updated`
- `override.updated`
- `evaluation.failed`
- `database.operation_failed`

Do not log arbitrary evaluation context by default. Tenant and user attributes may be sensitive, and unbounded identifiers create high-cardinality telemetry.

### Production telemetry roadmap

Aggregate evaluation counts and latency by bounded dimensions such as:

- Config key
- Environment
- Resolution reason
- Error code

Runtime evaluation telemetry and management audit history are distinct. Audit history describes control-plane changes; evaluation telemetry describes data-plane usage.

## 12. Safety and operational behavior

- Give production a persistent visual warning.
- Require confirmation for production mutations.
- Preserve false, zero, and empty-string values.
- Use optimistic concurrency to avoid lost updates.
- Make revision history append-only through the application API.
- Do not store secrets or credentials in configs.
- Archive configs instead of immediately deleting them.
- Return a safe off value if evaluation cannot produce a valid typed value.

## 13. Test strategy

### Evaluation unit tests

- Tenant override beats team override.
- Team override beats the environment config.
- Missing overrides fall through correctly.
- Explicit disable returns the off value.
- False, zero, and empty string are retained.
- Integer rejects fractional values.
- Number rejects non-finite values.
- JSON accepts valid structures and rejects malformed input.
- A type mismatch produces a safe error result.

### API tests

- Create each supported config type.
- Reject a duplicate key within the same config group.
- Permit the same config key in a different group or environment.
- Reject a value that does not match the declared type.
- Create a revision in the same transaction as a mutation.
- Reject an invalid team or tenant scope.
- Detect a stale version update.

### UI smoke checks

- Navigate the environment/service/group hierarchy.
- Search for a config.
- Create and update a config.
- Add and remove an override.
- Preview the effective value.
- Review the audit entry created by the mutation.
- Complete the primary workflow with a keyboard.

## 14. Seed scenario

Seed enough data to make behavior understandable immediately:

- Environments: Development, Staging, Production
- Services: Checkout Service and Notification Service
- Groups: Release Flags, Limits, Delivery Flags
- Boolean flag: `new-checkout-enabled`
- String config: `checkout-layout`
- Integer config: `max-cart-items`
- Number config: `recommendation-threshold`
- JSON config: `checkout-theme`
- A team override and a tenant override demonstrating precedence
- Several revision events for the audit timeline

## 15. Sixty-minute implementation sequence

| Time | Deliverable |
| --- | --- |
| 0–5 minutes | Scaffold the project and install minimal dependencies |
| 5–13 minutes | Define schema, migration, and seed data |
| 13–23 minutes | Implement typed evaluation and precedence tests |
| 23–31 minutes | Implement config and override API operations |
| 31–44 minutes | Build hierarchy navigation, list, creation, and editing |
| 44–51 minutes | Add evaluation preview and source explanation |
| 51–55 minutes | Add revision timeline and structured request logging |
| 55–58 minutes | Finalize README, assumptions, and tradeoffs |
| 58–60 minutes | Run tests and perform an accessibility smoke check |

If the schedule slips, preserve this priority order:

1. Correct evaluator
2. Create/list/enable/disable workflow
3. Understandable environment-first navigation
4. Validation and safe errors
5. Revision/audit history
6. Visual polish

## 16. Industrial roadmap

### Targeting and rollout

- Stable-hash percentage rollout
- Evaluation context attributes
- Rule operators and reusable segments
- Named weighted variants
- Scheduled activation and expiration

### Governance

- Authentication and scoped API keys
- RBAC by environment and service
- Production approval policies
- Mandatory change reason or ticket reference
- Config ownership and stale-config reminders
- Immutable external audit storage

### Environment promotion

- Compare matching config paths across environments
- Show a typed diff
- Promote Development to Staging to Production
- Record source and destination revisions
- Detect conflicting destination changes
- Require production approval

### Runtime delivery

- OpenFeature-compatible provider
- Server-side and client-side SDKs
- Streaming updates with polling fallback
- Cached snapshots and last-known-good behavior
- Offline bootstrap configuration
- Batched and sampled evaluation telemetry
- Multi-region replication and recovery objectives

## 17. Definition of done

The initial submission is complete when a reviewer can:

- Start the application by following the README.
- See useful seeded data immediately.
- Navigate Environment to Service to Config Group to Config.
- Create Boolean and non-Boolean configs.
- Enable, disable, and edit a typed value.
- Add a scoped override.
- See exactly why an effective value resolved.
- Review the revision created for a change.
- Understand validation and error messages.
- Run the evaluator tests successfully.
- Read clearly documented assumptions, tradeoffs, and future work.
