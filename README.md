# Agent UI

A modern chat interface for AgentOS built with Next.js, Tailwind CSS, and TypeScript. This template provides a ready-to-use UI for connecting to and interacting with your AgentOS instances through the Agno platform.

<img src="https://agno-public.s3.us-east-1.amazonaws.com/assets/agent_ui_banner.svg" alt="agent-ui" style="border-radius: 10px; width: 100%; max-width: 800px;" />

## Features

- **Overview and component explorer**: AgentOS health, version, component counts, Factory revision, recent sessions and independently retried data sources. Agent and Team lists can be searched by name, ID and model; details combine available runtime and Factory definitions, tools, skills, members and Workflow references.
- **Workflow explorer**: Switch between tree and zoomable graph views of sequences, true/false branches, branch joins and parallel groups. Select a database, a Workflow session from Agent, Team, or Workflow storage, and a saved run; inspect step-ID-mapped outcomes, retries, event times, durations and raw result evidence in the graph and execution timeline, then open a Workflow launcher with an input preview. The selected workflow, database, session, and run are deep-linkable.
- **Tools, Skills and Models**: Browse runtime tool descriptions and parameter schemas, Factory skills and their Agent references, and models reported by AgentOS.
- **Chat, Sessions and Runs**: Stream Agent and Team conversations, inspect Agent/Team/Workflow sessions and runs, and follow exact run links. Workflow runs stored in Agent- or Team-typed sessions are included in the Workflow view and labeled with their actual storage type. Run details include top-level errors, nested Workflow step outcomes, input/output, events, executor runs, session state, token metrics, and compaction metadata when AgentOS returns them; Run → Workflow and Run → Trace links retain the selected run context.
- **Run controls**: Agent and Team Stop, Workflow create/cancel, and Agent background stream recovery after a tab reload have passed browser acceptance on the POC deployment. Agent Chat also passed a small text-file upload and saved-session metadata restoration. Continue after a PAUSED event and rich media playback remain open; see [Current delivery and limitations](#current-delivery-and-limitations).
- **Data**: Read-only Knowledge, Memory and Learnings views distinguish empty, unavailable and failed sources. The File System explorer supports scoped entry/file listing, search and pagination, with content preview loaded only after a user opens a listed file. File responses are allowlisted; user IDs and Agent ID arrays are omitted.
- **Observability**: Native traces, daily metrics, AgentOS operational metrics and read-only evaluations. Incomplete token totals and costs not supplied by the API are identified instead of estimated.
- **System and integrations**: AgentOS configuration, registry, components and independent health checks for configured local integrations. The POC overlay adds paginated, read-only Approvals and Schedules summaries, on-demand Schedule run history, and Durable Queue counts plus paginated job summaries. Queue payloads and errors are omitted.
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

The desktop UI groups nine sidebar destinations.

| Sidebar group | Destinations | Main destination |
|---|---|---|
| Overview | Overview | Deployment health and recent sessions |
| Workspaces | Chat · Workflows · Runs | Conversations, definitions, and run history |
| Components & Data | Agents · Tools · Data | Runtime components, Skills, Models, and AgentOS data |
| Observe & Operate | Observe · System | Traces, metrics, evaluations, registry, management routes, integrations |

All nine existing `view` routes, selection state and page query parameters are preserved.

### Desktop environments

The production UI is served on localhost:3000 with local AgentOS on localhost:7777. The separate Compose fixture UI on localhost:3002 mounts this checkout and reads synthetic Workflow, Run, Trace, and Evaluation records.

## Current delivery and limitations

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. The production image was built and deployed on **2026-12-10** for AgentOS 3.2.1. Docker production compilation, lint/type validation, static generation and patch application passed. The [POC implementation log](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-implementation-log.md) records the image ID and live checks.

**Verified functionality:** Desktop fixture checks covered exact Run links, Chat Pause/Continue and background reconnect after reload, attachment display in saved Chat, same-name tool schemas, Skill and model references, Knowledge search, File System previews, Approval records, Schedule history, and mixed, paginated Queue jobs. The Workflow, Runs, and Observe views also have prior 375 px checks.

**Current data and acceptance limits:** Live Approvals and Schedules currently return successful empty lists. The screenshots show positive cases from the isolated fixture. The [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md) track the checks that require production samples.

## Getting Started

### Prerequisites

Before setting up Agent UI, you need a running AgentOS instance. If you haven't created one yet, check out our [Creating Your First OS](/agent-os/creating-your-first-os) guide.

> **Note**: Agent UI connects to AgentOS instances through the Agno platform. Make sure your AgentOS is running before attempting to connect.

### Installation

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

Agent UI connects directly to your AgentOS instance, allowing you to interact with your agents through a modern chat interface.

> **Prerequisites**: You need a running AgentOS instance before you can connect Agent UI to it. If you haven't created one yet, check out our [Creating Your First OS](https://docs.agno.com/agent-os/creating-your-first-os) guide.

## Step-by-Step Connection Process

### 1. Configure the Endpoint

By default, Agent UI connects to `http://localhost:7777`. You can easily change this by:

1. Hovering over the endpoint URL in the left sidebar
2. Clicking the edit option to modify the connection settings

### 2. Choose Your Environment

- **Local Development**: Use `http://localhost:7777` (default) or your custom local port
- **Production**: Enter your production AgentOS HTTPS URL

> **Warning**: Make sure your AgentOS is actually running on the specified endpoint before attempting to connect.

### 3. Configure Authentication (Optional)

If your AgentOS instance requires authentication, enter the existing token in the UI:

1. In the left sidebar, locate the "Auth Token" section
2. Click on the token field to edit it
3. Enter your authentication token
4. The token is sent as a Bearer token to the configured AgentOS endpoint. In the standalone checkout it remains in memory and is cleared on reload. In the integrated POC overlay it is held in the current tab's `sessionStorage`, survives reload in that tab, and is cleared when that tab session ends; the field remains masked.

The POC production image does not inject a public token environment variable. For the POC's same-origin proxy, `AGENTOS_URL` is a server-side upstream setting; see the POC README for Docker commands.

### 4. Test the Connection

Once you've configured the endpoint:

1. The Agent UI will automatically attempt to connect to your AgentOS
2. If successful, you'll see your agents available in the chat interface
3. If there are connection issues, check that your AgentOS is running and accessible. Check out the troubleshooting guide [here](https://docs.agno.com/faq/agentos-connection)

## Contributing

Contributions are welcome! Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for contribution guidelines.

## License

This project is licensed under the [MIT License](./LICENSE).
