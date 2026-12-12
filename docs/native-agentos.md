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

Verified on 2026-12-12 with Agno 3.2.1, Node 22.17.0 and Chrome. The [106 paths](native-paths.txt) reflect this example's OpenAPI document. Servers may expose different routes.

We also checked public, read-only access on Agno 2.9.0 with SQLite. All ten workspaces opened, including the native workflow graph and the 375 px component directory. Queue statistics and jobs returned 404. We did not verify execution, authenticated access or extensions on that version.

| Area | Required access and data | Result with the example |
| --- | --- | --- |
| Direct | Public GET /health and /info for diagnostics. GET /config must return readable component arrays or session databases. | Verified with a security key and with explicit public access. |
| Directory and graph | GET /agents, /teams, /workflows and their /{id} paths. Lists are arrays with distinct string IDs. | Verified first visit, team member, back navigation and runtime steps. A live list takes precedence over a stale connection summary. |
| Chat and workflow | POST /agents/{id}/runs, /teams/{id}/runs or /workflows/{id}/runs with model access. | Verified three streamed executions through RunCompleted, TeamRunCompleted and WorkflowCompleted. |
| History | GET /sessions and /sessions/{id}/runs, /run-previews and /runs/{run_id} with storage and read permission. | Reopened agent and team sessions and matched run details by ID. |
| Overview, Tools, Data, Observe, System and Operations | Additional read access to configured services, tools, memory, knowledge, traces, metrics, evaluations, queues or approvals. | Navigation checked. The example does not populate every dataset. |
| Search, saved views and comparisons | Visible components, local browser storage, comparable runs or two readable profiles. | Verified Writer search, saving a Runs view and capturing two snapshots on one profile. The 3.2.1 agent and workflow detail records omitted `session_id`, so Compare runs stayed disabled. Inspect each session separately. Cross-server comparisons remain unverified. |

## Capabilities

For Agno 3.2.1 Workflow runs that omit a top-level session ID, comparison is also available when stored root start and completion events both independently confirm the same run, session and workflow. Missing, repeated or conflicting events keep comparison disabled. Run comparison does not guess that same-named steps belong together when their IDs differ.

The deterministic 3.2.1 tests include `tests/native-compare.mjs` and `tests/native-history-race.mjs`. Their header comments describe the isolated services and commands. The comparison test creates three temporary workflow runs only when `--seed` is explicitly supplied. The history test submits two runs to its isolated SQLite instance and delays a read to check concurrent session updates.

Open **System → Capabilities** to filter operations by name, workspace or status. Each card shows the latest evidence for one operation on the active connection. A detail or database result describes the last request in that scope. Results are held in this tab. Switching connections or credentials discards them.

| Status | What to do |
| --- | --- |
| Unknown | Open the workspace to check access. A missing field or a single 404 leaves support uncertain. |
| Checking | Wait for the read to finish. Concurrent requests for the same URL share one read. |
| Available | Use the operation. An empty directory is a valid result. |
| Not configured | Check the reported prerequisite. Live chat can still work without session storage. |
| Restricted | Ask for access to that resource. A rejected credential requires authentication in Connections. |
| Error | Retry the affected read in the workspace. Verify any uncertain submission in Runs before trying again. |
| Unsupported | Automatic mode hides the affected entry and blocks ordinary requests. Open an old link to see the reason. |

**Re-check** clears previous observations and reads only health, version and configuration. It never starts a run. Other operations are checked when you use them. A server must explicitly rule out an operation before the UI hides it. A missing OpenAPI path alone has no effect. Seven optional extensions require separate opt-in, even in developer mode.

In **Capabilities → Settings → Feature Visibility**, choose **Automatic**, **Show all** or **Developer mode**. The latter two expose unavailable entries, and developer mode shows route templates. These choices do not enable extensions or change request permissions.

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

### Repeat with a deterministic model

The [native fixture](../tests/native_fixture.py) uses Agno's model interface to return a fixed sentence. AgentOS handles the HTTP API, streaming events, database writes and history. No model credential is needed. Only run this fixture on loopback. Use an empty test directory and keep the browser checks separate from any live provider.

Install the Python dependencies listed above and run these commands from `tests/` in separate terminals. Each process creates its own temporary SQLite history or has no database. The Bearer profile uses the disposable test key in the script.

```sh
python -m uvicorn native_fixture:sqlite --factory --port 7815
python -m uvicorn native_fixture:minimal --factory --port 7816
python -m uvicorn native_fixture:bearer --factory --port 7817
```

Use the development and production frontend ports above. Run from the repository root with Playwright available. For an independent development copy on port 3216, add `--isolated`.

```sh
node tests/native-browser.mjs --fixture --runs --workspaces --faults --data
node tests/native-browser.mjs --production --fixture --runs --workspaces --faults --data
```

These runs check the three completion events, agent and team history, the empty Team directory on the minimal service and live chat without retained history. `--data` checks the empty Memory and Evaluations pages on SQLite. The browser intercepts the two extension profiles and one directory fault sequence. It withdraws each of the seven optional endpoints separately with HTTP 404, checks the native fallback and retries after recovery.

With production on 3215 and public SQLite on 7815, run `node tests/capability-browser.mjs` for native diagnostics, then a separate pass with injected 403, 501 and 503 responses. Run `node tests/workspace-capabilities.mjs --production` for intercepted workspace failures, keyboard navigation and retry. Both tests use desktop and 375 px viewports. Use `node --experimental-strip-types --test tests/*.test.mjs` for the unit suite.

Summaries under `coverage/native-*-requests.json` count responses by profile, method, route template and status. Requests cancelled before a response are excluded. Screenshots use separate `native-bearer-`, `native-public-` and `native-postgres-` prefixes to keep simultaneous test runs separate.

### PostgreSQL, Knowledge and tracing

Use a disposable PostgreSQL 16 container with its database bound only to the shared container loopback. Keep port 5432 unpublished. This fixture inserts synthetic memory, knowledge content metadata and evaluation rows and enables local tracing. It exercises browsing and reading, with no vector search or external trace export.

The following PowerShell commands use an existing Python 3.12 image with `agno[os]==3.2.1`, SQLAlchemy, psycopg 3, OpenTelemetry SDK and uvicorn installed. Set `$image` to that image's local tag. The image needs no application code. Run from the repository root.

```powershell
$fixture = (Resolve-Path tests/native_fixture.py).Path
docker run --rm -d --name cap-native-storage --tmpfs /var/lib/postgresql/data:rw -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=cap_fixture -p 127.0.0.1:7818:7777 pgvector/pgvector:pg16 -c listen_addresses=127.0.0.1
docker exec cap-native-storage pg_isready -h 127.0.0.1 -U postgres -d cap_fixture
```

Wait until PostgreSQL reports that it accepts connections, then start the AgentOS process and the browser check.

```powershell
docker run --rm -d --name cap-native-postgres --network container:cap-native-storage --mount "type=bind,src=$fixture,dst=/tmp/native_fixture.py,readonly" -w /tmp -e AGNO_TELEMETRY=false -e CAP_DISPOSABLE_POSTGRES=1 --entrypoint python $image -m uvicorn native_fixture:postgres --factory --host 0.0.0.0 --port 7777 --no-access-log
node tests/native-browser.mjs --postgres --runs
```

The test opens real PostgreSQL sessions, reads the seeded data, checks trace details and reads daily metrics. Daily metrics can be empty before the next aggregation. Stop the two disposable services after testing with `docker stop cap-native-postgres` followed by `docker stop cap-native-storage`. The in-memory database disappears when its container stops.
