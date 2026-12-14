# Agent UI browser testing

Run these checks from the repository root after [installing dependencies](../README.md#quick-start). Use a separate browser profile and synthetic credentials for the isolated suites.

See [native AgentOS checks](native-agentos.md#repeat-the-browser-checks) for real streaming and session tests, per-profile extensions and fault injection.

## Verify separation before release

The direct commands check application inputs before development and production builds. The production build and start scripts also scan the server and client bundles, manifests and public assets. A failed check stops the command. Keep `scripts/check-direct-build.mjs` with the checkout. Never publish `coverage/` or `tests/`.

1. Run the [Node tests](#operations-comparison-search-and-saved-view-checks). Install Chrome; Playwright Core is included in the locked Yarn development dependencies.

2. In separate terminals start `yarn dev` and `yarn dev:mock`. Run `node tests/control-browser-check.mjs --manual` in the prepared terminal. It checks 1440 and 375 px, blocks the interceptor, exercises all scenarios and checks Chat success and failure. Both browser passes use an isolated profile, local test credentials and browser-supplied responses for two paths under `/qa/`. They never require a live AgentOS.
3. Stop both servers. From the same checkout run `yarn build` and then `yarn start`. Leave the test copies in place. In the prepared terminal run both commands below. The first verifies the served build ID and 404s. The second checks stale bookmarks, persisted data, failed connections and a single failed Chat POST. Inspect screenshots under `coverage/control-check/`.

   ```powershell
   yarn check:direct --url http://127.0.0.1:3000
   node tests/control-browser-check.mjs
   ```

## Isolated browser checks

Run from this checkout after installing the locked dependencies.

```sh
yarn run typecheck
yarn run lint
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

## Operations, comparison, search and saved view checks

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

## Browser extensions and hydration

Agent UI recognizes an existing `data-feedly-mini="yes"` on `<body>` during hydration. Other mismatches still surface in the Next.js development overlay. Reload older tabs to pick up the fix. If a different warning persists, inspect its attribute diff in a clean browser profile. The fixture scripts in the port 3198 stack trace are limited to the isolated test copy.

## Optional-service and offline checks

Start the production UI on `127.0.0.1:3215` and install Chrome. The following
tests intercept synthetic AgentOS responses; they do not use real credentials
or invoke model runs. The matrix covers empty results, explicit missing
configuration, 401, 403, 404, 503 and a real timeout for each of Approvals,
Schedules, Knowledge, Traces and Metrics.

```sh
node tests/net-queue-browser.mjs
node tests/net-optionals-browser.mjs
NET_UI_URL=http://127.0.0.1:3215 node tests/net-matrix-browser.mjs
NET_UI_URL=http://127.0.0.1:3215 node tests/net-database-scope-browser.mjs
NET_UI_URL=http://127.0.0.1:3215 node tests/net-offline-browser.mjs
NET_UI_URL=http://127.0.0.1:3215 node tests/net-switch-browser.mjs
node tests/net-fonts-browser.mjs
node tests/net-screenshots.mjs
NET_UI_URL=http://127.0.0.1:3215 NET_SCREENSHOTS=1 node tests/net-database-scope-browser.mjs
```

The screenshot commands write only synthetic fixture images. The font test
also blocks local font files and records Traditional Chinese fallback samples.
