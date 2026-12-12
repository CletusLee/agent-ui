# Agent UI

Agent UI is a Next.js, Tailwind CSS and TypeScript client for AgentOS. Use one tab to work with multiple deployments, including separate identities on the same URL.

## Control Plane · 2026-12-12

### Know where messages go

Run these commands in this checkout after `pnpm install --frozen-lockfile` with pnpm 9.15.5.

| Command | Open | What the header means |
| --- | --- | --- |
| `pnpm dev` | [Direct development](http://localhost:3000/?view=control) | **Direct** sends requests to the selected URL. An empty list offers Add AgentOS and Import. |
| `pnpm build` followed by `pnpm start` | [Production](http://localhost:3000/?view=control) | **Direct** uses the same checks. Click the badge for the destination and last results. Connected means the current credential could read valid configuration. Model replies are unverified. |
| `pnpm dev:mock` | [Local demonstration](http://127.0.0.1:3198/?view=control) | The orange **MOCK DEVELOPMENT MODE** banner and **Simulated** badge identify a separate, browser-only example workspace. Use the exact loopback address. |

In the demonstration, choose **Test scenarios** for healthy, missing credentials, 401, 403 or offline responses. Open **Chat** to try a message. Replies carry **SIMULATED**. Use sample text only. The five addresses are labels. There is no credential input, import or export. **Reset examples** or reload to discard changes and conversations. No AgentOS, model, proxy or database is required. To return to Direct, close the demo tab, stop it with Ctrl+C and open port 3000. Restart the demo after source edits.

The demo runs from `coverage/isolated-ui/manual` with a separate Next output and a browser network policy restricted to the test origin. If the interceptor fails, the workspace stays closed. If port 3198 is occupied, stop the existing preview before launching another one. Query parameters, stored fields, environment labels and request failures cannot enable mock responses in Direct.

Open **Observe & Operate → Control Plane** or [Connections](http://localhost:3000/?view=control). The header and sidebar share the same active connection. Selecting a name in the table only changes the checks panel. Use **Switch** to change the deployment for every workspace. [Connection setup and offline checks](#connecting-to-your-agentos) cover first use and troubleshooting.

[Operations](http://localhost:3000/?view=control&control_tab=operations) shows the active deployment’s pending approvals, queued jobs and schedules. Expand jobs and history on demand. Totals cover the deployment’s visible records. A dash means the source did not supply a value. For a pending approval, pick a database when needed. **View run** verifies the database, component, session and run before opening Runs. **View traces** keeps both identifiers and the database.

### Investigate a failed run

1. In **Operations → Needs attention**, choose a database and inspect the latest parent run in each of up to five recent sessions. Pending approvals, queues and schedules are deployment-wide. Expand a row for evidence and actions. **Back to Operations** restores your place.
2. In **Runs**, open the parent run and choose **Compare runs**. Select a baseline session and run for the same component and database. Compare status, duration, token usage, step attempts and trace links. Missing evidence or ambiguous steps have no calculated difference.
3. Open [Configuration Diff](http://localhost:3000/?view=control&control_tab=configuration-diff). Choose a scope, **Capture & keep A**, switch to the other connection, and **Capture B**. Expand tool impact to follow references. These are current settings. The snapshots exist only in this tab and clear on reload or credential invalidation.

### Search and saved views

Open **Search** with Ctrl+K or ⌘K. Use the arrow keys and Enter to open a result. Escape dismisses the panel. Typing searches only public names and IDs already loaded in the active connection. For an exact Run or Trace lookup, select the lookup type and supply the required scope before verification.

Apply filters in **Runs** or **Observe → Traces / Metrics** and choose **Save view**. Use **My views** to pin, rename, update, share or delete them. Metrics can use fixed UTC dates or a rolling seven-day range. Runs asks you to pick a session each time. Views are browser preferences scoped to the connection ID. Changing its endpoint creates a new identity. A shared link contains public filters only. Recipients confirm their own destination before loading data.

### Back up and restore connections

1. Open **Control Plane → Connections → Export**. **Download JSON** saves all profiles, even when the list is filtered. This file contains IDs, names, environments and base URLs. Treat private endpoint names and URLs as sensitive.
2. To avoid retyping tokens, select **Include tokens in an encrypted backup** while your tokens are still in memory. Enter a unique password of at least 12 characters twice and choose **Download backup**. Keep the password separately. The app cannot recover it. Encrypted backups require Web Crypto on localhost or HTTPS.
3. In another browser or after a reload, use **Import** and select the JSON file. Choose **Unlock** with the backup password if prompted. Review each target before confirming **Import**. Files are processed locally. Only use files from trusted sources. Each file supports up to 500 profiles and 1 MiB.
4. New IDs are added. Matching IDs restore missing tokens only when the name, environment and URL also match. Conflicts and existing credentials are skipped. Choose **Switch** to verify a restored connection. Reloading clears tokens again. **Clear all tokens** leaves exported files intact.

[Review a backup before importing](docs/screenshots/control-import.jpg) · [Encrypted export on mobile](docs/screenshots/control-export-mobile.jpg)

### Switch between two live AgentOS instances

1. Start the [Factory Compose backends](https://github.com/CletusLee/AI-Software-Factory-Lab/tree/main/pocs/agno#two-local-agentos-instances) and run `pnpm dev` in this checkout.
2. Download [the two LOCAL profiles](docs/agentos-connections.json). In [Connections](http://127.0.0.1:3000/?view=control), choose **Import**, review the URLs and confirm. The test used ports **7787** and **7779**. If your primary uses the Compose default, edit its URL to use **7777**.
3. Use **Add token** for each profile with the Factory `OS_SECURITY_KEY`. The file contains settings only. Select **Switch**, then check the active name and the Operations URL before sending a message.

On 2026-12-12 both Agno 3.2.1 instances returned HTTP 200 for Health, Runtime and Configuration. In the same tab we activated the secondary, inspected [its Operations page](docs/screenshots/dual-operations.png), then [switched back to the primary](docs/screenshots/dual-primary.png). Each instance also completed an API request with `PONG`. Each returned 404 for the other instance’s test session. A fresh browser context imported both profiles without credentials.

![Live secondary on port 7779 with the primary available on port 7787](docs/screenshots/dual-secondary.png)

### Control Plane examples with synthetic data

The following examples use synthetic responses to show additional states and mobile layouts. The pinned Factory Docker UI image predates Control Plane.

![Connections and independent checks](docs/screenshots/control-connections.jpg)

![Read-only Operations with queue and schedule history expanded](docs/screenshots/control-operations.jpg)

<img src="docs/screenshots/control-mobile.jpg" width="320" alt="Connections at 375 px" /> <img src="docs/screenshots/control-editor-mobile.jpg" width="320" alt="Full-width Add AgentOS editor at 375 px" />

<img src="https://agno-public.s3.us-east-1.amazonaws.com/assets/agent_ui_banner.svg" alt="agent-ui" style="border-radius: 10px; width: 100%; max-width: 800px;" />

## Features

- **Overview and component explorer**: AgentOS health, version, component counts, Factory revision, recent sessions and independently retried data sources. Agent and Team lists can be searched by name, ID and model; details combine available runtime and Factory definitions, tools, skills, members and Workflow references.
- **Workflow explorer**: Switch between tree and zoomable graph views of sequences, true/false branches, branch joins and parallel groups. Select a database, a Workflow session from Agent, Team, or Workflow storage, and a saved run; inspect step-ID-mapped outcomes, retries, event times, durations and raw result evidence in the graph and execution timeline, then open a Workflow launcher with an input preview. The selected workflow, database, session, and run are deep-linkable.
- **Tools, Skills and Models**: Browse runtime tool descriptions and parameter schemas, Factory skills and their Agent references, and models reported by AgentOS.
- **Chat, Sessions and Runs**: Stream Agent and Team conversations, inspect Agent/Team/Workflow sessions and runs, and follow exact run links. Workflow runs stored in Agent- or Team-typed sessions are included in the Workflow view and labeled with their actual storage type. Run details include top-level errors, nested Workflow step outcomes, input/output, events, executor runs, session state, token metrics, and compaction metadata when AgentOS returns them; Run → Workflow and Run → Trace links retain the selected run context.
- **Run controls**: Agent and Team Stop, Workflow create/cancel, and Agent background stream recovery after a tab reload passed on the earlier POC deployment. CP-00 clears credentials and invalidates old cursors on a new activation. Agent Chat also passed a small text-file upload and saved-session metadata restoration. Continue after a PAUSED event and rich media playback remain open; see [Current delivery and limitations](#current-delivery-and-limitations).
- **Data**: Read-only Knowledge, Memory and Learnings views distinguish empty, unavailable and failed sources. The File System explorer supports scoped entry/file listing, search and pagination, with content preview loaded only after a user opens a listed file. File responses are allowlisted; user IDs and Agent ID arrays are omitted.
- **Observability**: Native traces, daily metrics, AgentOS operational metrics and read-only evaluations. Incomplete token totals and costs not supplied by the API are identified instead of estimated.
- **System and integrations**: AgentOS configuration, registry and components. Direct connections skip Compose-only integration probes. The POC overlay adds paginated, read-only Approvals and Schedules summaries, on-demand Schedule run history, and Durable Queue counts plus paginated job summaries. Queue payloads and errors are omitted.
- **Multimodal chat**: A small `text/plain` attachment passed multipart submission and saved-session restoration. Inline file content up to 4 MiB now produces a download link; that link was verified after reloading the saved Session. Model ingestion of file bytes and image, video and audio playback remain unverified.
- **Modern stack**: Next.js, TypeScript, Tailwind CSS, shadcn/ui and Framer Motion.

### Workflow, Runs, and Observe desktop

The Workflow view has a pannable graph with actual zoom, Fit, and a section selector for conditions and parallel groups. The Run selector overlays saved step results, and the inspector shows individual attempts and evidence. Runs uses a history table with work items, timestamps, and status, plus direct links to the same workflow path and trace. Use **Run workflow** to preview the exact message before starting one execution, or **Manage selected run** to continue or reconnect to an eligible saved run.

Observe keeps its tabs in place as you switch among Traces, Metrics, and Evaluations. Native evaluations use a results table and inspector. The Langfuse comparison shows paired cases, score changes, and evidence from both runs.

The screenshots below use the isolated fixture and show synthetic data. The [verification record](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md#2026-12-10-workflowruns-與-observe) describes the interactions checked against the fixture.

### Current capability map (POC deployment, 2026-12-09)

```mermaid
flowchart LR
  OS["AgentOS 3.2.1"] --> UI["Agent UI · production overlay"]
  UI --> EXP["Explore<br/>Agents · Teams · Workflows<br/>Tools · Skills · Models"]
  UI --> RUN["Chat · Sessions · Runs<br/>Workflow graph · timeline · run evidence"]
  UI --> DATA["Data · Observability<br/>Knowledge · Memory · Learnings · File System<br/>Traces · Metrics · Evaluations"]
  UI --> OPS["System · Integrations<br/>Registry · Components<br/>Approvals · Schedules · Queue"]
  RUN --> OK["Browser-verified<br/>Agent/Team Stop · Agent background Resume<br/>Workflow create/cancel · text-file upload and metadata restore"]
  RUN --> OPEN["Still open<br/>Agent/Team/Workflow paused Continue<br/>Workflow background Resume · rich media playback"]
  OPS --> EMPTY["Management routes respond<br/>Queue shows 1 completed job<br/>Approvals/Schedules have no records"]
  DATA --> LIMIT["Data-dependent checks<br/>Knowledge and FileSystem are unconfigured;<br/>Memory/Learnings/Traces/Evals are empty"]
```

The diagram describes the integrated POC overlay. The standalone template does not include all Factory endpoints or POC-only controls.

## Version Support

The Factory POC uses AgentOS **3.2.1**. It builds this UI from a pinned checkout and applies the Factory patch. The [implementation log](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-implementation-log.md) records the deployed image and validation for the current build. Capabilities that use Factory endpoints require the corresponding backend. See the [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) for the support matrix.

## Screenshots

These screenshots were captured in ChatGPT's in-app browser on 2026-12-10. All data shown comes from the isolated AgentOS fixture.

### Desktop workspaces

| Workspace | What to look for | Screenshots |
| --- | --- | --- |
| Overview | Deployment and database scope, recent Run links, and pending work | [Overview](docs/screenshots/overview-desktop-workspaces-2026-12-10.jpg) |
| Chat | Agent or Team scope, saved Session, attachments, and exact Run links | [Team conversation](docs/screenshots/chat-desktop-workspaces-2026-12-10.jpg) |
| Agents and Teams | Searchable directory, roles, models, members, and linked Workflows | [Agent details](docs/screenshots/agents-desktop-workspaces-2026-12-10.jpg) · [Team details](docs/screenshots/teams-desktop-workspaces-2026-12-10.jpg) |
| Tools, Skills, and Models | Source-specific schemas, Skill references, and model usage | [Tools](docs/screenshots/catalog-tools-desktop-workspaces-2026-12-10.jpg) · [Skills](docs/screenshots/catalog-skills-desktop-workspaces-2026-12-10.jpg) · [Models](docs/screenshots/catalog-models-desktop-workspaces-2026-12-10.jpg) |
| Data | Scoped lists, selected records, Knowledge sources, and file previews | [Knowledge configuration](docs/screenshots/data-knowledge-desktop-workspaces-2026-12-10.jpg) · [Knowledge content](docs/screenshots/data-knowledge-content-desktop-workspaces-2026-12-10.jpg) · [Memory](docs/screenshots/data-memory-desktop-workspaces-2026-12-10.jpg) · [Learnings](docs/screenshots/data-learnings-desktop-workspaces-2026-12-10.jpg) · [File System](docs/screenshots/data-files-desktop-workspaces-2026-12-10.jpg) |
| System | Deployment and integrations, central approval records, on-demand schedule history, and paginated Queue jobs | [Deployment](docs/screenshots/system-deployment-desktop-workspaces-2026-12-10.jpg) · [Approvals](docs/screenshots/system-approvals-desktop-workspaces-2026-12-10.jpg) · [Schedules](docs/screenshots/system-schedules-desktop-workspaces-2026-12-10.jpg) · [Durable Queue](docs/screenshots/system-queue-desktop-workspaces-2026-12-10.jpg) |

![Overview with deployment, recent activity, and operation counts](docs/screenshots/overview-desktop-workspaces-2026-12-10.jpg)

### Workflow graph

Fit the workflow on the canvas, use the minimap to navigate branches, and select a step to read its result, timing, and relationships. Expand the canvas for more room or switch to Step list.

![Workflow graph with parallel verification and the selected step’s evidence](docs/screenshots/workflow-graph-desktop-2026-12-10.jpg)

**Run workflow** opens the launcher with the work item, scenario, and request preview. **Execution options** contains the optional session and execution settings.

![Workflow Launcher with work item, scenario, and request preview](docs/screenshots/workflow-launcher-desktop-2026-12-10.jpg)

### Sessions and runs

Select an Agent, Team, or Workflow and choose a session. The history table shows work item, time, and status. The Run inspector presents the saved error, inputs, outputs, and evidence, and links to the corresponding Workflow or traces.

![Run history with a failed Workflow Run open in the inspector](docs/screenshots/runs-history-desktop-2026-12-10.jpg)

### Observe

Traces has a list, span waterfall, and inspector. **Focus Trace** hides the list and places the waterfall alongside the inspector. Use **Locate error span** (`定位錯誤 Span`) to open the deepest failed span, or use the arrow keys to move between visible spans. A trace with a linked Run retains its run, session, component, and database when you follow the link.

![Trace workbench with a failed span selected in the waterfall](docs/screenshots/observe-trace-workbench-2026-12-11.jpg)

![Focused Trace with the waterfall and span evidence side by side](docs/screenshots/observe-trace-focus-2026-12-11.jpg)

Metrics shows four totals, UTC daily trends, model usage, and latency. Select a chart date or daily record to inspect that day's values. Each operational endpoint can be retried on its own. Missing token totals are labeled **Incomplete**, zero is shown explicitly, and cost is unavailable from the current API.

![Metrics dashboard with seven days of run activity, including a zero-run day](docs/screenshots/observe-metrics-dashboard-2026-12-11.jpg)

Evaluations show native results and details, while the Langfuse comparison pairs cases across two runs.

![AgentOS evaluations and inspector](docs/screenshots/observe-evaluations-desktop-2026-12-10.jpg)

![Langfuse A/B case comparison](docs/screenshots/observe-comparison-desktop-2026-12-10.jpg)

### Narrow layouts

At 375 px the top navigation leaves the full width available for the workspace. Expand it for labels and connection settings. Escape restores focus to the navigation toggle. Workflow opens in Step list, and Graph shows vertical conditional and parallel branches. Runs places the inspector below the table.

These updated screenshots were captured in ChatGPT's in-app browser with isolated AgentOS fixture data.

| Workflow Graph | Node inspector |
| --- | --- |
| ![Workflow conditions and parallel branches at 375 pixels](docs/screenshots/workflow-branches-mobile-2026-12-11.jpg) | ![Security Agent step result at 375 pixels](docs/screenshots/workflow-node-mobile-2026-12-11.jpg) |

| Trace waterfall | Metrics dashboard |
| --- | --- |
| ![Trace waterfall with the error span selected at 375 pixels](docs/screenshots/observe-trace-mobile-2026-12-11.jpg) | ![Metrics filters and first KPI at 375 pixels](docs/screenshots/observe-metrics-mobile-2026-12-11.jpg) |

| System Registry on desktop | System Registry at 375 pixels |
| --- | --- |
| ![System Registry filters and resource on desktop](docs/screenshots/system-registry-desktop-2026-12-11.jpg) | ![System Registry filters and resource at 375 pixels](docs/screenshots/system-registry-mobile-2026-12-11.jpg) |

| Workflow steps | Run details |
| --- | --- |
| ![Workflow Step list at 375 pixels](docs/screenshots/workflow-mobile-2026-12-10.jpg) | ![Run details at 375 pixels](docs/screenshots/runs-mobile-2026-12-10.jpg) |

### Desktop navigation

The desktop UI groups ten sidebar destinations.

| Sidebar group | Destinations | Main destination |
|---|---|---|
| Overview | Overview | Deployment health and recent sessions |
| Workspaces | Chat · Workflows · Runs | Conversations, definitions, and run history |
| Components & Data | Agents · Tools · Data | Runtime components, Skills, Models, and AgentOS data |
| Observe & Operate | Observe · System · Control Plane | Traces, metrics, evaluations, registry, management routes, connections and operations |

All nine existing `view` routes remain available. Switching connections keeps the workspace and clears deployment-specific selections.

### Desktop environments

The previous Compose setup used ports 3000 and 7777 for the UI and local AgentOS. Its port 3002 fixture depended on proxy forwarding. Use the isolated CP-00 test page below with this source tree.

## Current delivery and limitations

The following deployment checks are historical. CP-00 was verified separately in the browser with intercepted requests.

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. The production image was built and deployed on **2026-12-10** for AgentOS 3.2.1. Docker production compilation, lint/type validation, static generation and patch application passed. The [POC implementation log](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-implementation-log.md) records the image ID and live checks.

**Verified functionality:** Desktop fixture checks covered exact Run links, Chat Pause/Continue and background reconnect after reload, attachment display in saved Chat, same-name tool schemas, Skill and model references, Knowledge search, File System previews, Approval records, Schedule history, and mixed, paginated Queue jobs. The Workflow, Runs, and Observe views also have prior 375 px checks.

**Current data and acceptance limits:** Live Approvals and Schedules currently return successful empty lists. The screenshots show positive cases from the isolated fixture. The [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md) track the checks that require production samples.

## Getting Started

### Prerequisites

Use Node.js 20+ and pnpm 9.15.5. Saved connection management and the isolated frontend tests work without a running AgentOS. A live workspace needs an AgentOS reachable from your browser and a token with read access to its configuration.

### POC Docker deployment

For the integrated Factory deployment, follow the POC README in `AI-Software-Factory-Lab/pocs/agno`. Its Compose file builds the pinned fork and applies `agent-ui.patch`; the development overlay mounts this checkout's source for iteration.

To offer links from native Trace details to the same trace ID in Langfuse, set `NEXT_PUBLIC_LANGFUSE_PROJECT_URL` to the browser-accessible Langfuse project URL (for example, `http://localhost:3001/project/<project-id>`) before building the UI image. Rebuild the image after changing it; Next.js embeds this public value at build time. Leave it empty to hide the link. Native AgentOS and external Langfuse traces are separate sources, so a matching ID does not guarantee an external trace exists.

### Upstream template installation

The upstream generator creates the standard Agent UI template and does not include this fork's POC features.

```bash
npx create-agent-ui@latest
```

### Manual Installation

1. Clone the repository:

```bash
git clone https://github.com/CletusLee/agent-ui.git
cd agent-ui
```

2. Install dependencies:

```bash
pnpm install
```

3. Start the development server:

```bash
pnpm dev
```

4. Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

## Connecting to Your AgentOS

1. Open **Control Plane → Add AgentOS**. Choose LOCAL, DEV, UAT or PROD. Supply a name or let the host name fill it in. Check the displayed target, including the port and base path. Use HTTPS for production. HTTP is allowed only on a non-production loopback address such as `http://localhost:7777`. Credentials, query strings and fragments in URLs are rejected.
2. Use **Save** to keep a profile offline. Use **Test connection** to try the draft without changing the active profile. Health and Runtime read `/health` and `/info` without authentication. Configuration sends the selected token only to `/config`. Each check has a 15-second timeout, cancellation and individual retry. **Connected** requires readable configuration. **Available** records a previous successful check on an inactive profile.
3. Enter the token without a Bearer prefix and choose **Save & switch**. Returning to a saved profile in the same tab reuses its in-memory token. Confirm production switches, unsent work or active streams. Cancelling preserves the current workspace. Confirming stops local reception and leaves the remote run alone. Use **Stop** separately when you intend to cancel a remote run.
4. Reloading or opening another tab restores only IDs, names, environments, URLs and the last selection. Use **Add token** or restore a previously exported encrypted backup. When following a saved resource link, explicitly opt in to opening that resource on the chosen connection. The row menu supports editing, testing, replacing or clearing a token, and removal. A blank token keeps the existing one for an unchanged URL. Changing the URL detaches it. **Clear all tokens** retains the profiles.

Requests go directly to the chosen base URL. Redirects and cookies are disabled. There is no fallback to the local proxy or Compose health checks. For **Unreachable**, check browser reachability, CORS, TLS and mixed-content restrictions. A 401 invalidates the matching credential version. A 403 indicates restricted access. A missing route or temporarily unavailable source does not establish the state of other sources.

### Verify separation before release

The direct commands check application inputs before development and production builds. The production build and start scripts also scan the server and client bundles, manifests and public assets. A failed check stops the command. Keep `scripts/check-direct-build.mjs` with the checkout. Never publish `coverage/` or `tests/`.

1. Run the [Node tests](#operations-comparison-search-and-saved-view-checks). With Chrome installed, set up the optional browser runner in PowerShell from this checkout. The optional tools stay under the ignored coverage directory.

   ```powershell
   npm install --prefix coverage/qa --ignore-scripts --no-audit --no-fund playwright-core@1.56.1
   $env:NODE_PATH = (Resolve-Path coverage/qa/node_modules).Path
   ```

2. In separate terminals start `pnpm dev` and `pnpm dev:mock`. Run `node tests/control-browser-check.mjs --manual` in the prepared terminal. It checks 1440 and 375 px, blocks the interceptor, exercises all scenarios and checks Chat success and failure. Both browser passes use an isolated profile, local test credentials and browser-supplied responses for two paths under `/qa/`. They never require a live AgentOS.
3. Stop both servers. From the same checkout run `pnpm build` and then `pnpm start`. Leave the test copies in place. In the prepared terminal run both commands below. The first verifies the served build ID and 404s. The second checks stale bookmarks, persisted data, failed connections and a single failed Chat POST. Inspect screenshots under `coverage/control-check/`.

   ```powershell
   pnpm check:direct --url http://127.0.0.1:3000
   node tests/control-browser-check.mjs
   ```

### Isolated browser checks

Run from this checkout after installing the locked dependencies.

```sh
pnpm run typecheck
pnpm run lint
node tests/control-browser.mjs
```

Stop `dev:mock` first. Open [the browser suite](http://127.0.0.1:3198/?view=control&suite=main) in a separate test browser profile. The runner copies the frontend into `coverage/isolated-ui/suite` and serves it only on loopback. It skips external font downloads and intercepts AgentOS requests in the browser. Automation still exercises the real credential forms, so use synthetic values only. The fixture setup resets saved connections on the test origin. The reload check uses the preceding test’s profiles. Use Ctrl+C to stop the frontend.

| `suite` | Coverage |
| --- | --- |
| `files` | JSON and encrypted backup round trips, invalid files and passwords, cancellation, merge rules and restored identities |
| `feedly`, `hydration-control` | Simulated Feedly annotation and an unrelated attribute. Only the negative control intentionally triggers a Next.js Issue. |
| `main`, `migration`, `broken`, `disabled` | Multiple identities, editing, filtering, deletion, storage migration and unavailable storage |
| `errors`, `guards` | URL policy, request identity, denied reads, timeout during body consumption, cancellation and delayed replies |
| `stream`, `matrix` | Chat and Workflow streams, drafts, attachments and switching in the nine original workspaces |
| `ops` | Partial failures, on-demand jobs and history, verified Run and exact Trace links, browser history |
| `preview`, then `reload` | Populate synthetic connections for manual inspection, then check that tokens have cleared |

### Operations, comparison, search and saved view checks

Use Node.js 22.6+ for the TypeScript tests. Run the isolated server from the same checkout and use synthetic values only.

```sh
node --experimental-strip-types --test tests/*.test.mjs
node tests/control-browser.mjs --frontend
```

Open the [Operations demo](http://127.0.0.1:3199/?view=control&suite=demo) or [Search demo](http://127.0.0.1:3199/?view=control&suite=search-demo). For a 375 px frame, open the [mobile suite](http://127.0.0.1:3199/mobile.html?suite=views). Change `suite` to run a check. Use one test at a time. The suites reset synthetic profiles and saved views on this origin. Run `view-restore` immediately after `views`. Use `node tests/control-browser.mjs --frontend --sync` after source edits and reload the test page.

| Area | Suites |
| --- | --- |
| Operations and comparisons | `events`, `compare`, `timeout`, `snapshots`, `snapshot-auth`, `journey` |
| Search | `search`, `search-scope`, `search-stream`, `search-timeout`, `search-conflict`, `search-back`, `search-target` |
| Saved views | `views`, `view-restore`, `view-guards`, `view-binding`, `view-share`, `view-dates`, `view-storage`, `view-disabled`, `view-broken`, `view-version` |

### Browser extensions and hydration

Agent UI recognizes an existing `data-feedly-mini="yes"` on `<body>` during hydration. Other mismatches still surface in the Next.js development overlay. Reload older tabs to pick up the fix. If a different warning persists, inspect its attribute diff in a clean browser profile. The fixture scripts in the port 3198 stack trace are limited to the isolated test copy.

## Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for contribution guidelines.

## License

This project is licensed under the [MIT License](./LICENSE).
