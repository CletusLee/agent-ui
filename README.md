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

### Workflow and Runs browser capture (2026-12-09)

On 2026-12-09, Workflow and Runs were captured and visually reviewed in the ChatGPT in-app browser. Fixture captures show the prototype-aligned branch and rejoin graph, a three-step parallel group, timestamp-sorted outcomes, cross-storage session choices, mapped and raw step evidence, and a top-level ERROR Run panel. The live production captures show the current AgentOS connection issue: Workflow definitions remain loading and Runs has no loaded sessions. The browser tool returned these captures in the chat but exposes no supported file-delivery path to the repository; its screenshot policy also blocks alternate export methods. No stale screenshot is presented as the current light-workspace design, and the captures are not embedded here yet.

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

This fork is integrated with the AI Software Factory Lab POC on AgentOS **3.2.1**. The latest POC production overlay was built and deployed on **2026-12-09**. It includes the read-only Durable Queue summary, scoped FileSystem explorer, grouped desktop navigation, and Workflow／Runs inspection aligned with the prototype; production compilation, lint/type validation, static generation, patch application, and the deployed UI HTTP check passed. Workflow／Runs read requests now have a 15-second deadline and expose retryable errors when AgentOS stops responding. The final desktop image is `sha256:6589d68912ce2475f362f1da85aa889f4569cb3b9e99f9fc65c2fd65e175350f`; its exact verification record is in the [POC implementation log](../docs/agent-ui-implementation-log.md). Capabilities that depend on `/factory/*` or other optional routes require the corresponding backend endpoints. See the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) for the feature checklist and open acceptance items.

## Screenshots

The checked-in screenshots were taken between **2026-11-19 and 2026-11-21** and do not show the current desktop UI. On **2026-12-08**, the redesigned shell and key workspaces were captured in ChatGPT's in-app browser. On **2026-12-09**, Workflow and Runs captures were reviewed for both the isolated fixture and the production AgentOS connection state. They are visible in the browser tool output, but the browser provides no supported repository file-delivery route and its security policy prohibits alternate export. No current screenshot file is embedded here yet; the older images remain historical assets. Mobile polish remains deferred.

### Current desktop navigation (2026-12-09)

The current desktop UI groups **nine** sidebar destinations. The labels and order below were checked in the production UI on 2026-12-09:

| Sidebar group | Destinations | Main destination |
|---|---|---|
| Overview | Overview | Deployment health and recent sessions |
| Workspaces | Chat · Workflows · Runs | Conversations, definitions, and run history |
| Components & Data | Agents · Tools · Data | Runtime components, Skills, Models, and AgentOS data |
| Observe & Operate | Observe · System | Traces, metrics, evaluations, registry, management routes, integrations |

All nine existing `view` routes, selection state and page query parameters are preserved.

An earlier 2026-12-08 browser check showed one completed Queue job, the FileSystem scope controls and an explicit unconfigured-Agent state, plus HTTP 200 health checks for AgentOS, Langfuse, Gateway and Backstage. In the latest capture, the Queue panel returned no counts and its jobs request failed. Current behavior and verification limits are recorded in the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md#2026-12-08-chatgpt-in-app-browser-filesystem-acceptance).

### Current Data and System screens (checked 2026-12-08)

The current Data page is titled **AgentOS data & files**. Its controls switch among Memory, Learnings, Knowledge and File System. Memory uses the AgentOS default database and currently returns a successful empty result (0 records). File System provides Agent or Namespace scope, optional directory and search fields, entry browsing, file listing and on-demand content preview. With no Agent selected, its browse and search actions remain disabled.

The current System page shows AgentOS health **OK**, version **3.2.1**, 26 Agents, 3 Teams, 2 Workflows, one session database and the available model. Management capability checks returned HTTP 200. In the latest capture, however, the Queue summary had no counts and the Queue jobs request showed a fetch error; the earlier one-completed-job result is not displayed in this current browser session. Queue payloads and errors remain omitted from the UI.

### Desktop design refresh (2026-12-09)

