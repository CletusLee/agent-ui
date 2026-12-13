# Provider Architecture, Migration & Release Guide

Agent UI separates **core AgentOS runtime operations** from **supplementary metadata and integrations** through a unified `MetadataProvider` interface (`src/providers/`). You can connect Agent UI to an unmodified **Agno 3.2.1** AgentOS server with zero `/factory/*` patches, and optionally layer in design manifests, work items, Langfuse A/B comparisons, or GitHub/GitLab/Jira integrations per connection.

## 1. Capability Comparison by Mode

| Capability | Mode A: Native + Derived | Mode B: Native + Manifest v1 | Mode C: Legacy `/factory/*` | Mode D: Server Providers |
| --- | --- | --- | --- | --- |
| Agents, Teams, Workflows lists & runtime details | Native `GET /agents`, `/teams`, `/workflows`, `/{id}` | Same native runtime + Manifest design fields | Same native runtime + `/factory/agents/{id}`, `/teams/{id}`, `/workflows/{id}` | Same native runtime + optional GitHub/GitLab Manifest |
| Workflow reverse references (on Agent/Team details) | Frontend Derived (`GET /workflows` + `GET /workflows/{id}`, max 4 concurrent, coverage badge) | Manifest `workflows` collection | `/factory/workflows/{id}` | GitHub/GitLab Manifest |
| Chat, Workflow execution, Sessions, Runs, Traces, Metrics, Evaluations | Native AgentOS endpoints only | Native AgentOS endpoints only | Native AgentOS endpoints | Native AgentOS endpoints |
| Definition revision | Runtime version only (`GET /info`) | Manifest `revision` + `MatchStatus` (`Matched` / `Outdated` / `Unverified` / `Missing`) | `GET /factory/revision` | GitHub/GitLab Manifest |
| Skills catalog | Runtime tools & models in **Tools** | Manifest `skills` collection | `GET /factory/catalog` | GitHub/GitLab Manifest |
| Work item selection in Workflow Launcher | Manual message input & request preview | Manual message input (or Local Work Items JSON) | `GET /factory/work-items` + optional `X-Agno-*` headers | Local JSON, Server URL/file, GitHub Issues, GitLab Issues, Jira Issues |
| Langfuse A/B comparison | Disabled (Native Evaluations & Run Compare remain active) | Disabled (Native Evaluations & Run Compare remain active) | `GET /factory/experiments/runs` | UI Server `/api/providers/langfuse/*` |

## 2. Permissions, Trust Boundaries & Failure Isolation

