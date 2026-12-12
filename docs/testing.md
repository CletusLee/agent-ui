# Agent UI browser testing

Run these checks from the repository root after [installing dependencies](../README.md#quick-start). Use a separate browser profile and synthetic credentials for the isolated suites.

See [native AgentOS checks](native-agentos.md#repeat-the-browser-checks) for real streaming and session tests, per-profile extensions and fault injection.

## Verify separation before release

The direct commands check application inputs before development and production builds. The production build and start scripts also scan the server and client bundles, manifests and public assets. A failed check stops the command. Keep `scripts/check-direct-build.mjs` with the checkout. Never publish `coverage/` or `tests/`.

1. Run the [Node tests](#operations-comparison-search-and-saved-view-checks). With Chrome installed, set up the optional browser runner in PowerShell from this checkout. The optional tools stay under the ignored coverage directory.

   ```powershell
   npm install --prefix coverage/qa --ignore-scripts --no-audit --no-fund playwright-core@1.56.1
   $env:NODE_PATH = (Resolve-Path coverage/qa/node_modules).Path
   ```

2. In separate terminals start `pnpm dev` and `pnpm dev:mock`. Run `node tests/control-browser-check.mjs --manual` in the prepared terminal. It checks 1440 and 375 px, blocks the interceptor, exercises all scenarios and checks Chat success and failure. Both browser passes use an isolated profile, local test credentials and browser-supplied responses for two paths under `/qa/`. They never require a live AgentOS.
3. Stop both servers. From the same checkout run `pnpm build` and then `pnpm start`. Leave the test copies in place. In the prepared terminal run both commands below. The first verifies the served build ID and 404s. The second checks stale bookmarks, persisted data, failed connections and a single failed Chat POST. Inspect screenshots under `coverage/control-check/`.

   ```powershell
   pnpm check:direct --url http://127.0.0.1:3000
   node tests/control-browser-check.mjs
   ```

## Isolated browser checks

Run from this checkout after installing the locked dependencies.

```sh
pnpm run typecheck
pnpm run lint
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
