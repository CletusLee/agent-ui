# Agent UI

A modern chat interface for AgentOS built with Next.js, Tailwind CSS, and TypeScript. This template provides a ready-to-use UI for connecting to and interacting with your AgentOS instances through the Agno platform.

<img src="https://agno-public.s3.us-east-1.amazonaws.com/assets/agent_ui_banner.svg" alt="agent-ui" style="border-radius: 10px; width: 100%; max-width: 800px;" />

## Features

- **Overview and component explorer**: AgentOS health, version, component counts, Factory revision, recent sessions and independently retried data sources. Agent and Team lists can be searched by name, ID and model; details combine available runtime and Factory definitions, tools, skills, members and Workflow references.
- **Workflow explorer**: Switch between tree and graph views of sequences, conditions and parallel groups. Inspect step paths and relationships, then open a Workflow launcher with an input preview.
- **Tools, Skills and Models**: Browse runtime tool descriptions and parameter schemas, Factory skills and their Agent references, and models reported by AgentOS.
- **Chat, Sessions and Runs**: Stream Agent and Team conversations, inspect Agent/Team/Workflow sessions and runs, and follow exact run links. Workflow runs stored in Agent- or Team-typed sessions are included in the Workflow view; available step results and compaction metadata are shown when AgentOS returns them.
- **Run controls**: Agent and Team Stop, Workflow create/cancel, and Agent background stream recovery after a tab reload have passed browser acceptance on the POC deployment. Agent Chat also passed a small text-file upload and saved-session metadata restoration. Continue after a PAUSED event and rich media playback remain open; see [Current delivery and limitations](#current-delivery-and-limitations).
- **Data**: Read-only Knowledge, Memory and Learnings views distinguish empty, unavailable and failed sources. The File System explorer supports scoped entry/file listing, search and pagination, with content preview loaded only after a user opens a listed file. File responses are allowlisted; user IDs and Agent ID arrays are omitted.
- **Observability**: Native traces, daily metrics, AgentOS operational metrics and read-only evaluations. Incomplete token totals and costs not supplied by the API are identified instead of estimated.
- **System and integrations**: AgentOS configuration, registry, components and independent health checks for configured local integrations. The POC overlay adds paginated, read-only Approvals and Schedules summaries, on-demand Schedule run history, and Durable Queue counts plus paginated job summaries. Queue payloads and errors are omitted.
- **Multimodal chat**: A small `text/plain` attachment passed multipart submission and saved-session restoration. Inline file content up to 4 MiB now produces a download link; that link was verified after reloading the saved Session. Model ingestion of file bytes and image, video and audio playback remain unverified.
- **Modern stack**: Next.js, TypeScript, Tailwind CSS, shadcn/ui and Framer Motion.

### Current capability map (POC deployment, 2026-12-08)

```mermaid
flowchart LR
  OS["AgentOS 3.2.1"] --> UI["Agent UI · production overlay"]
  UI --> EXP["Explore<br/>Agents · Teams · Workflows<br/>Tools · Skills · Models"]
  UI --> RUN["Chat · Sessions · Runs<br/>Workflow input preview"]
  UI --> DATA["Data · Observability<br/>Knowledge · Memory · Learnings · File System<br/>Traces · Metrics · Evaluations"]
  UI --> OPS["System · Integrations<br/>Registry · Components<br/>Approvals · Schedules · Queue"]
  RUN --> OK["Browser-verified<br/>Agent/Team Stop · Agent background Resume<br/>Workflow create/cancel · text-file upload and metadata restore"]
  RUN --> OPEN["Still open<br/>Agent/Team/Workflow paused Continue<br/>Workflow background Resume · rich media playback"]
  OPS --> EMPTY["Management routes respond<br/>Queue shows 1 completed job<br/>Approvals/Schedules have no records"]
  DATA --> LIMIT["Data-dependent checks<br/>Knowledge and FileSystem are unconfigured;<br/>Memory/Learnings/Traces/Evals are empty"]
```

The diagram describes the integrated POC overlay. The standalone template does not include all Factory endpoints or POC-only controls.

## Version Support

This fork is integrated with the AI Software Factory Lab POC on AgentOS **3.2.1**. The POC production overlay currently runs image `sha256:470f78957923a72bc18c152857bae385e5cb565eb0e31d04d803f4e8ad3edf7b`, built on **2026-12-08**. The build includes the read-only Durable Queue summary and scoped FileSystem explorer and passed production compilation, lint/type validation, and static generation. Capabilities that depend on `/factory/*` or other optional routes require the corresponding backend endpoints. See the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) for the feature checklist and open acceptance items.

