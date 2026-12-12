# Connect a native AgentOS

Use your own server or run the small [Python example](../examples/native.py). Only the frontend needs Node.js and pnpm. No model key, database, backend patch or proxy belongs in the frontend.

## Run the example

From this checkout, start the UI with `pnpm install --frozen-lockfile` and `pnpm dev`. In another terminal use Python 3.12 and an activated virtual environment.

```sh
cd examples
python -m pip install "agno[os]==3.2.1" sqlalchemy openai fastapi uvicorn python-multipart
python -m uvicorn native:app --host 127.0.0.1 --port 7777
```

Set server environment variables **before** starting uvicorn.

- `UI_ORIGIN` defaults to `http://localhost:3000`. Scheme, host and port must match the browser exactly. Allow the Authorization and Content-Type headers, preflight, GET and POST on your own server.
- `OS_SECURITY_KEY` enables Bearer authentication. With no key, keep the example on loopback. Never use a public unauthenticated deployment for private data or a billable model.
- `OPENAI_API_KEY` is a server-side provider credential. Set it for generation. Optional `MODEL_ID` and `OPENAI_BASE_URL` select a compatible model and service. This example defaults to gpt-4o-mini. The compatibility run used an OpenAI-compatible provider. A successful configuration check does not exercise the model.
- The example writes SQLite history in `example.db` in the working directory. Use a writable directory. Your own server can expose the directory without storing sessions.

Open [Connections](http://localhost:3000/?view=control), choose **Add AgentOS**, set **LOCAL** and enter `http://127.0.0.1:7777`. Enter the server security key without the Bearer prefix or explicitly choose **Connect without a token**. Leave optional endpoints unchecked. Choose **Save & switch**.

Open **Agents** directly. Expect **Writer**, then **Teams → Editors → Writer**. In **Workflows**, look for **Draft → Compose** and **Source AgentOS runtime**. To test generation, open Chat or select **Run workflow**, enter a message and select **Run once**. A submission may incur model charges. In **Runs** choose the corresponding session type, component, database and session.

![Draft workflow in the native client](screenshots/native-workflow.png)

[Agent directory at 375 px](screenshots/native-mobile.png)

## Compatibility and permissions

Verified on 2026-12-12 with Agno 3.2.1, Node 22.17.0, pnpm 9.15.5 and Chrome. Other Agno versions are unverified. The [106 paths](native-paths.txt) reflect this example's OpenAPI document. Servers may expose different routes.

| Area | Required access and data | Result with the example |
| --- | --- | --- |
| Direct | Public GET /health and /info for diagnostics. GET /config must return readable component arrays or session databases. | Verified with a security key and with explicit public access. |
| Directory and graph | GET /agents, /teams, /workflows and their /{id} paths. Lists are arrays with distinct string IDs. | Verified first visit, team member, back navigation and runtime steps. A live list takes precedence over a stale connection summary. |
| Chat and workflow | POST /agents/{id}/runs, /teams/{id}/runs or /workflows/{id}/runs with model access. | Verified three streamed executions through RunCompleted, TeamRunCompleted and WorkflowCompleted. |
| History | GET /sessions and /sessions/{id}/runs, /run-previews and /runs/{run_id} with storage and read permission. | Reopened agent and team sessions and matched run details by ID. |
| Overview, Tools, Data, Observe, System and Operations | Additional read access to configured services, tools, memory, knowledge, traces, metrics, evaluations, queues or approvals. | Navigation checked. The example does not populate every dataset. |
| Search, saved views and comparisons | Visible components, local browser storage, comparable runs or two readable profiles. | Verified Writer search, saving a Runs view and capturing two snapshots on one profile. The 3.2.1 agent and workflow detail records omitted `session_id`, so Compare runs stayed disabled. Inspect each session separately. Cross-server comparisons remain unverified. |

### Optional data

Choose **Edit connection → Optional /factory endpoints** to enable individual [extensions](workflow-explorer.md#optional-endpoints). A catalog-only server needs just **/factory/catalog**. These declarations enable reads for this profile in this tab. Changing the URL clears them. Reloading clears credentials, public access and extension choices. Use **Add token** to reconnect and opt back in. Bookmarked resources require explicit confirmation after reloading.

Without extensions, inspect runtime instructions, members and steps, type a workflow message manually, and use native evaluations or Runs. Missing membership or workflow references are unknown. A single 404 does not disable a route. With a 403 ask for access to that resource. With a 401 check the selected profile and authenticate again. Retry failed reads after a timeout, invalid response or server error. Check history before repeating any interrupted submission.

## Repeat the browser checks

Use the example in a fresh directory, installed Chrome and a resolvable `playwright-core` as described in [testing](testing.md). Start each pair separately. Match the frontend host exactly to UI_ORIGIN.

| Mode | Frontend command | Example port and settings | Test command |
| --- | --- | --- | --- |
| Development | `pnpm exec next dev -H 127.0.0.1 -p 3214` | 7814, UI_ORIGIN=http://127.0.0.1:3214, OS_SECURITY_KEY=native-example-local (disposable loopback test only) | `node tests/native-browser.mjs --faults` |
| Production | `pnpm build` then `pnpm exec next start -H 127.0.0.1 -p 3215` | 7815, UI_ORIGIN=http://127.0.0.1:3215, OS_SECURITY_KEY unset | `node tests/native-browser.mjs --production --runs` |

The default test browses the native server and captures screenshots under coverage. Only **--runs** submits real model requests. **--workspaces** checks search, Operations, configuration snapshots and saving a Runs view. **--faults** adds intercepted directory responses and simulated partial and full profiles, including delayed workflow metadata, rejected credentials and retryable errors. These tests require no external extension service.
