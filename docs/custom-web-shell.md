# Custom Web Shell

The xacpx Web workbench is replaceable. A plugin can take over the current page with `ui.replaceApp(render)`, or a local daemon can serve a complete custom frontend from a directory of static files. Both paths use the same Threads, RPCs, realtime events, terminal streams, and desktop streams as the built-in workbench.

Custom Web Root is a static frontend host, not a second runtime. xacpx does not bundle React, Vue, Svelte, or application code for you. Ship plain HTML/ESM, or build your framework of choice and place its output in the shell directory.

## Choose the extension level

| Need | Use | Lifetime |
|---|---|---|
| Add a panel, drawer, view, or replace the current workbench while keeping the official shell around it | Plugin `ui.replaceApp(render)` | The plugin is enabled and its Web module is loaded |
| Replace the entire Web surface, including navigation, styling, and application lifecycle | Custom Web Root | Until `xacpx web use builtin`, `xacpx web reset`, or the recovery path is used |
| Extend only one region without owning the page | Existing plugin slots, overrides, views, and drawers | The plugin is enabled |

The light path is documented in [Plugin Development](./plugin-development.md#web-workbench-extension-host). The rest of this page covers Custom Web Root and the shared browser platform.

## Quick start with the offline CLI

The CLI reads and writes the shell state directly. It works when the daemon is stopped and when the custom frontend cannot boot.

```bash
# Create <coreHome>/web/my-shell with index.html, app.js, and style.css
xacpx web scaffold my-shell

# The scaffold is preview-only by default
xacpx web status

# Preview it without replacing the active workbench
xacpx web preview <coreHome>/web/my-shell
# Open http://127.0.0.1:7138/__preview/

# Activate it
xacpx web use <coreHome>/web/my-shell

# Return to the built-in workbench without deleting your files
xacpx web use builtin
# Equivalent:
xacpx web reset
```

`scaffold` also accepts `--template minimal|blank`, `--activate`, and `--overwrite`. The default template is `minimal`; `--activate` switches to it immediately instead of only setting the preview directory. An existing scaffold directory is never overwritten unless `--overwrite` is explicit.

### State and files

| Path | Purpose |
|---|---|
| `<coreHome>/web-shell.json` | `mode`, `activeDir`, `previewDir`, and `updatedAt` |
| `<coreHome>/web/<name>` | Default scaffold location and recommended home for custom shells |

`mode` is `builtin` or `custom`. Activating a directory requires an `index.html`. The directory is resolved through its real path, and every served asset must remain inside that root. The per-file limit is 16 MiB.

`xacpx web reset` and `xacpx web use builtin` clear the active and preview configuration. They do not delete the custom source directory.

## Static hosting rules

A custom shell is a normal static site:

- `index.html` is the entry point.
- HTML, ESM JavaScript, CSS, JSON, SVG, images, fonts, WASM, source maps, and text files are served with their corresponding content types.
- Missing extensionless routes fall back to `index.html`, so client-side routers work.
- A request for a missing file with an extension returns `404` instead of the SPA entry.
- `/assets/*` tries the active custom tree first. If the custom file is missing, the built-in workbench asset is used. This lets a custom shell inherit selected built-in assets without copying the whole application.
- `/api/*`, `/ws/*`, `/desktop/*`, `/sdk/*`, `/__preview/*`, and `/__rescue/*` are platform routes. Custom Web Root cannot replace them.
- Custom responses use `Cache-Control: no-store`; built-in content-hashed assets may use immutable caching.

The local server also injects a boot guard into custom HTML. The guard installs `window.__xacpxWebReady`, listens for startup errors and unhandled rejections, and starts a 6-second timer. Preview HTML gets the same guard, but a preview failure shows an inline error card instead of redirecting the active workbench.

### Framework build output

React, Vue, Svelte, and other static frameworks work without special integration. Build the application, copy the output into the shell directory, and make sure the generated `index.html` and referenced assets use root-relative or relative URLs.

```text
my-shell/
├── index.html
├── assets/
│   ├── app-<hash>.js
│   └── app-<hash>.css
└── favicon.svg
```

No server-side rendering, plugin transpilation, or framework runtime is provided by the shell host.

## Browser SDK

`GET /sdk/xacpx-client.js` is a zero-dependency browser ESM module. It has no bare package imports and can be loaded directly by a custom page.

```js
import { createXacpxClient } from "/sdk/xacpx-client.js";

const client = createXacpxClient({
  // baseUrl: "https://relay.example.com", // optional cross-origin host
  // token: "<access-token>",             // optional bearer token
  // instanceId: "local",                  // optional Relay instance
  // autoReady: false,                      // default
});
```

| Method | Purpose |
|---|---|
| `config()` | Read and cache `hostMode`, `defaultInstanceId`, capabilities, and host metadata. |
| `me()` | Return the signed-in identity. |
| `login(token)` / `logout()` | Manage the host session. |
| `instances()` | List instances visible to the current account. |
| `rpc(name, input, { instanceId }?)` | Call a core or plugin RPC. Local hosts use `POST /api/rpc`; Relay hosts use `POST /api/instances/:instanceId/rpc`. |
| `schema(instanceId?)` | Read the JSON Schema from `GET /api/rpc/schema`. |
| `on(type, listener)` | Subscribe to `/ws/rpc`. `*` receives every event; an exact type filters the stream. Returns an unsubscribe function. |
| `ready()` | Report that the custom UI has mounted by calling the boot guard's `window.__xacpxWebReady`. |
| `rescueUrl()` | Return `/?safe=1`, or the equivalent URL under `baseUrl`. |
| `webShell` | Call local Web Shell RPCs or Relay account Web Shell HTTP APIs. |
| `dispose()` | Close the socket, cancel reconnect timers, and remove listeners. |

Relay RPC instance selection uses, in order: the explicit `instanceId` option, `input.instanceId`, `input.executionInstanceId`, the client option, `config.defaultInstanceId`, then the first online instance.

The WebSocket client reconnects with exponential backoff from 250 ms to 8 seconds. `autoReady` is false by default. Call `ready()` after the application has rendered its first usable screen, not while the page is still blank.

### Minimal application

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>My xacpx shell</title>
</head>
<body>
  <main id="app"><p>Starting xacpx…</p></main>
  <script type="module">
    import { createXacpxClient } from "/sdk/xacpx-client.js";
    import "/sdk/xacpx-elements.js";

    const client = createXacpxClient();
    const app = document.querySelector("#app");
    const markdown = document.createElement("xacpx-markdown");
    markdown.content = "# My xacpx shell";
    app.replaceChildren(markdown);
    client.ready();

    const result = await client.rpc("threads.list", {});
    markdown.content = result.items
      ?.map((thread) => `- ${thread.title ?? thread.id}`)
      .join("\n") || "No Threads yet.";
  </script>
</body>
</html>
```

### Web Shell helpers

The SDK's `webShell` object exposes:

| Helper | Route or RPC |
|---|---|
| `status()` | `plugin.web_shell.status` |
| `activate(dir)` | `plugin.web_shell.activate` |
| `preview(dir)` | `plugin.web_shell.preview` |
| `reset()` | `plugin.web_shell.reset` |
| `scaffold(input)` | `plugin.web_shell.scaffold` |
| `relayStatus()` | `GET /api/account/web-shell` |
| `setRelayMode(payload)` | `PUT /api/account/web-shell` |
| `uploadRelayBundle(payload)` | `PUT /api/account/web-shell/bundle` |
| `resetRelay()` | `DELETE /api/account/web-shell` |

The local status result contains `mode`, `activeDir`, `previewDir`, `webHome`, and `updatedAt`. Relay status is described below.

## Authentication and logout

- **Local host with an access token:** an unauthenticated HTML navigation receives the built-in login workbench, not the custom shell. `/api/config` and `/api/login` remain platform routes; after a successful login, the custom shell is served normally.
- **Relay:** `/login`, `/invite`, and `/invite/*` always use the built-in workbench. Logout deletes the Relay session cookie and returns `Clear-Site-Data: "storage"`, asking the browser to clear storage for the Relay origin.
- **Same-origin boundary:** `Clear-Site-Data` applies to the origin that returned the response. It is safe when xacpx has a dedicated origin; unrelated applications hosted on the same origin would also have their browser storage cleared. It does not clear storage for a custom shell hosted on another origin, so a cross-origin shell must clear its own origin when needed.

## Native Web Components

`GET /sdk/xacpx-elements.js` registers three custom elements and re-exports `createXacpxClient`. Registration is idempotent, so importing the module more than once is safe.

| Element | Important attributes | Behavior |
|---|---|---|
| `<xacpx-markdown>` | `content`, `streaming` | Renders Markdown and Mermaid inside an isolated shadow root. The `content` property and `streaming` boolean property are also available. |
| `<xacpx-terminal>` | `instance-id`, `thread-id`, `cols`, `rows`, `theme` | Opens a terminal stream, renders with xterm, replays output after reconnect, and closes the stream when removed. |
| `<xacpx-desktop>` | `instance-id`, `view-only` | Opens the instance desktop through the existing RFB/VNC client and closes it when removed. |

```html
<xacpx-markdown content="## Live Thread"></xacpx-markdown>

<xacpx-terminal
  instance-id="local"
  thread-id="<thread-id>"
  cols="100"
  rows="30"
  theme="dark">
</xacpx-terminal>

<xacpx-desktop instance-id="local" view-only></xacpx-desktop>
```

The local instance id is `local`. Relay pages normally use an instance id returned by `client.instances()`. Terminal and desktop elements manage their own subscriptions, resize observers, reconnect state, and cleanup; removing the element releases the stream.

## Schema and RPC discovery

`GET /api/rpc/schema` returns the RPC input/output schemas and realtime event schemas. The local host returns the 59 core RPCs plus dynamically registered plugin RPCs. Relay returns the core schema when no `instanceId` is supplied; pass `?instanceId=<id>` to include that instance's plugin RPCs when the connector is online. An offline Relay instance falls back to the core schema with `instanceOffline: true`.

```js
const schema = await client.schema("local");
const rpcNames = schema.rpcs?.map((rpc) => rpc.name) ?? [];
```

The same schema powers Plugin Center, Agent tooling, and custom frontends, so generated clients do not need a second API catalog.

## Agent MCP creation tools

The kernel exposes five MCP tools for building and recovering a Custom Web Root:

| Tool | Input | Purpose |
|---|---|---|
| `web_shell_docs` | `{}` | Read the SDK, preview, rescue, and Relay replacement guide. |
| `web_shell_status` | `{}` | Return active, preview, and built-in shell state. |
| `web_shell_scaffold` | `{ name, template?, activate? }` | Create a zero-build shell under `<coreHome>/web`. |
| `web_shell_activate` | `{ dir }` | Activate a directory containing `index.html`. |
| `web_shell_reset` | `{}` | Return to the built-in shell without deleting custom files. |

A typical Agent flow is:

1. Read `web_shell_docs`.
2. Inspect `web_shell_status`.
3. Call `web_shell_scaffold` with a short kebab-case name.
4. Edit the generated HTML, ESM, and CSS.
5. Open `/__preview/` and verify the page.
6. Call `web_shell_activate` only after the preview works.

There is no separate `web_shell_preview` MCP tool. `web_shell_scaffold` sets the new directory as the preview by default. To preview an existing directory, call `plugin.web_shell.preview` with `{ dir }` through the RPC gateway.

## Light path: `ui.replaceApp(render)`

A plugin can replace the whole workbench without changing the daemon's active Custom Web Root:

```js
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

The last activated plugin that calls `replaceApp` wins. Disabling, reloading, or unloading that plugin removes the takeover and restores the official shell. Safe mode skips the plugin module entirely.

The host renders the takeover at full viewport size. A synchronous throw or rejected async render returns to the official shell and shows a failure card with **Disable plugin** and **Ask Agent to fix**. A low-profile `xacpx` control remains above the custom page; it opens a menu with **Built-in workbench** and **Plugin Center**, and `Esc` exits the takeover.

Use this path when the plugin should participate in the existing plugin lifecycle. Use Custom Web Root when the frontend should load before plugin modules and own the whole document.

## Relay Hub: per-account whole-site replacement

Relay can replace the workbench for one authenticated account without affecting any other account. The choice is stored in the hub's `account_web_shells` row and bundle files under the hub's `web-shells/<accountId>` directory. Instance-backed files remain on the connector; Relay forwards authenticated asset requests to that instance.

### Modes

| `mode` | Meaning |
|---|---|
| `builtin` | Serve the packaged built-in workbench. |
| `instance` | Serve the Custom Web Root configured on an instance owned by the current account. |
| `bundle` | Serve a static bundle uploaded to the hub for the current account. |

Preview has a parallel `previewMode` of `none`, `instance`, or `bundle`, with `previewInstanceId` for instance previews.

### Account API

All endpoints require a valid Relay web session and operate only on the authenticated `account.id`.

| Method and route | Purpose |
|---|---|
| `GET /api/account/web-shell` | Return `mode`, `instanceId`, `previewMode`, `previewInstanceId`, bundle counts/bytes, and `updatedAt`. |
| `PUT /api/account/web-shell` | Update `mode`, `instanceId`, `previewMode`, or `previewInstanceId`. Instance ids must belong to the current account. |
| `PUT /api/account/web-shell/bundle` | Replace an `active` or `preview` bundle. The target defaults to `active`. |
| `DELETE /api/account/web-shell` | Reset the account to `builtin` and remove its uploaded bundles. |

Select an instance shell:

```bash
curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell \
  -H 'content-type: application/json' \
  -d '{"mode":"instance","instanceId":"my-box"}'
```

Upload a bundle, then activate it:

```json
{
  "target": "active",
  "files": [
    { "path": "index.html", "contentBase64": "PGgxPk15IHNoZWxsPC9oMT4=" },
    { "path": "assets/app.js", "contentBase64": "..." }
  ]
}
```

```bash
curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell/bundle \
  -H 'content-type: application/json' \
  --data-binary @bundle.json

curl -b relay-cookies.txt \
  -X PUT https://relay.example.com/api/account/web-shell \
  -H 'content-type: application/json' \
  -d '{"mode":"bundle"}'
```

A bundle must contain `index.html`, at most 200 files, and at most 16 MiB of decoded content. Paths must be relative and cannot contain empty, `.` or `..` segments, backslashes, drive prefixes, or NUL bytes. The JSON request body is limited to 24 MiB to allow for base64 expansion.

### Isolation and caching

- Every status, update, upload, and reset call derives the account from the session cookie, never from a request-body account id.
- Instance selection rechecks `(instanceId, accountId)` ownership before storing or serving it.
- Bundle roots are keyed by a validated account id.
- Account Web Shell API and custom asset responses use `Cache-Control: private, no-store` and `Vary: Cookie`.
- `/sdk/*` always comes from the built-in package so every custom shell uses the same SDK.
- `/login`, `/invite`, `/invite/*`, and `/__rescue` always serve the built-in workbench.
- `/api/*`, `/ws/*`, and `/desktop/*` are never handled by a custom shell.
- An unauthenticated request receives the built-in workbench rather than another account's custom shell.
- If an instance-backed HTML navigation finds its instance offline or unavailable, Relay redirects to `/?safe=1&webShellRollback=1&reason=instance-offline` or `reason=instance-unavailable`.
- Missing or unavailable instance assets fall back to built-in assets where possible, preventing a broken custom shell from taking the platform routes down with it.

Relay preview rewrites root-relative page assets under `/__preview/`; rescue rewrites them under `/__rescue/`. Platform paths such as `/sdk/`, `/api/`, `/ws/`, `/desktop/`, `/__preview/`, and `/__rescue/` are left unchanged.

## Three layers of zero-lockout recovery

| Layer | Trigger | Result |
|---|---|---|
| Explicit rescue | Open `/?safe=1` or `/__rescue` | Serve the built-in workbench and bypass custom HTML/assets. |
| Boot heartbeat | Custom HTML throws, rejects, or does not call `client.ready()` within 6 seconds | Redirect to `/?safe=1&webShellRollback=1&reason=...`; the built-in shell shows the rollback banner. |
| Offline CLI | Run `xacpx web reset` or `xacpx web use builtin` on the daemon machine | Restore `mode: builtin` directly from disk, even if the daemon or Web UI is unavailable. |

The rollback banner offers two actions: restore the built-in Web Shell permanently, or ask the Agent to diagnose and fix the custom frontend. The browser rescue routes are registered before custom routing and cannot be overridden by a shell directory.

## Operational checklist

- Keep a `/?safe=1` link in the custom page while developing.
- Render a usable screen before calling `client.ready()`.
- Use relative or root-relative asset URLs that match the host route.
- Do not try to replace `/api`, `/ws`, `/desktop`, `/sdk`, `/__preview`, or `/__rescue`.
- Preview first, activate second.
- For Relay, verify the selected instance belongs to the current account and is online.
- Treat uploaded bundles and local shell directories as application source; back them up separately from xacpx state.
- If a shell is unusable, use the CLI reset path before editing state files by hand.

## Assemble an official workbench from scratch (Wave 4A)

The official preset is 11 capability domains (`officialWorkbenchPreset`). A
host boots exactly the domains it wants; RPC names and `plugins.set`
semantics are unchanged by the selection.

Backend (daemon side) — `bootXacpxKernel({ officialPlugins })`:

```ts
// Full official preset (default when omitted):
await bootXacpxKernel({ officialPlugins: "official" });
// Minimal empty shell: kernel primitives only (threads/turns/chat):
await bootXacpxKernel({ officialPlugins: "minimal" });
// A subset of the 11 domains:
await bootXacpxKernel({
  officialPlugins: ["plugin-files", "plugin-team", "plugin-bots"],
});
```

Frontend (browser side) — `createWorkbench({ plugins })` from the published browser SDK:

```ts
// The SDK is served by the daemon itself at /sdk/xacpx-client.js (zero
// package imports, one ESM module). @ganglion/xacpx-web's package exports
// only "." (the root resolver), so there is no subpath import — load the
// served module:
import { createWorkbench } from "/sdk/xacpx-client.js";

// Omitted plugins = the full official preset (today's default workbench):
const workbench = createWorkbench();
// Sample the host's real directory once; only selected ∩ listed-and-
// enabled domains are effective. The host never booted a domain you
// selected? It shows up in `missing`, never silently promised:
const entered = await workbench.domains();
// [] = the minimal shell: nothing selected, so every domain probe is
// rejected locally with plugin-disabled before it reaches the wire.
const shell = createWorkbench({ plugins: [] });
// Subset = only those domains; unknown ids (including pre-Wave-4A
// fragment ids like plugin-git) throw instead of vanishing:
const custom = createWorkbench({ plugins: ["plugin-team", "plugin-files"] });
// Always await domains() before rendering or probing: it samples the
// target's real plugins.list (strict empty input — a relay instanceId
// travels as routing only) and resolves selected ∩ enabled per target.
// A directory sampled from machine A never authorizes a call to B.
const resolved = await custom.domains();
const list = document.querySelector("#domains");
for (const id of resolved.enabled) {
  const item = document.createElement("li");
  item.dataset.domain = id;
  item.textContent = id;
  list?.appendChild(item);
}
const filesOn = custom.isEnabled("plugin-files"); // after domains()
```

Browser selection is a local view choice only: it hides this consumer's
own surfaces and probes, and can never enable server capability — the
daemon's `officialPlugins` boot selection decides what actually runs,
and the workbench UI gates on the real `plugins.list` manifest.

The 11 domain ids are `plugin-files`, `plugin-terminal`, `plugin-desktop`,
`plugin-workspaces`, `plugin-remote`, `plugin-team`, `plugin-agent-net`,
`plugin-remote-control`, `plugin-usage`, `plugin-scheduler`, and
`plugin-bots`. The 33 pre-Wave-4A fragment ids no longer register; a
fragment that was disabled before the upgrade keeps its domain disabled
(`inheritedDisabled` on the manifest, with a one-line hint in the plugin
list) until the domain is enabled as a whole.

### Rolling back across the Wave 4A upgrade (A18)

Official enable/disable state lives in `builtin-plugins.json` inside
the configured plugin home: `<pluginHome>/builtin-plugins.json`. By
default that is `<xacpxHome>/plugins/builtin-plugins.json`, where
`<xacpxHome>` is the daemon state directory (`~/.xacpx` unless
configured otherwise); an embedder that sets
`marketPlugin.pluginHome` (or boots with `marketPlugin: false`, which
falls back to `<xacpxHome>/plugins`) uses that directory instead —
always resolve the active plugin home first and work there. Since
Wave 4A the file is v2
(`{ "version": 2, "disabled": [domainIds], "legacyDisabled"?: [fragmentIds] }`);
pre-Wave-4A builds wrote v1
(`{ "version": 1, "disabled": [fragmentIds] }`).

A pre-Wave-4A binary reads **only** version 1: started against a v2
file it sees an empty disable set and enables every official plugin.
Never start an older build against a v2 file.

Before upgrading, stop the daemon and keep a copy of the v1 file next
to it (e.g. `builtin-plugins.json.v1.bak`). That backup records the
*pre-upgrade* configuration only. If you changed any toggle after the
upgrade (the file is v2 now), restoring the backup would silently
revert those post-upgrade changes — including re-enabling a domain
you disabled after upgrading. So there are two distinct rollbacks;
pick deliberately:

**Default path — keep the current configuration.**

1. Stop the Wave 4A daemon.
2. Keep a copy of the current v2 file
   (`builtin-plugins.json.v2.bak`) before touching anything; you need
   it to roll forward again.
3. Project the file's *current effective* disable set down to v1: for
   each id in the v2 `disabled` list, write every pre-merge id in the
   mapping table below (a domain's historical same-name id plus its
   renamed fragments; see "same-id domains"), deduplicate, sort, and
   write `{ "version": 1, "disabled": [...ids] }` to
   `builtin-plugins.json`. `legacyDisabled` needs no separate step: it
   only mirrors disables already folded into `disabled`.
4. Start the older build and verify conservatively before trusting
   it: open the plugin list and confirm every domain you expect
   disabled shows disabled and every other official plugin shows
   enabled. If the list does not match the projection, stop the
   daemon, fix the file, and re-check — do not toggle plugins in the
   old build to compensate, or the two files will disagree about what
   you meant.

**Intentional path — restore the pre-upgrade configuration.** Only
when you mean to discard every post-upgrade toggle change (or when
you have verified the v1 backup and the current v2 effective set are
equivalent): stop the daemon, keep the v2 backup as above, restore
`builtin-plugins.json.v1.bak` over `builtin-plugins.json`, then run
the same conservative verification in step 4.

#### Projection mapping (domain → pre-merge v1 ids)

Each pre-Wave-4A id below maps to exactly one Wave 4A domain, so the
projection is complete and cannot overlap. The table is derived from
the pre-merge id sets (`LEGACY_OFFICIAL_PLUGIN_ALIASES` plus the ids
that kept their name); regenerate it from those two sources instead
of editing it by hand. Two rules matter:

- **Renamed fragments:** a domain that absorbed renamed fragments
  projects to *all* of them — `plugin-files`, for example, was the
  same-name `plugin-files` plus the renamed `plugin-attachments`,
  `plugin-files-explorer`, and `plugin-git`.
- **Same-id domains** (`plugin-remote-control`, `plugin-agent-net`,
  `plugin-usage` also absorbed renamed fragments; `plugin-scheduler`
  and `plugin-remote` are pure same-id) keep their own id in the
  projection: `plugin-remote-control` projects to `plugin-remote-control`
  alone, because the alias table only lists *renamed* fragments.

| Disabled domain (v2) | Pre-merge v1 ids to write |
| --- | --- |
| `plugin-files` | `plugin-files`, `plugin-attachments`, `plugin-files-explorer`, `plugin-git` |
| `plugin-terminal` | `plugin-terminal`, `plugin-terminal-session` |
| `plugin-desktop` | `plugin-desktop`, `plugin-desktop-stream` |
| `plugin-workspaces` | `plugin-workspaces`, `plugin-instance-admin`, `plugin-worktree` |
| `plugin-remote` | `plugin-remote` |
| `plugin-team` | `plugin-team`, `plugin-collab-bus`, `plugin-team-remote` |
| `plugin-agent-net` | `plugin-agent-net`, `plugin-seamless-switch` |
| `plugin-remote-control` | `plugin-remote-control` |
| `plugin-usage` | `plugin-usage`, `plugin-trace`, `plugin-run-receipts` |
| `plugin-scheduler` | `plugin-scheduler` |
| `plugin-bots` | `plugin-router`, `plugin-persona-bot`, `plugin-memory`, `plugin-group`, `plugin-topic`, `official-bot-capabilities`, `plugin-bot-lifecycle`, `plugin-group-orchestrator`, `plugin-topic-manager`, `plugin-native-sessions`, `plugin-agent-lifecycle` |

Worked examples:

- **Newly disabled domain with renamed fragments.** After the upgrade
  you disable `plugin-files` (v2 `disabled: ["plugin-files"]`).
  Projection: `plugin-files`, `plugin-attachments`,
  `plugin-files-explorer`, `plugin-git` — the old build then keeps
  the whole files surface off.
- **Newly disabled same-id domain.** After the upgrade you disable
  `plugin-remote-control` (v2 `disabled: ["plugin-remote-control"]`).
  Projection: `plugin-remote-control` alone — the alias table has no
  renamed fragments for it, so its own id is the entire projection.
- **Restore the pre-upgrade configuration.** Before the upgrade you
  had `plugin-git` disabled (v1 `disabled: ["plugin-git"]`); after
  the upgrade `plugin-files` shows inherited-disabled. To return to
  exactly the pre-upgrade state, restore the v1 backup — the old
  build keeps `plugin-git` disabled and everything else enabled,
  exactly as before. Any toggle you changed after upgrading is lost
  by this choice; that is the point of keeping the two paths distinct.

Rolling forward again is safe from either path: the Wave 4A reader
accepts a v1 file, folds each fragment disable into its domain, and
reports it as inherited until the domain is enabled as a whole —
nothing is silently re-enabled in either direction.