## Screenshots

The screenshots in the archive below were taken between **2026-11-19 and 2026-11-21**, including earlier Agno 2.9.0 checkpoints. They do not show the current 2026-12-08 desktop UI. The current nine-item navigation, System/Queue panel and Data views were rechecked in the ChatGPT in-app browser. The screens were captured and inspected, but the browser security policy blocked saving those captures into the repository, so this README does not present an old image as current. Mobile polish remains deferred.

### Current desktop navigation (2026-12-08)

The current desktop UI shows **nine** sidebar destinations, in this order. The count and labels below were checked against the live desktop navigation on 2026-12-08:

| # | Sidebar item | Main destination |
|---:|---|---|
| 1 | Overview | Deployment health and recent sessions |
| 2 | Chat | Agent and Team conversations |
| 3 | Workflows | Definitions, graph/tree, and run launcher |
| 4 | Agents | Agent definitions and runtime details |
| 5 | Runs | Agent, Team, and Workflow sessions/runs |
| 6 | Tools | Runtime tools, Skills, and Models |
| 7 | Data | Knowledge, Memory, Learnings, and File System |
| 8 | Observe | Traces, metrics, and evaluations |
| 9 | System | Registry, configuration, management routes, integrations |

The 2026-12-08 browser check showed one completed Queue job, the FileSystem scope controls and an explicit unconfigured-Agent state, plus HTTP 200 health checks for AgentOS, Langfuse, Gateway and Backstage. Current behavior and verification limits are recorded in the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md#2026-12-08-chatgpt-in-app-browser-filesystem-acceptance).

### Current Data and System screens (checked 2026-12-08)

Data opens the **Knowledge, Memory & Learnings** explorer. Its data-type controls switch between Memory, Learnings and Knowledge, and the database selector scopes the applicable requests. The checked deployment returned a successful empty Memory result (0 records). File System is available from Data with Agent or namespace scope, paginated listings, search and on-demand file preview; the Testing Agent has no configured FileSystem, so the UI reports that state explicitly.

System includes the deployment summary, component registry and integration health, along with the read-only Queue panel. The checked deployment had one completed Queue job. Queue summaries omit payload and error contents.

Current image files are pending a browser-supported export path. The screenshots below are retained as a dated archive and should be expanded only when historical UI context is useful.

<details>
<summary>Historical screenshots (2026-11-19 to 2026-11-21)</summary>

### Workflow parallel steps — narrow screen

The latest checked-in narrow-screen capture (2026-11-21, after the drawer fix) shows the condition branch and parallel verification group stacked vertically. Current mobile polish has not been refreshed.

![Workflow parallel verification group at 375px](docs/screenshots/workflow-parallel-latest-375px.jpg)

### Software Delivery workflow definition

Earlier desktop capture of the Software Delivery definition, including its sequence, conditional branches and parallel groups. The current POC also supports a Workflow input preview and run launcher; those controls are not shown here.

![Software Delivery workflow definition](docs/screenshots/workflow-software-delivery.jpg)

### Agent details

The latest checked-in narrow-screen Agent detail capture (2026-11-21) shows the Testing Agent's Factory fields and Skills. Current details can also include runtime data, tools and Workflow references when those sources return data.

![Testing Agent detail at 375px](docs/screenshots/agent-details-latest-375px.jpg)

### Testing Agent runtime tools

Earlier Testing Agent runtime capture lists tools returned by AgentOS and their descriptions. The current POC also exposes available parameter schemas in the Tools catalog.

![Testing Agent runtime tools](docs/screenshots/agent-testing-runtime.jpg)

### Observability Team details

Earlier Observability Team detail capture shows its available definition and member information. The current POC also exposes Workflow references and can navigate from a member to its Agent detail and back to the Team.

![Observability Team details](docs/screenshots/team-observability-details.jpg)

### Sessions and database filter

Earlier Sessions and Runs capture shows the database selector and saved-session filters. The current POC also merges matching cross-type Workflow sessions and restores supported session/run deep links after reload.

![Sessions and database filter](docs/screenshots/runs-database-filter-desktop.png)

