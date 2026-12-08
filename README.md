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

This fork is integrated with the AI Software Factory Lab POC on AgentOS **3.2.1**. The latest POC production overlay was built and deployed on **2026-12-08**. It includes the read-only Durable Queue summary, scoped FileSystem explorer, grouped desktop navigation, and workspace styling aligned with the prototype; production compilation, lint/type validation, static generation, and the deployed HTTP check passed. The exact Docker image ID and verification record are in the [POC implementation log](../docs/agent-ui-implementation-log.md). Capabilities that depend on `/factory/*` or other optional routes require the corresponding backend endpoints. See the [POC capability plan](https://github.com/CletusLee/AI-Software-Factory-Lab/blob/main/pocs/agno/docs/agent-ui-capability-plan.md) for the feature checklist and open acceptance items.

## Screenshots

The checked-in screenshots were taken between **2026-11-19 and 2026-11-21** and do not show the current desktop UI. On **2026-12-08**, screenshots of the redesigned desktop shell, Sessions records, Mode selectors and key workspaces were captured in ChatGPT's in-app browser and visually checked. The current browser screenshots are visible in the chat tool output, but the browser security policy rejected exporting them to repository images and explicitly disallowed alternate export routes. No current screenshot file is embedded here yet; the old images remain historical assets. Mobile polish remains deferred.

### Current desktop navigation (2026-12-08)

The current desktop UI groups **nine** sidebar destinations. The labels and order below were checked against the live desktop navigation on 2026-12-08:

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

### Desktop design refresh (2026-12-08)

The production desktop shell now follows the UX prototype's dark single-column navigation, light workspace surface, breadcrumb, selected destination, and AgentOS connection badge. The nine existing destinations, URL query navigation, and AgentOS API flows remain in place. The final image was visually checked at a 1309×1253 viewport. After a hard reload the browser had no token in frontend memory, so the current File System screen showed the disconnected / 401 state; that capture verifies the layout and auth-state presentation only, not successful data loading. The new browser capture is not embedded because this session's file-export path is blocked; export remains tracked in the POC acceptance notes.

The Chat Sidebar Sessions rows and blank state now use dark slate cards with readable light text, including selected, hover, loading, and retry states. This contrast correction is in the final image; the already-authorized browser tab was left unrefreshed after deployment to retain its in-memory token, so it still needs a refresh before that final Session palette can be viewed there.


## Current delivery and limitations

The integrated POC builds this UI from a pinned upstream checkout and applies `pocs/agno/agent-ui.patch`. The latest production image was built on **2026-12-08**, `sha256:028f409985273c983520590b777e008505a4494c0139ab626d0f8b9e77b52130`, running against AgentOS 3.2.1. Docker production compilation, lint/type validation and static generation passed for this image; Compose reported the running UI healthy. Image IDs are local build results and can differ on another machine.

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