The production desktop shell follows the UX prototype's dark single-column navigation, light workspace surface, breadcrumb, selected destination, and AgentOS connection badge. The nine existing destinations and URL query navigation remain in place. In the latest production recheck, one previously initialized `localhost:3000` tab showed connected and loaded Workflow names, but its selected Workflow definition and Runs data kept loading. Direct health and Workflow-list requests timed out from the host and the UI container. Docker confirms the separate `localhost:3002` service is `factory-agent-ui-fixture`, a Next.js dev container with the UI source mounted; its `fixture-workflow-*` route displays seeded synthetic data and is not proof of a production AgentOS connection. A newly initialized production tab showed disconnected; after the final image reload it showed `NO TOKEN SET`. AgentOS is running with no Docker healthcheck and zero restarts, but its own loopback `/health` request timed out after 8 seconds. Positive Workflow and Runs rendering, including error and raw evidence states, was verified against the isolated fixture. A direct Run deep link and Browser Back／Forward on the Workflow ↔ Runs path restored the same session/run. Current browser captures are not embedded because the in-app browser has no supported file export path; the limitation is tracked in the POC acceptance notes.

The Chat Sidebar Sessions rows and blank state now use dark slate cards with readable light text, including selected, hover, loading, and retry states. This contrast correction is in the final image; the final production tab reload showed no token, so its current AgentOS status is disconnected.


## Current delivery and limitations

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. The latest production image was built and deployed on **2026-12-09** for AgentOS 3.2.1. Docker production compilation, lint/type validation, static generation and patch application passed; the running UI returned HTTP 200. The exact image ID is recorded in the [POC implementation log](../docs/agent-ui-implementation-log.md). The AgentOS container remains running, but host and container `/health` requests plus the authorized Workflow list request timed out in the latest checkpoint, so live Workflow data could not be verified.

**Verified functionality:** Agent and Team Stop, Agent background Resume after tab reload, Workflow create/cancel, and a small text attachment upload with saved-session restore have browser acceptance; exact saved-run links restore the selected run. The desktop Workflow view selects database, workflow, cross-storage sessions and runs, shows a zoomable condition/parallel graph with nested result timeline and node evidence, and preserves the selected run path in the URL. Workflow Runs details expose available outcomes, input/output, events, executor runs, session state and metrics. ChatGPT in-app browser verified those screens against an isolated synthetic fixture; the production image is deployed. When inline attachment content is returned, the UI retains up to 4 MiB and renders a download link; the synthetic text attachment's link was confirmed after reloading its saved Session. AgentOS management read routes for Approvals, Schedules, Components, Service Accounts and Queue stats return successfully with authentication. The System view displays aggregate counts and paginated Queue job summaries with allowlisted fields; one completed Agent run is available. Data's File System view scopes requests to an Agent or namespace and supports entries, files, search, pagination, and on-demand content preview. Testing Agent's absent FileSystem was correctly reported as unconfigured; valid scoped GETs for all four routes returned the corresponding 404.

**Current data and acceptance limits:** live Workflow definitions and Run sessions could not load while AgentOS requests timed out. The isolated fixture verified graph rendering, step identity mapping, timestamp ordering, unmapped raw evidence, run-level errors, direct Workflow/Run deep links, and Browser Back／Forward, but this is not live-data acceptance. UX-03／UX-05 still need paused and ambiguous results, stale or missing links, Run switching races, cross-DB and other page history cases, 375 px／125% zoom and full keyboard checks; mobile polish is deferred. The README has not embedded current screenshots because the in-app browser does not expose a supported repository export path. Other data limits remain: only one Queue job is available; Knowledge and FileSystem are not configured; positive FileSystem listing/search/content, Memory, Learning, native Trace and Evaluation records remain unavailable. A read-only census found no PAUSED run; Agent/Team/Workflow paused Continue and Workflow background Resume therefore remain unverified. The text-file test verified upload and download-link restoration, not model byte ingestion. AgentOS media GET returned HTTP 503 because this deployment has no media storage configured; image/video/audio playback and model attachment parsing remain unverified. Full cross-route/query/pagination sampling, 125% zoom and complete keyboard checks remain open. Metrics costs are not supplied by AgentOS 3.2.1 and are not estimated. The [capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) and [verification evidence](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-verification-evidence.md) track the remaining work.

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