### Run details — narrow screen

Earlier narrow-layout capture of an Agent run. Current run details show the execution events and available step, tool, usage and compaction data returned by AgentOS.

![Run details on a narrow screen](docs/screenshots/runs-agent-run-details-375px.png)

### Metrics dashboard

Earlier Observability capture of daily AgentOS metrics. The current POC also includes operational metrics and explicitly marks missing token totals and costs that the API does not provide.

![Metrics dashboard](docs/screenshots/observability-metrics-desktop.jpg)

### Run-to-Trace filter — empty result

Following a run's trace link opens Observability with that run ID as a filter. This earlier capture shows a successful query with no matching native traces; a positive run-to-trace match still needs data for acceptance.

![Run trace filter with an empty result](docs/screenshots/observability-run-trace-filter-empty-desktop.jpg)

### Memory — empty state

The Data explorer's Memory tab distinguishes a successful empty list from an unavailable or failed source. The current POC database still has no Memory records. Data also includes a scoped File System explorer; its AgentOS instance is not configured in this deployment.

![Memory empty state](docs/screenshots/data-memory-empty-375px.png)

### Knowledge — configuration unavailable

The Knowledge view explains that no Knowledge instance is configured for the selected database, while retaining navigation and retry controls. The current POC still needs a configured Knowledge instance and content source.

![Knowledge configuration unavailable](docs/screenshots/data-knowledge-unconfigured-desktop.png)

### System explorer

Earlier System capture groups deployment health, registered components, storage, models and integration status. The current POC adds read-only Approvals/Schedules lists, on-demand Schedule history, and a paginated Queue jobs view. The live Queue currently contains one completed Agent run; its payload and error fields are omitted.

![System explorer](docs/screenshots/system-explorer-desktop.jpg)

</details>

## Current delivery and limitations

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. The latest production image was built on **2026-12-08**, `sha256:470f78957923a72bc18c152857bae385e5cb565eb0e31d04d803f4e8ad3edf7b`, running against AgentOS 3.2.1. Docker production compilation, lint/type validation and static generation passed for this image; the running UI health endpoint returned HTTP 200. Image IDs are local build results and can differ on another machine.

**Verified functionality:** Agent and Team Stop, Agent background Resume after tab reload, Workflow create/cancel, and a small text attachment upload with saved-session restore have browser acceptance; exact saved-run links restore the selected run. When inline attachment content is returned, the UI retains up to 4 MiB and renders a download link; the synthetic text attachment's link was confirmed after reloading its saved Session. AgentOS management read routes for Approvals, Schedules, Components, Service Accounts and Queue stats return successfully with authentication. The System view displays aggregate counts and paginated Queue job summaries with allowlisted fields; one completed Agent run is available. Data's File System view scopes requests to an Agent or namespace and supports entries, files, search, pagination, and on-demand content preview. Testing Agent's absent FileSystem was correctly reported as unconfigured; valid scoped GETs for all four routes returned the corresponding 404.

**Current data and acceptance limits:** only one Queue job is available, so multiple pages and mixed-status rendering have not been verified. Knowledge and FileSystem are not configured; positive FileSystem listing/search/content, Memory, Learning, native Trace and Evaluation records remain unavailable. A read-only census found no PAUSED run; Agent/Team/Workflow paused Continue and Workflow background Resume therefore remain unverified. The text-file test verified upload and download-link restoration, not model byte ingestion. AgentOS media GET returned HTTP 503 because this deployment has no media storage configured; image/video/audio playback and model attachment parsing remain unverified. Full cross-route/query/pagination sampling, 125% zoom and complete keyboard checks remain open. Metrics costs are not supplied by AgentOS 3.2.1 and are not estimated. Mobile polish and a supported current screenshot export remain pending; the [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md) track the remaining work.

## Getting Started

### Prerequisites

Before setting up Agent UI, you need a running AgentOS instance. If you haven't created one yet, check out our [Creating Your First OS](/agent-os/creating-your-first-os) guide.

> **Note**: Agent UI connects to AgentOS instances through the Agno platform. Make sure your AgentOS is running before attempting to connect.

### Installation

### POC Docker deployment

For the integrated Factory deployment, follow the POC README in `AI-Software-Factory-Lab/pocs/agno`. Its Compose file builds the pinned fork and applies `agent-ui.patch`; the development overlay mounts this checkout's source for iteration.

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
