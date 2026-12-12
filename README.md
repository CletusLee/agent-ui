# Agent UI

This project is a modified version of [Agno’s original Agent UI](https://github.com/agno-agi/agent-ui). It retains Agno’s [MIT license](LICENSE) and copyright notice.

Use one browser tab to switch between AgentOS deployments, chat with agents and teams, inspect workflows, and trace a failed run. This fork adds a **Control Plane** for managing connections, checking operations and comparing configurations across deployments.

[Quick start](#quick-start) · [Connect two instances](#switch-between-two-live-agentos-instances) · [Investigate a run](#investigate-a-run) · [Workspace guide](#workspace-guide) · [License](#license)

![Control Plane with Factory Secondary active, Factory Primary available and three successful checks](docs/screenshots/dual-secondary.png)

*Live Factory deployment. The header shows where the next request will go. Selecting a row shows its checks. Choose **Switch** to make that connection active.*

## Quick start

Use Node.js 20+ and pnpm 9.15.5. The frontend uses Next.js, TypeScript and Tailwind CSS. Clone this fork to get the Control Plane and the other workspaces shown here.

```sh
git clone https://github.com/CletusLee/agent-ui.git
cd agent-ui
pnpm install --frozen-lockfile
pnpm dev
```

Open [Control Plane](http://localhost:3000/?view=control). For live requests, the browser must be able to reach AgentOS, and AgentOS must allow the UI origin through CORS. The live examples below use **Agno 3.2.1**.

| Goal | Command | What to expect |
| --- | --- | --- |
| Connect to your own AgentOS | `pnpm dev` | **Direct** on port 3000 sends requests to the selected base URL. |
| Explore without a backend | `pnpm dev:mock` | Open [the isolated demo](http://127.0.0.1:3198/?view=control). Look for **MOCK DEVELOPMENT MODE** and **Simulated**. |
| Run the production build | `pnpm build` then `pnpm start` | Stop the dev server on port 3000 first. Production uses Direct connections. |

In the demo, try **Test scenarios** to simulate a missing credential, a denied request or an offline deployment. Chat replies are simulated. Use sample data only. The demo runs without a model, database or real token.

## Connecting to your AgentOS

1. In **Control Plane → Connections**, choose **Add AgentOS**. Enter a name, environment and base URL. For local development, choose **LOCAL** and use a loopback address such as `http://127.0.0.1:7777`. Use HTTPS for remote deployments and for **PROD**.
2. Paste the token without the `Bearer` prefix. **Test connection** checks the draft while keeping the current workspace active. **Save** also works offline.
3. Choose **Save & switch**. Check the active name in the header and click the **Direct** badge to review the destination and latest results.

| Check | What it tells you |
| --- | --- |
| Health · `GET /health` | The browser reached the health endpoint. |
| Runtime · `GET /info` | The server reported its runtime version. |
| Configuration · `GET /config` | The selected credential could read the configuration. This earns the **Connected** status. Send a short Chat message to test model access separately. |

**Available** records a successful check for an inactive profile. Switching clears deployment-specific selections and stops receiving the old stream in the browser. A remote run can continue. Use **Stop** before switching if you need to cancel it.

### Switch between two live AgentOS instances

The [Factory Compose guide](https://github.com/CletusLee/AI-Software-Factory-Lab/tree/main/pocs/agno#two-local-agentos-instances) starts two backends with separate session storage. Run the frontend from this checkout on port 3000. The older Factory Docker UI image predates Control Plane.

1. Download [the two LOCAL profiles](docs/agentos-connections.json). Choose **Import**, review the destinations and confirm. This file contains no credentials.
2. The live test used **7787** for Factory Primary and **7779** for Factory Secondary. If you use the default Compose ports, edit the primary URL to use **7777** before adding a token.
3. Choose **Add token** for each profile and enter the Factory `OS_SECURITY_KEY`. Switch to the secondary, open **Operations**, then [switch back to the primary](docs/screenshots/dual-primary.png).

During verification, each instance completed a separate `PONG` request through the agent API. Each could read its own test session and returned HTTP 404 for the other instance’s session. A fresh browser context imported both profiles.

### Back up connections

**Export → Download JSON** saves every profile’s ID, name, environment and base URL. Tokens stay in memory in the current tab and clear on reload. For a portable copy with credentials, choose **Include tokens in an encrypted backup** and confirm a password of at least 12 characters. Keep the password separately. Encryption requires localhost or HTTPS.

Review the [import preview](docs/screenshots/control-import.jpg) before confirming. The UI keeps existing settings and tokens, skips conflicts and lets you choose when to connect. To remove credentials while keeping profiles, use **Clear all tokens**.

## Compare two deployments

In **Control Plane → Configuration Diff**, choose a scope and select **Capture & keep A**. Switch to another AgentOS in the header and choose **Capture B**. Search for a component or tool, then expand its row to inspect the fields and references.

![Live configuration comparison of Factory Primary and Factory Secondary with 31 visible components each](docs/screenshots/live-config-diff.png)

*Both live instances exposed 26 agents, 3 teams and 2 workflows. **Unknown** means the available fields or references were insufficient for a comparison. Equal counts alone cannot establish identical settings.*

Only snapshot A survives a switch. Reloading clears both snapshots. They exclude prompts and credentials and describe current settings. Use run history to investigate what happened during an earlier execution.

## Search and saved views

Press **Ctrl+K** or **⌘K** to search names and IDs already loaded for the active connection. Use the arrow keys and **Enter** to open a result. For an exact lookup, choose **Find Run ID** or **Find Trace ID** and supply the requested scope.

![Global Search on Factory Secondary finding the Software Delivery workflow for the query delivery](docs/screenshots/live-search.png)

*The live search found Software Delivery. The footer lists resources the tab has yet to load.*

For a recurring investigation, set filters in **Runs** or **Observe → Traces / Metrics**, then choose **Save view**. Open **My views** to pin, rename, update or share a view. Filters belong to a connection. A shared link asks the recipient to confirm a destination, and a restored Runs view requires a session selection.

## Workflows

Choose a workflow and open **Graph** or **Step list**. Select a node to see its type, reference and neighboring steps. Use **Expand canvas** for larger graphs. Choose a database, session and run to overlay recorded results on the definition.

![Live Continuous Improvement workflow with the Observability team selected and Observability Check shown as the next step](docs/screenshots/live-workflows.png)

*Factory Secondary exposes the six-step Continuous Improvement definition even though the selected database has no saved sessions for it.*

Use **Run workflow** to preview the request before starting an execution. For examples with synthetic data, see the [launcher](docs/screenshots/workflow-launcher-desktop-2026-12-10.jpg) and [parallel branches with step evidence](docs/screenshots/workflow-graph-desktop-2026-12-10.jpg).

## Investigate a run

1. Start in **Control Plane → Operations**. Check the deployment URL, database and refresh times. **Needs attention** samples the latest parent run from up to five recently updated sessions. Approvals, queue statistics and schedules cover the deployment.
2. Open **Runs** for the full history available to your credential. Select a session and parent run, then choose **Compare runs**. Pick a baseline for the same component and database. Inspect status, duration, tokens, step attempts and tool errors.
3. Follow **View traces** when available. Verify the run and session IDs before inspecting the relevant span.

![Live Operations page for Factory Secondary with one sampled session, no pending approvals and no scheduled jobs](docs/screenshots/dual-operations.png)

*The secondary returned an empty queue counts object. The dash means the API supplied no count. The refresh succeeded.*

### Observe

Use **Traces** to follow a request through its spans. **Metrics** shows activity and usage over time. **Evaluations** lets you inspect recorded results. The Factory Langfuse integration also supports read-only comparisons when the backend exposes the required routes.

![Synthetic trace waterfall with a selected span and its details](docs/screenshots/observe-trace-workbench-2026-12-11.jpg)

*Example with synthetic records. Select a span in the waterfall to inspect its timing and details. See also the [metrics dashboard](docs/screenshots/observe-metrics-dashboard-2026-12-11.jpg), [evaluation inspector](docs/screenshots/observe-evaluations-desktop-2026-12-10.jpg) and [Langfuse comparison](docs/screenshots/observe-comparison-desktop-2026-12-10.jpg).*

## Workspace guide

The sidebar has ten destinations. The examples linked in this table use synthetic data.

| Workspace | What you can do |
| --- | --- |
| [Overview](docs/screenshots/overview-desktop-workspaces-2026-12-10.jpg) | Check deployment health, component counts and recent activity. |
| [Chat](docs/screenshots/chat-desktop-workspaces-2026-12-10.jpg) | Stream an agent or team conversation and reopen a saved session. |
| [Workflows](docs/screenshots/workflow-graph-desktop-2026-12-10.jpg) | Inspect branches, launch a workflow and review step outcomes. |
| [Runs](docs/screenshots/runs-history-desktop-2026-12-10.jpg) | Filter session history, inspect errors and compare executions. |
| [Agents](docs/screenshots/agents-desktop-workspaces-2026-12-10.jpg) | Inspect runtime settings, linked workflows and [team membership](docs/screenshots/teams-desktop-workspaces-2026-12-10.jpg). |
| [Tools](docs/screenshots/catalog-tools-desktop-workspaces-2026-12-10.jpg) | Explore tool schemas, [skills](docs/screenshots/catalog-skills-desktop-workspaces-2026-12-10.jpg) and [model usage](docs/screenshots/catalog-models-desktop-workspaces-2026-12-10.jpg). |
| [Data](docs/screenshots/data-knowledge-desktop-workspaces-2026-12-10.jpg) | Browse available knowledge, memory, learnings and files. |
| [Observe](docs/screenshots/observe-trace-focus-2026-12-11.jpg) | Investigate traces, metrics and evaluations. |
| [System](docs/screenshots/system-registry-desktop-2026-12-11.jpg) | Review deployment details, registry records, approvals, schedules and queue jobs. |
| [Control Plane](docs/screenshots/control-connections.jpg) | Manage profiles, monitor operations and compare configuration snapshots. |

### Mobile layouts

These 375 px examples use synthetic data. Open the connection editor to check the full destination before saving, or inspect a workflow step from the narrow layout.

| Connections | Add AgentOS | Workflow step |
| --- | --- | --- |
| ![Mobile connection list](docs/screenshots/control-mobile.jpg) | ![Mobile connection editor](docs/screenshots/control-editor-mobile.jpg) | ![Mobile step inspector](docs/screenshots/workflow-node-mobile-2026-12-11.jpg) |

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Unreachable | Verify the URL from the browser, the allowed CORS origin, TLS and mixed-content restrictions. Direct requests do not fall back to a Compose proxy. |
| HTTP 401 or 403 | Re-enter the token for a 401. For a 403, check access to that specific resource. |
| Missing data or HTTP 404 | Confirm the selected deployment, database and endpoint. Factory definitions and Langfuse comparisons require compatible backend routes. |
| Profiles remain but tokens disappear | Reloading clears in-memory credentials. Choose **Add token** or import your encrypted backup. |

## Development

Run `pnpm run typecheck` and `pnpm run lint`. With Node.js 22.6+ you can also run the TypeScript tests directly.

```sh
node --experimental-strip-types --test tests/*.test.mjs
```

See the [browser testing guide](docs/testing.md) for isolated scenarios, mock separation checks and release verification. Read [CONTRIBUTING.md](CONTRIBUTING.md) before submitting changes.

## License

This fork is based on [agno-agi/agent-ui](https://github.com/agno-agi/agent-ui) and is distributed under the original [MIT License](LICENSE).

**Copyright (c) 2025 Agno**

Include the copyright notice and permission notice in all copies or substantial portions of the software. The [LICENSE](LICENSE) file contains the full permission notice and warranty disclaimer.
