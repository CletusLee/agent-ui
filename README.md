# Agent UI

This project is a modified version of [Agno’s original Agent UI](https://github.com/agno-agi/agent-ui). It retains Agno’s [MIT license](LICENSE) and copyright notice.

Use one browser tab to switch between AgentOS deployments, chat with agents and teams, inspect workflows, and trace a failed run. This fork adds a **Control Plane** for managing connections, checking operations and comparing configurations across deployments.

[Quick start](#quick-start) · [Deployment Guide (Direct vs. Managed)](#deployment-guide-direct-without-backend-vs-managed-with-backend) · [Managed Control Plane](#managed-control-plane-enterprise-mode) · [Connect two instances](#switch-between-two-live-agentos-instances) · [Investigate a run](#investigate-a-run) · [Workspace guide](#workspace-guide) · [License](#license)

Agent UI runs as a standalone frontend. Bring any compatible AgentOS endpoint, or try the built-in demo without a backend. The screenshots use example data.

![Two local profiles in Control Plane with Local B active and Local A available](docs/screenshots/example-connections.png)

*The header shows where the next request will go. Selecting a row shows its checks. Choose **Switch** to make that connection active.*

## Native AgentOS compatibility

On 2026-12-13 we updated the standalone frontend with the **Metadata Provider** architecture (`src/providers/`, `PROV-01`–`PROV-10`) and verified bidirectional independence without patching AgentOS. Native **Agno 3.2.1** and **Agno 2.9.0** servers with zero `/factory/*` routes were verified end-to-end across single-side startup/shutdown, cross-version switching (`3.2.1 ↔ 2.9.0`), frontend-derived Workflow references (`DerivedMetadataProvider`), static **Metadata Manifest v1** snapshots, **Work Item** selection (local JSON, server URL/file, GitHub/GitLab/Jira), and server-side **Langfuse v3** A/B comparison (`/api/providers/langfuse/*`). Earlier baseline verification on [revision 9c000b7](https://github.com/CletusLee/agent-ui/commit/9c000b73267256e3d37e920644821b3d0f560d22) also remains preserved.

Optional extensions and external providers are configured per connection in **Control Plane → Connections → Metadata & Provider Sources** and default to **Native / Derived only**. Native `403` restrictions cannot be bypassed by supplementary sources, and third-party secrets stay on the Next.js server (`src/app/api/providers/`). See the [compatibility matrix and test instructions](docs/native-agentos.md) and the [Provider migration & deployment guide](docs/providers-migration.md) for deployment modes, trust boundaries, and rollback steps.

Open **System → Capabilities** to see which operations are available for the current connection and why an entry may be missing. **Re-check** refreshes the connection and clears previous observations. Open the workspace to check its current data. The supported and verified target for this release is Agno 3.2.1. External Trace pages and links to existing production runs were not verified.

## Optional services and restricted networks

The examples below use synthetic AgentOS responses. When the current AgentOS
reports that Durable Queue is not configured, **Overview** omits its count
while the other available sections remain usable. A blank or failed response is
not presented as zero; an explicitly returned empty queue can show zero.

![Overview without a Queue count while other deployment sections remain available](docs/screenshots/net/overview-without-queue.png)

**Control Plane → Operations** and an existing **System → Durable Queue** link
explain that the service is not enabled. Select **重新檢查** (Re-check) after
the operator enables it. Queue jobs are requested only when expanded; a jobs
permission error does not remove readable Queue statistics. The same notice is
available on [a narrow screen](docs/screenshots/net/queue-unavailable-375.png).

![Operations explains that Durable Queue is not enabled and offers Re-check](docs/screenshots/net/queue-unavailable.png)

![System Durable Queue deep link explains the unavailable service](docs/screenshots/net/system-queue-unavailable.png)

Knowledge, Metrics and Traces keep configuration evidence for each selected
database. If one database is not configured, switch to another database or
use **重新檢查** after its configuration changes.

![Knowledge unavailable for one selected database with a re-check action](docs/screenshots/net/knowledge-database-unavailable.png)

![Metrics unavailable for one selected database while the database selector remains available](docs/screenshots/net/metrics-database-unavailable.png)

An isolated source failure has its own retry. If the connection itself cannot
be reached, the header shows **Unreachable** and one connection notice offers
**重新檢查連線** (Re-check connection). Feature availability and diagnostics
are specific to the selected connection.

![Overview showing the connection unavailable notice and re-check action](docs/screenshots/net/connection-offline.png)

Geist and DM Mono are bundled with the frontend. If a local font cannot load or
does not contain a character, the browser uses the configured system font
fallbacks, including Traditional Chinese fonts where installed.

## Managed Control Plane (Enterprise Mode)

Agent UI ships as one Next.js application supporting two deployment-controlled modes via `CONTROL_PLANE_MODE`:

| Mode | Required Services | Behavior |
| --- | --- | --- |
| **`direct` (default)** | Agent UI frontend only (zero DB, zero Vault, zero AgentOS required) | No login wall, zero `/api/control-plane/v1/*` requests (routes return `404`), browser connects directly to user-managed AgentOS URLs. |
| **`managed`** | Agent UI + PostgreSQL (`agent_control_plane`) + HashiCorp Vault (AppRole dynamic DB leases + on-demand KV tokens) | Retains all 9 existing workspaces (`Overview`, `Chat`, `Workflows`, `Runs`, `Agents`, `Tools`, `Data`, `Observe`, `System`) routed through the RBAC-enforced Managed proxy, and adds enterprise tabs in **Control Plane**. |

### Key Capabilities
- **Authentication & Sessions**: One-time restricted CLI (`scripts/cp-bootstrap-admin.mjs`) creates the first Platform Admin with salted **Argon2id** hashes (no hardcoded default password, no public signup; normal restarts require zero admin or static DB passwords). Includes login rate limiting (`429`), `HttpOnly`/`SameSite=Lax` session cookies, CSRF protection, cross-tab logout sync, and pluggable `AuthProvider` / `AuthzProvider` interfaces for enterprise SSO & policy engines.
- **PostgreSQL & Vault Isolation**: Versioned migrations (`scripts/cp-migrate.mjs`, `db/migrations/`) with separated `cp_migrator` / `cp_app` / `agno_app` roles (no superuser). Vault issues short-lived dynamic PostgreSQL leases and reads upstream AgentOS tokens on-demand only after authorization. Unused optional integrations (Grafana/Tempo, ELK/Loki, Langfuse, Git/Jira, SMTP/Webhook) are never probed on page load.
- **5 Fixed Roles & 12 Default-Deny Sensitive Actions**: `Platform Admin`, `Team Admin`, `Developer`, `Operator`, `Viewer` scoped by team, environment (`DEV`/`UAT`/`PROD`), and per-runtime overrides. Sensitive operations (`agent.instructions.read`, `session.read.*`, `trace.read`, `trace.payload.read`, `knowledge.*`, `memory.*`, `data.export`, `approval.decide`) are default-deny and granted explicitly per scope.
- **Multi-AgentOS Registry & Managed Proxy**: Approved server-side endpoint & credential references (`service_account` or `per_team`), optimistic concurrency (`409` on stale revision), 3-step checks (`/health` → `/info` → `/config`), prompt/trace redaction, and upstream `401` isolation.

### Control Plane Screenshots (Managed Mode)

#### Managed Login
![Managed Control Plane login screen](docs/screenshots/managed/managed-login.png)

#### Multi-AgentOS Management (3.2.1 & 2.9.0)
![Control Plane AgentOS Management showing Factory DEV 3.2.1 and Native UAT 2.9.0](docs/screenshots/managed/managed-fleet.png)

*Selecting a runtime in **AgentOS 管理** or the header/sidebar switcher routes all 9 workspaces through the Managed RBAC proxy with Vault credentials.*

#### Accounts, Teams & Role Bindings
![Control Plane Accounts and Permissions management](docs/screenshots/managed/managed-access.png)

#### Sanitized Audit Log & Service Configuration
| Audit Events (`操作紀錄`) | Service Status (`服務設定`) |
| --- | --- |
| ![Control Plane Audit Events](docs/screenshots/managed/managed-audit.png) | ![Control Plane Services Status](docs/screenshots/managed/managed-services.png) |

### Multi-AgentOS Fleet Monitoring & Scale UI (`FLT-01`–`FLT-08`)

Both **Managed** and **Direct** modes support monitoring many AgentOS instances at once while keeping interactive workspaces (`Overview`, `Chat`, `Workflows`, `Runs`, `Agents`, `Tools`, `Data`, `Observe`, `System`) focused on a single active runtime:

- **Fleet Status Aggregation & Controlled Batch Checks**:
  - **Managed mode** adds `GET /api/control-plane/v1/fleet/summary` and `POST /api/control-plane/v1/fleet/refresh` (with CSRF and `429` sliding-window throttle), aggregating authorized enabled runtimes with a server-side concurrency cap (default `6`, max `10`), per-host `5s` timeout, `20s` TTL cache + single-flight coalescing, upstream `401` isolation, and `NET-04/05` Queue `503` suppression. `GET /api/control-plane/v1/runtimes` uses batch RBAC authorization (zero N+1) and server-side pagination (`25 / 50`).
  - **Direct mode** stays zero-backend and zero-polling on load, adding manual **Check visible (max 4)** / **Check pinned** controlled batch checks (skipping missing-token hosts) with one-click **Cancel all**.
- **Scale-Ready UI (4 Key Upgrades)**:
  1. **Searchable & Pinned Switcher**: Topbar and sidebar `Select AgentOS` popover with sticky search input, environment pills (`ALL / PROD / UAT / DEV / LOCAL`), **Pinned** (max 5) & **Recent** (max 3) sections, bounded scroll height, and sticky bottom management footer.
  2. **Pagination & Sticky Detail Pane**: Server pagination in Managed (`25 / 50`) and client pagination in Direct (`> 20` connections) paired with a desktop `sticky` right detail panel so deep list scrolling never loses context.
  3. **Three Fleet View Modes**: Switch between **Split + Sticky Detail**, **Overview Table**, and **Status Cards** with opt-in foreground auto-refresh (`30s`, pauses when tab is hidden).
  4. **Fault-First Sorting & Collapsible Grouping**: Surfaces `offline / error / unauthorized / missing_credential` hosts first, with collapsible grouping by Environment or Team and zero horizontal overflow on `375 px` mobile screens.

#### Managed Fleet Status Board (Split + Sticky Detail & Overview Table)
![Managed Fleet Status Board in Split + Sticky Detail view with 28 runtimes](docs/screenshots/fleet-managed-split-1440.png)

![Managed Fleet Status Board in Multi-Runtime Overview Table view](docs/screenshots/fleet-managed-table-1440.png)

#### Direct Multi-Connection Fleet UI & Searchable Pinned Switcher
| Direct Mode (24 Connections, Zero Backend) | Searchable & Pinned Switcher Popover |
| --- | --- |
| ![Direct Mode Control Plane with 24 connections, KPI strip, and Sticky Check panel](docs/screenshots/fleet-direct-1440.png) | ![Upgraded Select AgentOS popover with search, env pills, pinned items, and sticky footer](docs/screenshots/fleet-switcher-1440.png) |

*Mobile narrow-screen view (`375 px`, zero horizontal overflow): [fleet-managed-375.png](docs/screenshots/fleet-managed-375.png).*

## Deployment Guide: Direct (Without Backend) vs. Managed (With Backend)

The same Agent UI build supports both **backend-less (`direct`)** and **enterprise backend (`managed`)** deployments. The mode is controlled strictly at startup by the `CONTROL_PLANE_MODE` environment variable (unknown values fail fast and never fall back to `direct`).

### Option A: Deploy Without Backend (`CONTROL_PLANE_MODE=direct`, Default)

Use this mode when you only want the standalone frontend connecting directly from the user's browser to one or more AgentOS servers. **Zero database, zero Vault, and zero login wall** are required; all `/api/control-plane/v1/*` endpoints return `404`.

**1. Standalone Node.js (local or VM)**
```sh
yarn install --immutable
yarn build
CONTROL_PLANE_MODE=direct yarn start   # default if omitted; listens on port 3000
```

**2. Docker Compose (UI-only single container)**
```sh
docker compose -f pocs/agno/docker-compose.ui-only.yml up --build
```
*(Optional: override port with `AGENT_UI_PORT=3000`.)*

---

### Option B: Deploy With Backend (`CONTROL_PLANE_MODE=managed`)

Use this mode for multi-user teams requiring login, 5-role RBAC, centralized AgentOS Registry, Vault-managed service tokens, controlled proxy, and server-side Fleet aggregation (`/api/control-plane/v1/fleet/summary`).

**Step 1 — Run versioned PostgreSQL migrations** (uses a dedicated migration role; idempotent):
```sh
CONTROL_PLANE_MIGRATION_URL="postgresql://cp_migrator:<password>@<db-host>:5432/agent_control_plane" \
CONTROL_PLANE_APP_ROLE="cp_app" \
node scripts/cp-migrate.mjs
```

**Step 2 — Bootstrap the first Platform Admin** (one-time CLI; fails if an admin already exists; no default password):
```sh
CONTROL_PLANE_DATABASE_URL="postgresql://cp_app:<password>@<db-host>:5432/agent_control_plane" \
BOOTSTRAP_ADMIN_PASSWORD="<strong-password-min-12-chars>" \
node scripts/cp-bootstrap-admin.mjs --username admin --display-name "Platform Admin"
```

**Step 3 — Start the Managed server**

- **Docker Compose with external enterprise Vault** (recommended for production):
  ```sh
  # Provide VAULT_ADDR, AppRole files in CP_SECRETS_DIR, and runtime-options.json in CP_CONFIG_DIR
  docker compose -f pocs/agno/docker-compose.managed.yml up -d --build
  ```
- **Docker Compose with local Vault container** (for local / staging evaluation):
  ```sh
  docker compose -f pocs/agno/docker-compose.managed.yml --profile local-vault up -d --build
  ```
- **Standalone Node.js with PostgreSQL** (dev/test without Vault):
  ```sh
  CONTROL_PLANE_MODE=managed \
  CONTROL_PLANE_DATABASE_URL="postgresql://cp_app:<password>@127.0.0.1:5432/agent_control_plane" \
  CONTROL_PLANE_RUNTIME_OPTIONS_FILE="/path/to/runtime-options.json" \
  CONTROL_PLANE_INSECURE_LOCAL_COOKIE=true \
  yarn start
  ```
  *(Set `CONTROL_PLANE_INSECURE_LOCAL_COOKIE=true` **only** for local HTTP `127.0.0.1`; always leave `false` behind HTTPS in production.)*

### Environment Variables Quick Reference

| Variable | Direct (`direct`) | Managed (`managed`) | Purpose |
| --- | --- | --- | --- |
| `CONTROL_PLANE_MODE` | `direct` (default) | `managed` (required) | Selects standalone frontend vs. enterprise Control Plane backend. |
| `VAULT_ADDR`, `VAULT_ROLE_ID_FILE`, `VAULT_SECRET_ID_FILE`, `VAULT_DB_ROLE` | Unused | Required (with Vault) | AppRole auth for short-lived dynamic PostgreSQL leases & on-demand KV upstream tokens. |
| `CONTROL_PLANE_DB_HOST`, `CONTROL_PLANE_DB_PORT`, `CONTROL_PLANE_DB_NAME` | Unused | Required (with Vault DB) | Target PostgreSQL database when using Vault dynamic DB leases. |
| `CONTROL_PLANE_DATABASE_URL` | Unused | Optional fallback (non-Vault) | Direct PostgreSQL DSN for local/test setups without Vault Database secrets engine. |
| `CONTROL_PLANE_RUNTIME_OPTIONS_FILE` (or `CONTROL_PLANE_RUNTIME_OPTIONS`) | Unused | Recommended | Approved server-side AgentOS endpoints & Vault credential reference allowlist. |
| `CONTROL_PLANE_AUTH_PROVIDER` / `CONTROL_PLANE_AUTHZ_PROVIDER` | Unused | Optional (default `postgres`) | Switch between built-in PostgreSQL or enterprise SSO / external policy adapters. |
| `CONTROL_PLANE_FLEET_CONCURRENCY` | Unused | Optional (default `6`, max `10`) | Max parallel upstream probes during `GET /fleet/summary` and `POST /fleet/refresh`. |
| `CONTROL_PLANE_FLEET_TIMEOUT_MS` / `CONTROL_PLANE_FLEET_CACHE_TTL_MS` | Unused | Optional (`5000` / `20000`) | Per-runtime probe timeout and short-lived server-side Fleet aggregation cache TTL. |

## Quick start

**Already running AgentOS?** Start this frontend, open Connections and enter your server URL. By default the client uses native APIs only. For a runnable server with one agent, team and workflow, see the [native example and compatibility matrix](docs/native-agentos.md).

Use Node.js 20+ and Yarn 4.13.0. The frontend uses Next.js, TypeScript and Tailwind CSS. Clone this fork to get the Control Plane and the other workspaces shown here.

For a restricted network, prepare Yarn 4.13.0 with Corepack in advance and set
`YARN_NPM_REGISTRY_SERVER` to an approved npm mirror. For a fully prepared
offline Yarn cache, a non-routable placeholder URL may be used together with
`YARN_ENABLE_NETWORK=0`. Set `COREPACK_ENABLE_NETWORK=0` to prevent Corepack downloads. CI uses a
self-hosted runner with those prerequisites and an approved registry variable.
The runner also needs Node 22.6 or newer for the TypeScript unit tests.
The POC image build also requires `AGENT_UI_NODE_IMAGE` to name an approved
Node image containing the prepared Corepack Yarn cache, and
`AGENT_UI_RUNTIME_IMAGE` to name an approved clean Node runtime image. Its
source comes from this checkout; it does not fetch Git or install system
packages during the build, and the prepared global cache is excluded from the
runtime stage.

```sh
git clone https://github.com/CletusLee/agent-ui.git
cd agent-ui
yarn install --immutable
yarn dev
```

Open [Control Plane](http://localhost:3000/?view=control). For live requests, the browser must be able to reach AgentOS, and AgentOS must allow the UI origin through CORS. The client has been tested with Agno 3.2.1. Available features depend on the endpoints and permissions your server provides.

| Goal | Command | What to expect |
| --- | --- | --- |
| Connect to your own AgentOS | `yarn dev` | **Direct** on port 3000 sends requests to the selected base URL. |
| Explore without a backend | `yarn dev:mock` | Open [the isolated demo](http://127.0.0.1:3198/?view=control). Look for **MOCK DEVELOPMENT MODE** and **Simulated**. |
| Run the production build | `yarn build` then `yarn start` | Stop the dev server on port 3000 first. Production uses Direct connections. |

In the demo, try **Test scenarios** to simulate a missing credential, a denied request or an offline deployment. Chat replies are simulated. Use sample data only. The demo runs without a model, database or real token.

## Connecting to your AgentOS

1. In **Control Plane → Connections**, choose **Add AgentOS**. Enter a name, environment and base URL. For local development, choose **LOCAL** and use a loopback address such as `http://127.0.0.1:7777`. Use HTTPS for remote deployments and for **PROD**.
2. Paste the AgentOS token without the `Bearer` prefix, or select **Connect without a token** for a public server. Leave **Optional /factory endpoints** unchecked unless you know which extensions your server provides. **Test connection** checks the draft while keeping the current workspace active. **Save** also works offline.
3. Choose **Save & switch**. Check the active name in the header and click the **Direct** badge to review the destination and latest results.

| Check | What it tells you |
| --- | --- |
| Health · `GET /health` | The browser reached the health endpoint. |
| Runtime · `GET /info` | The server reported its runtime version. |
| Configuration · `GET /config` | The selected credential could read the configuration. This earns the **Connected** status. Send a short Chat message to test model access separately. |

**Available** records a successful check for an inactive profile. Switching clears deployment-specific selections and stops receiving the old stream in the browser. A remote run can continue. Use **Stop** before switching if you need to cancel it.

### Switch between two live AgentOS instances

One connection is enough for everyday use. To compare deployments, add a second profile in **Connections**. Each profile has its own URL, environment and in-memory token.

1. Choose **Add AgentOS** for each server, or import [two sample LOCAL profiles](docs/agentos-connections.json). The file uses `http://127.0.0.1:7777` for **Local A** and `http://127.0.0.1:8888` for **Local B**. Both addresses are examples. Importing saves settings only and starts no services.
2. Review the URLs and edit them to match servers you trust. Choose **Add token** for each profile and enter the credential for that server.
3. Switch from **Local A** to **Local B**. Check the header and the URL in **Operations** before sending a message. Switch back to return to the first server.

Session visibility depends on how your servers store data and authorize access. Two profiles can point to the same server or share a database.

### Back up connections

**Export → Download JSON** saves every profile’s ID, name, environment and base URL. Tokens stay in memory in the current tab and clear on reload. For a portable copy with credentials, choose **Include tokens in an encrypted backup** and confirm a password of at least 12 characters. Keep the password separately. Encryption requires localhost or HTTPS.

Review the [import preview](docs/screenshots/example-import.png) before confirming. The UI keeps existing settings and tokens, skips conflicts and lets you choose when to connect. To remove credentials while keeping profiles, use **Clear all tokens**.

## Compare two deployments

In **Control Plane → Configuration Diff**, choose a scope and select **Capture & keep A**. Switch to another AgentOS in the header and choose **Capture B**. Search for a component or tool, then expand its row to inspect the fields and references.

![Configuration Diff showing the Research Agent settings on Local A and Local B](docs/screenshots/example-diff.png)

*Expand Research Agent to see which model each deployment uses. **Unknown** means there is too little information to compare a field.*

Only snapshot A survives a switch. Reloading clears both snapshots. They exclude prompts and credentials and describe current settings. Use run history to investigate what happened during an earlier execution.

## Search and saved views

Press **Ctrl+K** or **⌘K** to search names and IDs already loaded for the active connection. Use the arrow keys and **Enter** to open a result. For an exact lookup, choose **Find Run ID** or **Find Trace ID** and supply the requested scope.

![Search results for digest on Local B](docs/screenshots/example-search.png)

*Searching for `digest` finds the Weekly Digest workflow. The footer lists resources the tab has yet to load.*

For a recurring investigation, set filters in **Runs** or **Observe → Traces / Metrics**, then choose **Save view**. Open **My views** to pin, rename, update or share a view. Filters belong to a connection. A shared link asks the recipient to confirm a destination, and a restored Runs view requires a session selection.

## Workflows

Choose a workflow and open **Graph** or **Step list**. Select a node to see its type, reference and neighboring steps. Use **Expand canvas** for larger graphs. Choose a database, session and run to overlay recorded results on the definition.

![Weekly Digest workflow displayed from the AgentOS runtime with three agent steps](docs/screenshots/example-workflow.png)

*Weekly Digest collects sources, drafts a summary and reviews the result. The graph uses the AgentOS runtime response. The server in this example has no extended workflow definition.*

Use **Run workflow** to preview the request before starting an execution. See [workflow and agent details](docs/workflow-explorer.md) for the runtime endpoints and optional metadata.

## Investigate a run

1. Start in **Control Plane → Operations**. Check the deployment URL, database and refresh times. **Needs attention** samples the latest parent run from up to five recently updated sessions. Approvals, queue statistics and schedules cover the deployment.
2. Open **Runs** for the full history available to your credential. Select a session and parent run, then choose **Compare runs**. Pick a baseline for the same component and database. Inspect status, duration, tokens, step attempts and tool errors.
3. Follow **View traces** when available. Verify the run and session IDs before inspecting the relevant span.

![Operations on Local B showing two queued jobs](docs/screenshots/example-operations.png)

*Local B reports two queued jobs. Choose **View jobs** for details. A dash indicates that the server supplied no count.*

### Observe

Use **Traces** to follow a request through its spans. **Metrics** shows activity and usage over time. **Evaluations** lets you inspect recorded results. Read-only Langfuse comparisons require an optional backend integration.

The trace waterfall shows the timing of each span. Select a span to inspect its details, then use **Metrics** to check whether the issue also appears across a longer period.

## Workspace guide

| Workspace | What you can do |
| --- | --- |
| Overview | Check deployment health, component counts and recent activity. |
| Chat | Stream an agent or team conversation and reopen a saved session. |
| [Workflows](#workflows) | Inspect branches, launch a workflow and review step outcomes. |
| [Runs](#investigate-a-run) | Filter session history, inspect errors and compare executions. |
| Agents | Inspect runtime settings, team membership and available workflow references. |
| Tools | Explore tool schemas, skills and model usage when available. |
| Data | Browse available knowledge, memory, learnings and files. |
| [Observe](#observe) | Investigate traces, metrics and evaluations. |
| System | Review deployment details, registry records, approvals, schedules and queue jobs. |
| [Control Plane](#connecting-to-your-agentos) | Manage profiles, monitor operations and compare configuration snapshots. |

### Mobile layouts

At 375 px, use the connection list to check the active profile and the full-width editor to review a new destination.

| Connections | Add AgentOS |
| --- | --- |
| ![Mobile list with two local connections](docs/screenshots/example-mobile.png) | ![Mobile Add AgentOS form](docs/screenshots/example-editor.png) |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Unreachable | Verify the URL from the browser, the allowed CORS origin, TLS and mixed-content restrictions. The browser contacts the selected URL directly. |
| HTTP 401 or 403 | Re-enter the token for a 401. For a 403, check access to that specific resource. |
| Missing data or HTTP 404 | Confirm the selected deployment, database and endpoint. Check which [optional endpoints](docs/workflow-explorer.md#optional-endpoints) your server implements. |
| Profiles remain but tokens disappear | Reloading clears in-memory credentials. Choose **Add token** or import your encrypted backup. |

## Development

Run `yarn run typecheck` and `yarn run lint`. With Node.js 22.6+ you can also run the TypeScript tests directly.

```sh
node --experimental-strip-types --test tests/*.test.mjs
```

See the [browser testing guide](docs/testing.md) and [Provider migration & release guide](docs/providers-migration.md) for isolated scenarios (`tests/provider-browser.mjs`), mock separation checks, and release verification. Read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting changes.

## License

This fork is based on [agno-agi/agent-ui](https://github.com/agno-agi/agent-ui) and is distributed under the original [MIT License](LICENSE).

**Copyright (c) 2025 Agno**

Include the copyright notice and permission notice in all copies or substantial portions of the software. The [LICENSE](LICENSE) file contains the full permission notice and warranty disclaimer.
