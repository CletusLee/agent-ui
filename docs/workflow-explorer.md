# Workflows, agents and teams

Choose **Workflows** to inspect a workflow published by your AgentOS server. Switch between **Graph** and **Step list**, then select a node to inspect the agent, team or function it calls. Use **Agents** to browse runtime details and follow team membership.

![Three steps of Weekly Digest loaded from the AgentOS runtime](screenshots/example-workflow.png)

## Runtime data

Agent UI reads the lists and details from the active connection. The server determines which components the current credential can see.

| Resource | List | Details |
| --- | --- | --- |
| Workflows | `GET /workflows` | `GET /workflows/{id}` |
| Agents | `GET /agents` | `GET /agents/{id}` |
| Teams | `GET /teams` | `GET /teams/{id}` |

A workflow definition describes what can run. To inspect what happened, choose a database, session and run. The diagram can still show the runtime definition when there are no recorded runs.

## Optional endpoints

Some servers provide extra metadata through the following extensions. In **Control Plane → Connections → Edit connection**, expand **Optional /factory endpoints** and enable only the routes provided by this server. The client starts with all extensions off. These choices apply to one profile and clear on reload or URL change. You can use the frontend without installing a backend patch.

| Extension | Additional information |
| --- | --- |
| `/factory/revision` | Definition revision |
| `/factory/workflows/{id}` | Extended step tree and references |
| `/factory/agents/{id}`, `/factory/teams/{id}` | Descriptions, instructions and relationships |
| `/factory/catalog`, `/factory/work-items` | Skill catalog and work item choices |
| `/factory/experiments/runs` and individual run details | Read-only experiment comparisons |

When an extension is missing, the corresponding detail may be unavailable. If the extended workflow endpoint returns 404 and the runtime detail request succeeds, the graph uses the steps returned by AgentOS. Check the source label above the canvas. Agent and team runtime details also load independently of the extended definitions.

[Return to Agent UI](../README.md#workflows)