- **Native Bearer token isolation**: Native AgentOS Bearer tokens are held in tab memory and sent **only** to the active normalized `baseUrl`. They are never persisted to `localStorage`, never sent to `/api/providers/*`, and never included in Manifests or diagnostics.
- **Third-party secrets stay on the UI server**: `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `GITHUB_TOKEN`, `GITLAB_TOKEN`, and `JIRA_API_TOKEN` are read exclusively by Next.js Route Handlers under `src/app/api/providers/`. Browser bundles never import or receive these keys.
- **No 403 bypass**: If native AgentOS returns `HTTP 403` for a component detail, Agent UI withholds supplementary Manifest or Legacy fields for that restricted resource.
- **No cross-source 401 revocation**: A `401` from Langfuse, GitHub, GitLab, Jira, or a work-item provider only marks that provider restricted/unavailable and **never** revokes the active AgentOS Bearer token.
- **No silent fallback**: Each of the 7 supplementary categories uses the explicit source selected for that connection. If a selected source is unconfigured or fails, native features continue working and the UI reports the exact source status without silently switching to another provider or account.
- **No unverified execution headers**: By default, `WorkItemsProvider` populates only the standard `message` form field on `POST /workflows/{id}/runs`. Custom `X-Agno-Work-Id` / `X-Agno-Scenario-Id` headers are sent only when legacy `/factory/work-items` mode is selected or the user explicitly enables **Send Factory context headers** in **Control Plane → Connections → Metadata & Provider Sources**.

## 3. Deployment Topologies

### Mode A: Pure Native (Browser Direct)

- **Cost**: Single Next.js frontend process (no Python Lab, no database, no Factory routes, no third-party keys).
- **Steps**:
  1. `pnpm install --frozen-lockfile`
  2. `pnpm build && pnpm start` (or `pnpm dev` for local development)
  3. Open `/?view=control`, add your AgentOS URL and token (or opt into public access), and keep all sources set to **Native / Derived only**.

### Mode B: Native + Metadata Manifest v1

- **Cost**: Pure frontend + static JSON export from your definition owner (no extra runtime service).
- **Steps**:
  1. Export a Manifest v1 JSON matching [`docs/examples/manifest-v1.example.json`](examples/manifest-v1.example.json):
     - Required fields: `schema_version` (`"1.0"`), `deployment_id`, `revision`, `generated_at` (ISO-8601 UTC).
     - Optional collections: `agents`, `teams`, `workflows`, `skills` (omit a collection if not exported; empty `[]` denotes an empty snapshot).
     - Example Factory POC exporter: `python -m integration.export_manifest --output manifest-v1.json`.
  2. In **Control Plane → Connections → Metadata & Provider Sources**, import the JSON file (or fetch from a controlled HTTPS/loopback URL).
  3. Switch desired categories (**Agent definitions**, **Team definitions**, **Workflow definitions**, **Definition revision**, **Skills catalog**) to **Metadata Manifest v1**.
  4. Review the alignment badge: `Unverified` indicates valid design metadata without a trusted deployment revision check; `Matched` requires both `deployment_id` and `revision` to be confirmed by a trusted deployment record.

### Mode C: Mixed Legacy Migration

- Keep existing `/factory/*` routes running on AgentOS while migrating one category at a time:
  1. In **Connections**, select a connection and open **Metadata & Provider Sources**.
  2. Switch one category (for example **Workflow definitions** → **Native / Derived only** or **Skills catalog** → **Metadata Manifest v1**).
  3. Verify the affected workspace (**Agents**, **Workflows**, **Tools → Skills**, or **Overview**) and check **System → Capabilities → Provider & metadata sources**.
  4. Repeat category by category until all `/factory/*` extensions can be retired.

### Mode D: Server-Side Providers (Langfuse / Work Items / GitHub / GitLab / Jira)

Configure server-side environment variables on the Next.js UI server (never `NEXT_PUBLIC_*`):

| Provider | Environment Variables |
| --- | --- |
| Provider Auth (optional) | `AGENT_UI_PROVIDER_TOKEN` (if set, clients must supply matching bearer/header) |
| Langfuse (PROV-08) | `LANGFUSE_BASE_URL` (or `LANGFUSE_HOST`), `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, optional `LANGFUSE_PUBLIC_URL`, `LANGFUSE_ALLOWED_PROJECTS`, `LANGFUSE_POC_FILTER` |
| Work Items Service (PROV-07) | `AGENT_UI_WORK_ITEMS_URL` (and optional `AGENT_UI_WORK_ITEMS_TOKEN`) or `AGENT_UI_WORK_ITEMS_FILE` |
| GitHub (PROV-10) | `GITHUB_TOKEN`, `GITHUB_ALLOWED_REPOS` (comma-separated `owner/repo`), optional `GITHUB_API_URL`, `GITHUB_DEFAULT_REPO` |
| GitLab (PROV-10) | `GITLAB_TOKEN`, `GITLAB_ALLOWED_PROJECTS` (comma-separated project paths/IDs), optional `GITLAB_BASE_URL`, `GITLAB_DEFAULT_PROJECT` |
| Jira (PROV-10) | `JIRA_BASE_URL`, `JIRA_EMAIL`, `JIRA_API_TOKEN`, `JIRA_ALLOWED_PROJECTS` (comma-separated keys), optional `JIRA_DEFAULT_PROJECT` |

Then in **Control Plane → Connections → Metadata & Provider Sources**:
- Set **Experiments (Langfuse A/B)** to **Configured Provider** (and optional Langfuse Project Binding).
- Set **Work items** to **Configured Provider**, choose the source (`Local JSON`, `UI Server`, `GitHub Issues`, `GitLab Issues`, or `Jira Issues`), and supply the allowlisted repository/project target.

## 4. Rollback Procedure

Every source change is per-connection and reversible without modifying AgentOS, databases, or stored definitions:

1. **Revert a single category to Legacy**: In **Control Plane → Connections → Metadata & Provider Sources**, switch the category back to **Legacy /factory/\*** (this automatically re-enables the matching `/factory/*` opt-in).
2. **Revert a category to Native-only**: Switch the category to **Native / Derived only**. In-flight reads are cancelled and no further supplementary requests are sent.
3. **Remove a Manifest or Work Items snapshot**: Click **Remove** / **Clear** in **Metadata & Provider Sources**. Removing a connection purges all associated preferences, bindings, and cached manifests.

## 5. Release Verification Checklist

Run from the `agent-ui-delivery` root:

```sh
node scripts/check-direct-build.mjs --source
pnpm run typecheck
pnpm run lint
node --experimental-strip-types --test tests/*.test.mjs
pnpm build
node scripts/check-direct-build.mjs
```

For end-to-end Chrome verification against the production build and an isolated native AgentOS server:

```sh
# Start `pnpm start -- -H 127.0.0.1 -p 3219` in another terminal, then:
node tests/provider-browser.mjs
```
