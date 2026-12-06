# Agent UI

A modern chat interface for AgentOS built with Next.js, Tailwind CSS, and TypeScript. This template provides a ready-to-use UI for connecting to and interacting with your AgentOS instances through the Agno platform.

<img src="https://agno-public.s3.us-east-1.amazonaws.com/assets/agent_ui_banner.svg" alt="agent-ui" style="border-radius: 10px; width: 100%; max-width: 800px;" />

## Features

- **Overview and component explorer**: AgentOS health, version, component counts, Factory revision, recent sessions and independently retried data sources. Agent and Team lists can be searched by name, ID and model; details combine available runtime and Factory definitions, tools, skills, members and Workflow references.
- **Workflow explorer**: Switch between tree and graph views of sequences, conditions and parallel groups. Inspect step paths and relationships, then open a Workflow launcher with an input preview.
- **Tools, Skills and Models**: Browse runtime tool descriptions and parameter schemas, Factory skills and their Agent references, and models reported by AgentOS.
- **Chat, Sessions and Runs**: Stream Agent and Team conversations, inspect Agent/Team/Workflow sessions and runs, and follow exact run links. Workflow runs stored in Agent- or Team-typed sessions are included in the Workflow view; available step results and compaction metadata are shown when AgentOS returns them.
- **Run controls**: Agent Stop and Workflow create/cancel have passed browser acceptance on the POC deployment. Continue, Team Stop and interrupted-stream recovery remain in progress; see [Current delivery and limitations](#current-delivery-and-limitations).
- **Data**: Read-only Knowledge, Memory and Learnings views distinguish empty, unavailable and failed sources.
- **Observability**: Native traces, daily metrics, AgentOS operational metrics and read-only evaluations. Incomplete token totals and costs not supplied by the API are identified instead of estimated.
- **System and integrations**: AgentOS configuration, registry, components and independent health checks for configured local integrations. The POC overlay adds paginated, read-only Approvals and Schedules summaries, on-demand Schedule run history, and aggregate Queue counts.
- **Multimodal chat**: The upstream interface supports references and image, video and audio content where the AgentOS endpoint and model support them. POC attachment upload and saved-media restoration are not yet accepted.
- **Modern stack**: Next.js, TypeScript, Tailwind CSS, shadcn/ui and Framer Motion.

### Current capability map (POC deployment, 2026-12-06)

```mermaid
flowchart LR
  OS["AgentOS 3.2.1"] --> UI["Agent UI · production overlay"]
  UI --> EXP["Explore<br/>Agents · Teams · Workflows<br/>Tools · Skills · Models"]
  UI --> RUN["Chat · Sessions · Runs<br/>Workflow input preview"]
  UI --> DATA["Data · Observability<br/>Knowledge · Memory · Learnings<br/>Traces · Metrics · Evaluations"]
  UI --> OPS["System · Integrations<br/>Registry · Components<br/>Approvals · Schedules · Queue"]
  RUN --> OK["Browser-verified<br/>Agent Stop · Workflow create/cancel<br/>Saved run and deep-link reload"]
  RUN --> OPEN["Still open<br/>Team Stop · paused Continue<br/>background Resume/reconnect"]
  OPS --> EMPTY["Authenticated management routes respond<br/>current lists and Queue counts are empty"]
  DATA --> LIMIT["Data-dependent checks<br/>Knowledge is unconfigured;<br/>Memory/Learnings/Traces/Evals are empty"]
```

The diagram describes the integrated POC overlay. The standalone template does not include all Factory endpoints or POC-only controls.

## Version Support

This fork is integrated with the AI Software Factory Lab POC on AgentOS **3.2.1**. The POC production overlay was last built and deployed on **2026-12-06**; capabilities that depend on `/factory/*` or other optional routes require the corresponding backend endpoints. See the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) for the feature checklist and open acceptance items.

## Screenshots

The checked-in UI captures below were taken between **2026-11-19 and 2026-11-21**, including earlier Agno 2.9.0 checkpoints. The narrow Workflow and Agent detail images now use the latest checked-in 2026-11-21 captures. None of these images is a screenshot of the 2026-12-06 AgentOS 3.2.1 production image; newer behavior is described in the capability map and feature notes. The latest browser checks and outstanding screenshot-export item are recorded in the [POC verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md#2026-12-06-chatgpt-browser-workflow-createcancel-and-parent-identity). Mobile screenshots remain historical checkpoints; mobile polish is tracked separately.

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

The Data explorer's Memory tab distinguishes a successful empty list from an unavailable or failed source. The current POC database still has no Memory records.

![Memory empty state](docs/screenshots/data-memory-empty-375px.png)

### Knowledge — configuration unavailable

The Knowledge view explains that no Knowledge instance is configured for the selected database, while retaining navigation and retry controls. The current POC still needs a configured Knowledge instance and content source.

![Knowledge configuration unavailable](docs/screenshots/data-knowledge-unconfigured-desktop.png)

### System explorer

Earlier System capture groups deployment health, registered components, storage, models and integration status. The current POC adds read-only Approvals/Schedules lists, on-demand Schedule history, and Queue aggregate counts; current management lists and counts are empty.

![System explorer](docs/screenshots/system-explorer-desktop.jpg)

## Current delivery and limitations

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. Its latest production image as of **2026-12-06** is `sha256:f1da34ea4ca9a21d6e337c3f862fdb059cda61902ea6d548a8c83ad17d63ed70`, running against AgentOS 3.2.1. Docker production compilation, lint/type validation and static generation passed for this image. Image IDs are local build results and can differ on another machine.

**Verified functionality:** Agent Stop and Workflow create/cancel have browser acceptance; exact saved-run links reload to the selected run. AgentOS management read routes for Approvals, Schedules, Components, Service Accounts and `/queue/stats` return successfully with authentication. The UI presents only safe summary fields, loads Schedule history on demand, and displays Queue aggregates.

**Current data and acceptance limits:** the management lists and Queue counts are empty, so positive-record behavior has not been verified. Knowledge is not configured for the available database; Memory, Learning, native Trace and Evaluation records are empty. Team Stop, paused Continue, background stream Resume/reconnect and reload catch-up, attachment upload/restoration, full cross-route/query/pagination sampling, 125% zoom and complete keyboard checks remain open. The latest cancellation SSE display fix is deployed but still needs a Team Stop browser recheck. Metrics costs are not supplied by AgentOS 3.2.1 and are not estimated. Mobile polish and fresh screenshot export are deferred; the [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md) track the remaining work.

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
