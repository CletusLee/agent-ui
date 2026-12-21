# Agent UI (Multi-AgentOS Control Plane)

This project is a substantially extended fork of [Agno's original Agent UI](https://github.com/agno-agi/agent-ui), retaining the original [MIT License](LICENSE) and Agno copyright notice.

Beyond chatting with agents and teams, this release functions as a **multi-instance AgentOS Control Plane and observability console**. From a single Next.js deployment you can switch across unmodified **Agno 3.2.1** and **Agno 2.9.0** runtimes, monitor a fleet of AgentOS instances, inspect workflows, diagnose failed runs, diff configurations across environments, and—when required—enable the **Managed Control Plane** backed by **PostgreSQL** and **HashiCorp Vault** (RBAC, centralized runtime allowlists, credential-isolated proxying, multi-tenancy, and versioned configuration).

> **Quick Navigation**<br>
> [Positioning vs. Upstream](#positioning-vs-upstream-agno-agiagent-ui) · [Choosing a Mode](#choosing-the-right-deployment-mode) · [Architecture Diagrams](#architecture-diagrams) · [Configuration Guide](#configuration-guide-4-layers) · [Copy-Paste Examples](#configuration-examples) · [Tenant Management](#tenant-management) · [Shared agent example](#department-owned-agentos-instances-and-shared-agents) · [Operations & Features](#features--screenshots) · [Troubleshooting](#troubleshooting) · [License](#license)

![Two local profiles in Control Plane with Local B active and Local A available](docs/screenshots/example-connections.png)

*The header shows the active target for the next request. Select a row in Control Plane to inspect health checks, then click **Switch** to activate that deployment.*

---

## Positioning vs. Upstream `agno-agi/agent-ui`

Upstream `agno-agi/agent-ui` is a **lightweight, single-endpoint chat interface**. This fork turns it into a **multi-runtime operations and governance platform** while preserving a zero-backend default so individual developers can still run it with a single command.

| Dimension | Upstream `agno-agi/agent-ui` | This Fork (Agent UI Control Plane) |
| --- | --- | --- |
| **Primary role** | Chat UI for one AgentOS instance | **Multi-instance Control Plane, observability & governance console** |
| **Connection model** | Single manually entered URL | Multi-profile registry, quick switcher, Pinned/Recent, JSON export & **encrypted backup/import** |
| **Workspaces** | Chat and basic session history | **10 workspaces**: Overview, Chat, Workflows, Runs, Agents, Tools, Data, Observe, System, Control Plane |
| **Fleet monitoring** | None | Multi-runtime status board, fault-first sorting, pagination, Split / Table / Cards views |
| **Cross-environment diff & search** | None | **Configuration Diff** (A/B snapshot comparison), `Ctrl+K` / `⌘K` global search, Saved Views |
| **Workflows & debugging** | Basic chat view | Interactive workflow graphs, run comparison, trace waterfall, metrics, evaluations |
| **Metadata extensibility** | None | `MetadataProvider` layer: native-by-default; optional Manifest v1, Work Items, Langfuse v3, GitHub/GitLab/Jira |
| **Auth, RBAC & audit** | None (client-only) | Optional **Managed mode**: Argon2id login, 5 fixed roles, 12 default-deny sensitive actions, audit log |
| **DB & Vault integration** | None | Optional **PostgreSQL** (versioned migrations, least-privilege roles) + **HashiCorp Vault** (AppRole dynamic DB leases & on-demand KV tokens) |
| **Multi-tenancy & config governance** | None | Optional Multi-Tenant isolation, Versioned / GitOps config approval workflow, staged Tenant RBAC migration |
| **Restricted networks** | Standard error states | Bundled fonts (`Geist` / `DM Mono`), Yarn 4.13 offline build support, graceful degradation when optional services are disabled |

> **Do I need PostgreSQL or Vault?**<br>
> **No.** `CONTROL_PLANE_MODE=direct` is the default: zero database, zero Vault, zero login wall, and full access to all 10 workspaces and multi-connection Fleet UI. Enable `managed` mode only when you need shared multi-user access, RBAC enforcement, auditability, or centralized credential custody.

---

## Choosing the Right Deployment Mode

```mermaid
flowchart TD
    Start["Starting with Agent UI"] --> Q1{"Do you have a running AgentOS instance?"}
    Q1 -->|No, just evaluating the UI| Mock["Mock Mode<br/>yarn dev:mock<br/>(no backend, synthetic data)"]
    Q1 -->|Yes| Q2{"Need multi-user login, RBAC, or centralized token custody?"}
    Q2 -->|No - individual or local use| Direct["Direct Mode (default)<br/>CONTROL_PLANE_MODE=direct<br/>(zero DB, zero Vault)"]
    Q2 -->|Yes| Q3{"Is this production or subject to secret-rotation policy?"}
    Q3 -->|No - dev / staging evaluation| ManagedDB["Managed + Static PostgreSQL<br/>CONTROL_PLANE_MODE=managed<br/>+ CONTROL_PLANE_DATABASE_URL"]
    Q3 -->|Yes - enterprise production| ManagedVault["Managed + PostgreSQL + Vault<br/>CONTROL_PLANE_MODE=managed<br/>+ VAULT_ADDR AppRole"]
```

| Profile | Best For | Required Infrastructure | Login Wall | AgentOS Token Custody |
| --- | --- | --- | --- | --- |
| **1. Mock** (`yarn dev:mock`) | UI demos and walkthroughs | None | No | Simulated data |
| **2. Direct** (default) | Individual devs, local multi-instance switching | Browser-reachable AgentOS (with CORS) | No | Browser memory (cleared on reload; optional encrypted export) |
| **3. Managed + PostgreSQL** | Internal dev/staging testing of RBAC & Fleet API | PostgreSQL 16 + AgentOS | Yes | Static DB DSN (not recommended for production) |
| **4. Managed + PostgreSQL + Vault** | **Production**, multi-team governance, security audits | PostgreSQL 16 + HashiCorp Vault + AgentOS | Yes | Vault KV v2 (fetched server-side per request; never sent to browser) |

---

## Architecture Diagrams

### 1. Direct Mode (No Backend DB / Vault — Default)

In `direct` mode, every `/api/control-plane/v1/*` route returns `404`. The browser talks directly to each AgentOS instance, so AgentOS **must** allow the UI origin via CORS. Only optional third-party Metadata Providers (e.g. Langfuse v3) traverse the Next.js server so API secrets stay out of the browser.

```mermaid
flowchart LR
    subgraph Browser["Client Browser Zone"]
        UI["Agent UI SPA<br/>10 Workspaces + Control Plane<br/>Tokens held in memory only"]
    end

    subgraph NextServer["Next.js Server (Stateless)"]
        Static["Static Assets / SSR"]
        CP404["/api/control-plane/v1/*<br/>Always returns 404"]
        ProvAPI["Optional: /api/providers/*<br/>Langfuse / Git / Jira / Manifest"]
    end

    subgraph Runtimes["Target AgentOS Runtimes (User-Managed)"]
        A1["AgentOS A<br/>Agno 3.2.1"]
        A2["AgentOS B<br/>Agno 2.9.0"]
    end

    Ext["Optional External APIs<br/>Langfuse v3 / GitHub / GitLab / Jira"]

    UI -->|Load app| Static
    UI -->|Direct REST / SSE<br/>CORS required| A1
    UI -->|Switch & connect directly| A2
    UI -.->|Optional metadata fetch| ProvAPI
    ProvAPI -.->|Server-side secrets| Ext
```

### 2. Managed Mode (PostgreSQL + HashiCorp Vault)

In `managed` mode, **browsers never receive AgentOS tokens and never connect directly to PostgreSQL, Vault, or internal AgentOS endpoints**. In the provided Docker Compose topology, `agent-ui` bridges `cp-net` (DB/Vault) and `agentos-managed-bridge` (internal runtimes).

```mermaid
flowchart TB
    subgraph External["External / Browser Zone"]
        Browser["User Browser<br/>HttpOnly SameSite=Lax Cookie + CSRF"]
    end

    subgraph AppZone["Control Plane App Zone (Next.js Server, CONTROL_PLANE_MODE=managed)"]
        Auth["Auth & Sessions<br/>Argon2id / Rate Limit / CSRF"]
        RBAC["RBAC & Multi-Tenant Policy<br/>5 Roles / 12 Default-Deny Actions"]
        Proxy["Managed Proxy<br/>/api/control-plane/v1/runtimes/:id/agentos/*<br/>Allowlist + Redaction"]
        Fleet["Fleet Aggregator<br/>Concurrency cap 6 / 5s timeout / 20s TTL"]
        CfgMod["Config Management<br/>legacy / versioned / gitops"]
    end

    subgraph DataZone["Internal Data & Secrets Zone (cp-net)"]
        subgraph Vault["HashiCorp Vault (:8200, Non-Root)"]
            AppRole["AppRole Auth<br/>role_id / secret_id"]
            DBEngine["Database Secrets Engine<br/>Dynamic Short-Lived Leases"]
            KV["KV v2 Secrets Engine<br/>Upstream AgentOS Tokens"]
        end
        subgraph PG["PostgreSQL (:5432, agent_control_plane)"]
            Tables["Schema (migrations 0001-0006)<br/>cp_users / cp_sessions / cp_teams<br/>role_bindings / runtime_registry<br/>tenants / versioned_config / audit_events"]
        end
    end

    subgraph RuntimeZone["Target Runtime Zone (agentos-managed-bridge)"]
        R1["AgentOS DEV (3.2.1)"]
        R2["AgentOS UAT (2.9.0)"]
        R3["AgentOS PROD (3.2.1)"]
    end

    Browser -->|HTTPS + Cookie| Auth
    Auth --> RBAC
    RBAC --> Proxy
    RBAC --> Fleet
    RBAC --> CfgMod

    Auth <-->|"SQL (cp_app lease)"| Tables
    RBAC <-->|Batch authz queries| Tables
    CfgMod <-->|Revisions & approvals| Tables

    AppZone -->|1. AppRole login| AppRole
    AppZone -->|2. Lease DB credentials| DBEngine
    Proxy -->|3. On-demand KV read| KV
    DBEngine -.->|Create & revoke dynamic roles| PG

    Proxy -->|Forward with AgentOS token| R1
    Proxy -->|Forward with AgentOS token| R2
    Proxy -->|Forward with AgentOS token| R3
    Fleet -->|Bounded /health probes| R1
    Fleet -->|Bounded /health probes| R2
    Fleet -->|Bounded /health probes| R3
```

**PostgreSQL Least-Privilege Role Separation**
- `cp_migrator`: Used **only** out-of-band when running `scripts/cp-migrate.mjs` (`db/migrations/0001`–`0006`).
- `cp_app`: Runtime role granted DML only (`SELECT`, `INSERT`, `UPDATE`, `DELETE` — **no DDL**). In Vault mode, short-lived credentials are issued dynamically and rotated automatically.
- `agno_app`: Separate role used by AgentOS runtimes, isolated from Control Plane tables.

### 3. Vault Dynamic Lease & Proxied Request Flow

```mermaid
sequenceDiagram
    actor User as Browser
    participant UI as Agent UI Server
    participant Vault as HashiCorp Vault
    participant DB as PostgreSQL
    participant AOS as Target AgentOS

    Note over UI,Vault: Startup / first DB query (fail-closed if Vault unreachable or root token)
    UI->>Vault: POST /v1/auth/approle/login (role_id, secret_id)
    Vault-->>UI: Short-lived client_token (non-root verified)
    UI->>Vault: GET /v1/{dbMount}/creds/{dbRole}
    Vault-->>UI: Dynamic username/password + lease_id
    UI->>DB: Initialize Pool (auto-renew/rotate at 65% TTL)

    Note over User,AOS: Authorized request via Managed Proxy
    User->>UI: GET /api/control-plane/v1/runtimes/{id}/agentos/config
    UI->>DB: Verify Session + RBAC (team / env / runtime scope)
    alt Denied
        DB-->>UI: Not authorized
        UI-->>User: 403 Forbidden (Vault is NOT called)
    else Allowed
        DB-->>UI: Authorized
        UI->>Vault: GET /v1/{kvMount}/data/{vaultKvPath}
        Vault-->>UI: AgentOS API token (kept server-side only)
        UI->>AOS: Forward request with Authorization: Bearer AgentOS-token
        alt Upstream returns 401
            AOS-->>UI: 401 Unauthorized
            UI-->>User: Isolated runtime 401 (user stays logged in)
        else Upstream succeeds
            AOS-->>UI: 200 OK
            UI-->>User: Redacted / filtered response
        end
    end
```

Key fail-closed guarantees verified in `src/lib/server/controlPlane/vault.ts` and `db.ts`:
- If `VAULT_ADDR` is configured, the server **never** falls back to `CONTROL_PLANE_DATABASE_URL` or static passwords.
- Root tokens are explicitly rejected (both from AppRole login and `auth/token/lookup-self` when using `VAULT_TOKEN_FILE`).
- On PostgreSQL auth/connection errors (`28P01`, `28000`, `57P01`–`57P03`, `ECONNRESET`), an active Vault-backed pool rotates once and retries before surfacing `503`.

---

## Configuration Guide (4 Layers)

All Control Plane environment variables fall into **4 independent layers**. Layers 2–4 are ignored when `CONTROL_PLANE_MODE=direct`. Unknown enum values **fail fast** at startup and never silently fall back to `direct`.

### Layer 1 — Core Deployment Mode

| Variable | Allowed Values | Default | Notes |
| --- | --- | --- | --- |
| `CONTROL_PLANE_MODE` | `direct` \| `managed` | `direct` | **`direct`**: standalone frontend, no DB/Vault, `/api/control-plane/v1/*` returns `404`. **`managed`**: enables login, RBAC, registry, proxy, and server-side Fleet aggregation. |

### Layer 2 — Database, Vault & Runtime Allowlist (`managed` only)

| Variable | Required When | Default | Notes |
| --- | --- | --- | --- |
| `VAULT_ADDR` | Using Vault | *(unset)* | Base URL (e.g. `https://vault.internal:8200`). Setting this disables static DB fallback. |
| `VAULT_ROLE_ID_FILE` / `VAULT_SECRET_ID_FILE` | AppRole auth | *(unset)* | Recommended mounted secret files. Inline `VAULT_ROLE_ID` / `VAULT_SECRET_ID` are also accepted. |
| `VAULT_TOKEN_FILE` | Alternative to AppRole | *(unset)* | Workload token file (non-root verified via `lookup-self`, cached 60 s). |
| `VAULT_NAMESPACE` | Vault Enterprise | *(unset)* | Passed as `X-Vault-Namespace`. |
| `VAULT_DB_MOUNT` | Optional | `database` | Vault Database Secrets Engine mount path. |
| `VAULT_DB_ROLE` | Optional | `cp-app` | Vault dynamic PostgreSQL role name. |
| `VAULT_KV_MOUNT` | Optional | `secret` | Vault KV v2 mount path for upstream AgentOS tokens. |
| `CONTROL_PLANE_DB_HOST` | Vault DB mode | `127.0.0.1` | PostgreSQL hostname. |
| `CONTROL_PLANE_DB_PORT` | Optional | `5432` | PostgreSQL port. |
| `CONTROL_PLANE_DB_NAME` | Vault DB mode | `agent_control_plane` | Target database name. |
| `CONTROL_PLANE_DB_SCHEMA` | Optional | *(public)* | Sets PostgreSQL `search_path` (validated identifier). |
| `CONTROL_PLANE_DB_SSL` | Optional | `false` | Enables TLS in transit when `true` (**note**: currently uses `rejectUnauthorized: false`; enforce private network or patch CA validation for strict mTLS environments). |
| `CONTROL_PLANE_DATABASE_URL` | **No Vault** (dev/test) | *(unset)* | Static PostgreSQL DSN. Ignored if `VAULT_ADDR` is set. |
| `CONTROL_PLANE_RUNTIME_OPTIONS_FILE` | **Strongly recommended** | *(unset)* | Path to JSON allowlist of approved AgentOS endpoints and Vault KV paths (mitigates SSRF and arbitrary KV path reads). Inline `CONTROL_PLANE_RUNTIME_OPTIONS` is also supported. |

### Layer 3 — Multi-Tenancy, Config Management & Tenant RBAC (`managed` only)

Leave this entire layer at its defaults for a standard single-organization Managed deployment.

| Variable | Allowed Values | Default | Notes |
| --- | --- | --- | --- |
| `CONTROL_PLANE_MULTI_TENANT` | `false` \| `true` | `false` | Enables tenant isolation and `/api/control-plane/v1/tenants/[tenantId]/*` routes. |
| `CONTROL_PLANE_CONFIG_MODE` | `legacy` \| `versioned` \| `gitops` | `legacy` | **`legacy`**: direct DB edits in UI.<br>**`versioned`**: in-DB versioned revisions, plans, reconciliation & approvals (no external Git repo needed).<br>**`gitops`**: external Git-backed config workflow (see `CONTROL_PLANE_GITOPS_*` below). |
| `CONTROL_PLANE_TENANT_RBAC_MODE` | `legacy_only` \| `dual_intersection` \| `tenant_rbac_only` | `legacy_only` | **`legacy_only`**: original 5-role Team/Env/Runtime RBAC.<br>**`dual_intersection`**: migration mode — intersects legacy and Tenant RBAC (most restrictive wins).<br>**`tenant_rbac_only`**: full cutover after passing migration preflight. |
| `CONTROL_PLANE_GITOPS_REPO` | String | `platform-config-repo` | Used only in `gitops` mode. |
| `CONTROL_PLANE_GITOPS_BRANCH` | String | `main` | Used only in `gitops` mode. |
| `CONTROL_PLANE_GITOPS_POLICY_VERSION` | String | `v1` | Used only in `gitops` mode. |
| `CONTROL_PLANE_GITOPS_FRESHNESS_SECONDS` | Integer (≥ 30) | `300` | Used only in `gitops` mode. |
| `CONTROL_PLANE_GITOPS_PLAN_TTL_SECONDS` | Integer (≥ 60) | `900` | Used only in `gitops` mode. |
| `CONTROL_PLANE_GITOPS_AUTO_MERGE_DOCS` | `false` \| `true` | `false` | Used only in `gitops` mode. |

**Recommended Layer 3 Combinations**

| Scenario | `MULTI_TENANT` | `CONFIG_MODE` | `TENANT_RBAC_MODE` |
| --- | --- | --- | --- |
| Standard Managed (simplest) | `false` | `legacy` | `legacy_only` |
| Multi-tenant with in-DB approval workflow | `true` | `versioned` | `dual_intersection` (then `tenant_rbac_only`) |
| Upgrading an existing Managed instance safely | `true` | `versioned` | `dual_intersection` → verify preflight → `tenant_rbac_only` |

### Layer 4 — Auth, Audit, Sessions & Fleet Tuning (`managed` only)

| Variable | Allowed Values / Range | Default | Notes |
| --- | --- | --- | --- |
| `CONTROL_PLANE_AUTH_PROVIDER` | `postgres` \| `enterprise_stub` | `postgres` | Built-in Argon2id accounts or enterprise SSO adapter stub. |
| `CONTROL_PLANE_AUTHZ_PROVIDER` | `postgres` \| `enterprise_stub` | `postgres` | Built-in RBAC or external policy engine stub. |
| `CONTROL_PLANE_AUDIT_STORE` | `stdout` \| `postgres` | `stdout` | Emit structured audit events to stdout or persist in PostgreSQL for UI viewing. |
| `CONTROL_PLANE_SESSION_TTL_SECONDS` | `60`–`604800` | `28800` (8 h) | Session cookie lifetime. |
| `CONTROL_PLANE_INSECURE_LOCAL_COOKIE` | `false` \| `true` | `false` | Set `true` **only** for local HTTP (`127.0.0.1`). **Must remain `false` behind HTTPS.** |
| `CONTROL_PLANE_LOGIN_WINDOW_MS` | Milliseconds | `60000` | Sliding window for login rate limiting. |
| `CONTROL_PLANE_LOGIN_MAX_ATTEMPTS` | Count | `5` | Max login attempts per window before returning `429`. |
| `CONTROL_PLANE_FLEET_CONCURRENCY` | `1`–`10` | `6` | Max parallel upstream probes during `GET /fleet/summary` and `POST /fleet/refresh`. |
| `CONTROL_PLANE_FLEET_TIMEOUT_MS` | `1000`–`15000` | `5000` | Per-host Fleet probe timeout. |
| `CONTROL_PLANE_FLEET_CACHE_TTL_MS` | `0`–`120000` | `20000` | Server-side Fleet summary cache TTL. |
| `CONTROL_PLANE_FLEET_REFRESH_WINDOW_MS` | `1000`–`300000` | `10000` | Throttle window for manual Fleet refresh requests. |

> **Optional external integrations** (`GRAFANA_URL`/`TEMPO_URL`, `AUDIT_QUERY_URL`/`LOKI_URL`/`ELASTICSEARCH_URL`, `LANGFUSE_BASE_URL`/`LANGFUSE_HOST`, `GITHUB_API_URL`/`GITLAB_API_URL`/`JIRA_BASE_URL`, `SMTP_HOST`/`ALERT_WEBHOOK_URL`) are **never probed on page load** and remain `not_configured` until explicitly set.

> **Enterprise adapter stub variables** (`CONTROL_PLANE_ENTERPRISE_LOGIN_URL`, `CONTROL_PLANE_ENTERPRISE_AUTH_URL`, `CONTROL_PLANE_ENTERPRISE_AUTHZ_URL`, `CONTROL_PLANE_ENTERPRISE_AUTHZ_POLICY`, `CONTROL_PLANE_ENTERPRISE_SHARED_SECRET`, `CONTROL_PLANE_DELEGATION_SECRET`) apply only when using `enterprise_stub`.

---

## Configuration Examples

### Example 1 — Direct Mode (Local Node.js, Simplest)

Requires Node.js 20+ and Yarn 4.13.0. No database or Vault required.

```sh
yarn install --immutable
yarn dev
# Open http://localhost:3000/?view=control
```

Production build:

```sh
yarn build
CONTROL_PLANE_MODE=direct yarn start
```

### Example 2 — Direct Mode (Single-Container Docker Compose)

```sh
docker compose -f pocs/agno/docker-compose.ui-only.yml up --build
# Optional custom port:
AGENT_UI_PORT=3000 docker compose -f pocs/agno/docker-compose.ui-only.yml up --build
```

### Example 3 — Managed + Static PostgreSQL (Dev / Staging, No Vault)

**Step 1 — Run idempotent migrations** (uses `cp_migrator`; grants DML only to `CONTROL_PLANE_APP_ROLE` if the role already exists):

```sh
CONTROL_PLANE_MIGRATION_URL="postgresql://cp_migrator:<migrator-password>@127.0.0.1:5432/agent_control_plane" \
CONTROL_PLANE_APP_ROLE="cp_app" \
node scripts/cp-migrate.mjs
```

**Step 2 — Bootstrap the first Platform Admin** (one-time; no default password; exits with code `2` if an admin already exists):

```sh
CONTROL_PLANE_DATABASE_URL="postgresql://cp_app:<app-password>@127.0.0.1:5432/agent_control_plane" \
BOOTSTRAP_ADMIN_PASSWORD="<min-12-char-strong-password>" \
node scripts/cp-bootstrap-admin.mjs --username admin --display-name "Platform Admin"
```

**Step 3 — Configure `.env.managed-dev` and start:**

```env
CONTROL_PLANE_MODE=managed
CONTROL_PLANE_DATABASE_URL=postgresql://cp_app:<app-password>@127.0.0.1:5432/agent_control_plane
CONTROL_PLANE_AUDIT_STORE=postgres
CONTROL_PLANE_RUNTIME_OPTIONS_FILE=./runtime-options.json
# Local HTTP testing only — keep false behind HTTPS:
CONTROL_PLANE_INSECURE_LOCAL_COOKIE=true
```

```sh
set -a; source .env.managed-dev; set +a
yarn build
yarn start
```

### Example 4 — Managed + PostgreSQL + Vault (Production)

#### Vault Prerequisites
Before starting `agent-ui`, ensure Vault has:
1. **AppRole auth** (`auth/approle`) mapped to a **non-root** policy permitting:
   - `read` on `<VAULT_DB_MOUNT>/creds/<VAULT_DB_ROLE>`
   - `update` on `sys/leases/renew` and `sys/leases/revoke`
   - `read` on `<VAULT_KV_MOUNT>/data/<path>` for each allowed runtime credential
2. **Database secrets engine** at `<VAULT_DB_MOUNT>` (default `database`) with role `<VAULT_DB_ROLE>` (default `cp-app`) granting `cp_app` DML privileges (no DDL).
3. **KV v2 secrets engine** at `<VAULT_KV_MOUNT>` (default `secret`) storing each AgentOS API token at its configured `vaultKvPath`.

#### One-Time Setup Order
1. Provision PostgreSQL roles (`cp_migrator`, `cp_app`) and Vault (AppRole, DB engine, KV v2).
2. Run `scripts/cp-migrate.mjs` with `CONTROL_PLANE_MIGRATION_URL`.
3. Run `scripts/cp-bootstrap-admin.mjs` once using your migration/DBA DSN (normal restarts require **neither** a static DB password nor the admin password).
4. Place AppRole credentials and allowlist file on disk:
   ```text
   secrets/
   ├── vault_role_id
   └── vault_secret_id
   config/
   └── runtime-options.json
   ```
5. Create `.env` for `pocs/agno/docker-compose.managed.yml`:
   ```env
   # PostgreSQL container bootstrap (agent-ui itself uses Vault dynamic leases)
   POSTGRES_SUPERUSER=postgres
   POSTGRES_SUPERUSER_PASSWORD=<strong-superuser-password>
   CONTROL_PLANE_DB_HOST=cp-postgres
   CONTROL_PLANE_DB_PORT=5432
   CONTROL_PLANE_DB_NAME=agent_control_plane
   CONTROL_PLANE_DB_SSL=true

   # HashiCorp Vault (AppRole — root tokens are rejected)
   VAULT_ADDR=https://vault.company.internal:8200
   VAULT_NAMESPACE=
   VAULT_DB_MOUNT=database
   VAULT_DB_ROLE=cp-app
   VAULT_KV_MOUNT=secret
   VAULT_ROLE_ID_FILE=/run/secrets/vault_role_id
   VAULT_SECRET_ID_FILE=/run/secrets/vault_secret_id

   # Host mounts & allowlist
   CP_SECRETS_DIR=./secrets
   CP_CONFIG_DIR=./config
   CONTROL_PLANE_RUNTIME_OPTIONS_FILE=/run/config/runtime-options.json

   # Security & audit (keep cookie flag false behind HTTPS)
   CONTROL_PLANE_AUDIT_STORE=postgres
   CONTROL_PLANE_INSECURE_LOCAL_COOKIE=false
   CONTROL_PLANE_SESSION_TTL_SECONDS=28800

   # Optional Fleet tuning
   CONTROL_PLANE_FLEET_CONCURRENCY=6
   CONTROL_PLANE_FLEET_TIMEOUT_MS=5000
   CONTROL_PLANE_FLEET_CACHE_TTL_MS=20000
   ```
6. Start the stack:
   ```sh
   # External enterprise Vault (recommended for production):
   docker compose -f pocs/agno/docker-compose.managed.yml up -d --build

   # Local Vault container (for staging/evaluation):
   docker compose -f pocs/agno/docker-compose.managed.yml --profile local-vault up -d --build
   ```

### Example 5 — `runtime-options.json` Allowlist

Admins registering runtimes in Managed mode may only select endpoints and Vault KV paths listed in this file (`vaultKvPath` is relative to `<VAULT_KV_MOUNT>/data/`).

```json
{
  "endpoints": [
    {
      "id": "ep-dev-agentos",
      "label": "Factory DEV AgentOS (3.2.1)",
      "baseUrl": "http://agentos-dev:7777",
      "allowedEnvironments": ["DEV"]
    },
    {
      "id": "ep-prod-payments",
      "label": "Payments PROD AgentOS (3.2.1)",
      "baseUrl": "https://agentos-prod.company.internal",
      "allowedEnvironments": ["PROD"],
      "allowedTeams": ["payments-team"]
    }
  ],
  "credentials": [
    {
      "id": "cred-dev-agentos",
      "label": "DEV AgentOS service key",
      "vaultKvPath": "agent-ui/runtimes/dev-agentos",
      "allowedEnvironments": ["DEV"]
    },
    {
      "id": "cred-prod-payments",
      "label": "PROD Payments service key",
      "vaultKvPath": "agent-ui/runtimes/prod-payments",
      "allowedEnvironments": ["PROD"],
      "allowedTeams": ["payments-team"]
    }
  ]
}
```

### Example 6 — Multi-Tenant & Versioned Configuration (Advanced)

For the [tenant management walkthrough](#tenant-management), set these values in the Managed server environment. The local Agno Managed Compose file supplies the first two by default. Keep the existing authorization mode until you have mapped users and runtimes.

```env
CONTROL_PLANE_MULTI_TENANT=true
CONTROL_PLANE_CONFIG_MODE=versioned
# Local example with existing team permissions
CONTROL_PLANE_TENANT_RBAC_MODE=legacy_only
```

For a migration, test `dual_intersection` first. Run `GET /api/control-plane/v1/platform/tenant-migration/preflight` and resolve missing mappings and permission changes before switching to `tenant_rbac_only`.

## Tenant Management

Use **[Control Plane → Tenants & Services](http://localhost:3000/?view=control&control_tab=tenants-services)** to manage tenants on a local Managed server. The walkthrough uses the built-in `versioned` review workflow. With `gitops`, use your external review and sync process. Multi-tenancy controls request scope independently of either workflow.

### How access works

```mermaid
flowchart TB
    User["Lead-Developer"] -->|Membership| Factory["Factory · factory"]
    User -->|Tenant Admin| Factory
    Factory -->|Owns| Team["Owning team"]
    User -->|Developer and Team Admin| Team
    Team -->|Manages| Host["TEST · DEV AgentOS"]
    Factory -->|Runtime tenant| Host
```

Membership puts Factory in the tenant selector. Roles determine what the user can do. The runtime's tenant and the user's read permissions determine whether TEST appears. These names illustrate a configured deployment. A fresh install starts without this example data.

### Create the first tenant

Prepare two distinct Platform Admins for independent review. If you have only the bootstrap administrator and use local accounts, provision the second administrator in **Accounts & Permissions → Add account** while still in `legacy`. Select the Platform Admin role at platform scope. Once `versioned` is active, creating a local account creates the identity only. Direct team, role and runtime writes are blocked.

```mermaid
sequenceDiagram
    participant A as Platform Admin
    participant C as Control Plane
    participant B as Independent Platform Admin
    A->>C: Preview and submit Factory
    C-->>A: in_review
    B->>C: Review the platform change
    alt Approved and applied
        C-->>B: Factory active at revision 1
    else Returned for changes
        C-->>A: Read the reason and revise
    end
```

1. Open **Tenant Settings → + Add tenant**. A Platform Admin without memberships can start at platform scope.
2. Enter a unique ID such as `factory`, display name **Factory**, org unit `org-factory`, isolation mode `dedicated_schema` and concurrency limit **10**. The form includes DEV, UAT and PROD.
3. Enter a reason, preview the changes and select **Submit for review**. The applicant cannot approve their own request.
4. The other administrator opens **Change Center → Platform → Awaiting my review** and selects **Approve**. Check for `applied`. The new tenant starts with no members or subscriptions. Arrange physical schema or database provisioning separately.

### Grant access and connect an existing runtime

| Task | Where to act | What to verify |
| --- | --- | --- |
| Make the tenant selectable | Have the deployment administrator map the account to the tenant in `cp_tenant_members`. Role proposals do not create this mapping. | Sign in again. One tenant appears as a label. Multiple tenants appear in a selector. |
| Delegate administration | In **Members & Roles**, select the account, Tenant Admin and all tenant environments. Enter a reason, preview and select **Submit for independent review**. | A different Platform Admin with access to the tenant selects **Approve and apply** under **Role change history** on the same page. |
| Map a legacy runtime | During migration, map the owning team, runtime and existing role bindings to the same tenant. Preserve endpoint and credential references. Editing the runtime name cannot change ownership. | Select **Factory → AgentOS Management → DEV**. Check for **TEST**, its owning team and its health. |
| Manage the quota | Open **Tenant Settings** and compare the proposed limit with the approved limit and hard ceiling. | Within the approved limit, save directly. Above it, submit for review. Values above the ceiling are blocked. |

If a Tenant Admin cannot open the member list in `legacy_only` or `dual_intersection`, check full team delegation across the tenant. In this example, Lead-Developer keeps the original Developer binding and has an additional all-environment Team Admin binding for the owning team. A Platform Admin who needs to see Factory in the selector also needs membership. Platform administration alone does not grant permission to run workloads.

### Department-owned AgentOS instances and shared agents

Payments and Insurance each manage their own release workflow. Both need to know which services a code change could affect. Give **each independently managed department its own tenant**. Technology Services can then maintain one impact analysis agent and publish it to both departments. Neither consumer needs administrative access to the provider’s AgentOS instance or its credentials.

This UAT example uses illustrative names and limits. Solid arrows show ownership and publication. Dashed arrows show subscriptions.

```mermaid
flowchart TB
    subgraph Pay["Payments · payment-dev"]
        P["Payments team"] --> PR["AgentOS · pay-uat"]
        PR --> PS["Payments release<br/>software-delivery / impact"]
    end
    subgraph Ins["Insurance · insurance"]
        I["Insurance team"] --> IR["AgentOS · ins-uat"]
        IR --> IS["Policy system release<br/>policy-release / impact"]
    end
    subgraph Tech["Technology Services · technology-services"]
        T["Platform tools team"] --> TR["AgentOS · tech-uat"]
        TR --> A["Impact analysis agent"]
        A -->|Publishes| S["Shared capability · impact-analysis-v1<br/>Contract v1 · UAT"]
    end
    PS -.->|Subscription A| S
    IS -.->|Subscription B| S
```

1. **Delegate administration.** Create the three tenants as described above. Assign each department’s team, runtime and role bindings to its tenant. Tenant Admins manage membership. Grant runtime permissions separately under the active RBAC policy. In `legacy_only`, assign Team Admin to each department’s administrator and Developer to users who need to start runs.
2. **Publish the agent.** Technology Services creates a `SharedService` named `impact-analysis-v1` with its owning team, runtime `tech-uat` and `component.kind: agent`. Set `visibility` to `listed` and include `payment-dev` and `insurance` in `allowedTenantIds`. Contract `v1` accepts a repository ID and changed file paths and returns a list of affected services. The provider can inspect subscriptions under **Tenants & Services → Capability Access → Provide (Publications)**.
3. **Subscribe from each department.** Select the consumer tenant and open **Capability Access → Use (Catalog)**. Select `impact-analysis-v1` and choose **Request access**. Each `ServiceSubscription` grants `invoke` for one workflow step. Enter the settings below and an expiration date. Preview the request, submit it for review and verify that both sides have approved it and the change is applied.

| Subscription | Consumer runtime | Workflow ID | Step ID | Concurrency limit | Timeout |
| --- | --- | --- | --- | --- | --- |
| A · Payments | `pay-uat` | `software-delivery` | `impact` | 5 | 30 seconds |
| B · Insurance | `ins-uat` | `policy-release` | `impact` | 2 | 60 seconds |

If Insurance stops using the agent, Technology Services can revoke subscription B while keeping A active. For production, publish and subscribe separately in PROD.

> **Execution status** — The control plane manages publications, subscriptions and permissions. Even with an active subscription, [workflow preflight](src/lib/server/controlPlane/hybridExecution.ts) returns `workflow_definition_unverified` and `canStart: false`. Before either workflow can invoke the shared agent, the system must load a trusted workflow definition and verify cross-tenant execution and data isolation.

---

## Features & Screenshots

### Managed Control Plane (Enterprise Mode)

These screenshots use simulated accounts, runtimes and service responses.

#### Sign in
![Managed Control Plane login screen](docs/screenshots/managed/managed-login.png)

#### Multi-AgentOS Management (3.2.1 & 2.9.0)
![AgentOS Management showing status cards for multiple teams](docs/screenshots/managed/managed-fleet.png)

*Selecting a runtime routes all 9 workspaces through the Managed RBAC proxy using Vault-managed credentials.*

#### Accounts, Teams & Role Bindings
![Control Plane Accounts and Permissions management](docs/screenshots/managed/managed-access.png)

#### Sanitized Audit Events & Service Status
| Audit Events | Services Status |
| --- | --- |
| ![Control Plane Audit Events](docs/screenshots/managed/managed-audit.png) | ![Control Plane Services Status](docs/screenshots/managed/managed-services.png) |

### Multi-AgentOS Fleet Monitoring (`FLT-01`–`FLT-08`)

- **Searchable & pinned switcher**: Sticky search, environment pills (`ALL / PROD / UAT / DEV / LOCAL`), **Pinned** (max 5), and **Recent** (max 3).
- **Three view modes**: **Split view**, **Fleet table**, and **Status cards** with fault-first sorting and collapsible Environment/Team grouping.
- **Managed backend aggregation**: `GET /api/control-plane/v1/fleet/summary` and `POST /api/control-plane/v1/fleet/refresh` with CSRF protection, rate limiting, bounded concurrency, 5 s timeouts, 20 s caching, and upstream `401` isolation.
- **Direct mode**: Zero background polling on load; manual **Check visible (max 4)** / **Check pinned** with one-click **Cancel all**.

![Managed Fleet Status Board in Split + Sticky Detail view with 28 runtimes](docs/screenshots/fleet-managed-split-1440.png)

![Managed Fleet Status Board in Multi-Runtime Overview Table view](docs/screenshots/fleet-managed-table-1440.png)

| Direct Mode (24 Connections, Zero Backend) | Searchable & Pinned Switcher |
| --- | --- |
| ![Direct Mode Control Plane with 24 connections, KPI strip, and Sticky Check panel](docs/screenshots/fleet-direct-1440.png) | ![Upgraded Select AgentOS popover with search, env pills, pinned items, and sticky footer](docs/screenshots/fleet-switcher-1440.png) |

*Mobile narrow-screen view (`375 px`, zero horizontal overflow): [fleet-managed-375.png](docs/screenshots/fleet-managed-375.png).*

### Native AgentOS Compatibility & Metadata Providers

The `MetadataProvider` layer (`src/providers/`, `PROV-01`–`PROV-10`) connects directly to unmodified **Agno 3.2.1** and **Agno 2.9.0** servers with zero `/factory/*` routes. Per-connection extensions can be layered in **Control Plane → Connections → Metadata & Provider Sources**:
- **Metadata Manifest v1** static snapshots
- **Work Items** (local JSON, server URL/file, GitHub/GitLab/Jira)
- **Langfuse v3** read-only A/B comparison via `/api/providers/langfuse/*`

Native `403` restrictions are never bypassed, and third-party secrets stay on the Next.js server. See [docs/native-agentos.md](docs/native-agentos.md) and [docs/providers-migration.md](docs/providers-migration.md).

### Optional Services & Restricted Networks

When an AgentOS instance does not configure Durable Queue, or a database lacks Knowledge/Metrics configuration, the UI omits misleading zeroes and surfaces an explicit notice with **Recheck**:

![Overview without a Queue count while other deployment sections remain available](docs/screenshots/net/overview-without-queue.png)

![Operations explains that Durable Queue is not enabled and offers Recheck](docs/screenshots/net/queue-unavailable.png)

![Overview showing the connection unavailable notice and re-check action](docs/screenshots/net/connection-offline.png)

`Geist` and `DM Mono` are bundled locally—no external font CDN requests are required.

---

## Daily Workflows

### Connecting & Switching AgentOS Instances (Direct Mode)

1. Open **Control Plane → Connections → Add AgentOS**. Enter a name, environment (`LOCAL` for loopback, HTTPS for remote/`PROD`), and base URL.
2. Paste the API token (without the `Bearer` prefix) or choose **Connect without a token**.
3. Alternatively, import [docs/agentos-connections.json](docs/agentos-connections.json) for sample **Local A** (`:7777`) and **Local B** (`:8888`) profiles.
4. Connection checks run `GET /health` → `GET /info` → `GET /config` (all three passing earns **Connected**).

### Backing Up & Importing Connections

Use **Export → Download JSON** to save profiles. Tokens remain in browser memory by default and clear on reload. Select **Include tokens in an encrypted backup** (min 12-character password; requires localhost or HTTPS) for portable credential backups.

![Import preview](docs/screenshots/example-import.png)

### Comparing Deployments (Configuration Diff)

In **Control Plane → Configuration Diff**, capture snapshot **A**, switch to a second AgentOS, capture **B**, and expand rows to inspect model, tool, and setting differences.

![Configuration Diff showing the Research Agent settings on Local A and Local B](docs/screenshots/example-diff.png)

### Search & Saved Views

Press **`Ctrl+K`** or **`⌘K`** to search loaded resources or perform exact **Run ID / Trace ID** lookups. Save recurring filter sets in **Runs** or **Observe** using **Save view**.

![Search results for digest on Local B](docs/screenshots/example-search.png)

### Workspace Guide

| Workspace | Purpose |
| --- | --- |
| **Overview** | Health, component counts, and recent activity |
| **Chat** | Stream agent/team conversations and reopen saved sessions |
| **Workflows** | Graph & step list views, launcher, and execution overlays ([workflow-explorer.md](docs/workflow-explorer.md)) |
| **Runs** | Filter session history, inspect errors, and compare runs |
| **Agents** | Inspect runtime settings, team members, and workflow references |
| **Tools** | Browse tool schemas, skills, and model usage |
| **Data** | Browse knowledge, memory, learnings, and files |
| **Observe** | Trace waterfall, metrics, evaluations, and optional Langfuse comparisons |
| **System** | Deployment info, capabilities, registry, approvals, schedules, queue jobs |
| **Control Plane** | Connections, Fleet board, Operations, Configuration Diff (plus accounts/RBAC/audit/services in Managed mode) |

![Weekly Digest workflow displayed from the AgentOS runtime with three agent steps](docs/screenshots/example-workflow.png)

---

## Restricted / Offline Builds

Requires Node.js 20+ and Yarn 4.13.0 (Node.js 22.6+ for TypeScript unit tests):
- Set `YARN_NPM_REGISTRY_SERVER` to an approved internal npm mirror.
- For a pre-populated offline cache, set `YARN_ENABLE_NETWORK=0` and `COREPACK_ENABLE_NETWORK=0`.
- Override Docker build args `AGENT_UI_NODE_IMAGE` and `AGENT_UI_RUNTIME_IMAGE` to use approved base images.

## Troubleshooting

| Symptom | What to Check |
| --- | --- |
| Startup fails with `Unsupported CONTROL_PLANE_*` | Check spelling of `CONTROL_PLANE_MODE`, `CONTROL_PLANE_CONFIG_MODE`, or `CONTROL_PLANE_TENANT_RBAC_MODE`. Unknown values fail fast and never fall back. |
| `Vault is unavailable` or `503` in Managed mode | Verify `VAULT_ADDR` reachability, AppRole `role_id`/`secret_id` validity, and confirm the token is **not** a root token. Setting `VAULT_ADDR` disables static DB fallback. |
| Login succeeds locally but immediately loops back to login | On local HTTP (`127.0.0.1`), set `CONTROL_PLANE_INSECURE_LOCAL_COOKIE=true`. Keep `false` behind HTTPS in production. |
| `Unreachable` in Direct mode | Verify browser reachability to the AgentOS URL, CORS headers allowing the UI origin, and no HTTPS→HTTP mixed-content block. |
| HTTP `401` or `403` | For `401`, check the token (or Vault KV path in Managed mode; note a missing KV secret returns `404` → `null`). For `403`, verify role/scope permissions. |
| Tokens disappear on reload | Expected in Direct mode (in-memory only). Re-enter tokens, import an encrypted backup, or switch to Managed mode + Vault. |
| Queue / Knowledge / Metrics marked unavailable | Check **System → Capabilities** for that runtime/database. Click **Recheck** after enabling the service. |

## Development & Testing

```sh
yarn run typecheck
yarn run lint
node --experimental-strip-types --test tests/*.test.mjs
```

See [docs/testing.md](docs/testing.md) and [CONTRIBUTING.md](CONTRIBUTING.md) for browser tests, mock isolation checks, and release verification.

## License

This fork is based on [agno-agi/agent-ui](https://github.com/agno-agi/agent-ui) and is distributed under the original [MIT License](LICENSE).

**Copyright (c) 2025 Agno**

Include the copyright notice and permission notice in all copies or substantial portions of the software. The [LICENSE](LICENSE) file contains the full permission notice and warranty disclaimer.
