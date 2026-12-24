# Custom Web Shell

Replace the whole xacpx workbench with your own frontend. Custom Web Root serves a static site from a local directory or, on Relay Hub, from an account-owned instance or uploaded bundle. It uses the same Threads, RPCs, realtime events, terminal streams, and desktop streams as the built-in workbench.

For an extension that stays inside the current workbench, use a plugin with [`ui.replaceApp(render)`](/plugins/development#web-workbench-extensions) instead.

## Two ways to take over the UI

| Path | Best for | Recovery |
|---|---|---|
| Plugin `ui.replaceApp(render)` | A plugin-owned page that participates in the existing plugin lifecycle | Disable the plugin, press `Esc`, or open `?safe=1` |
| Custom Web Root | A complete frontend with its own navigation, styling, and application lifecycle | `/?safe=1`, `/__rescue`, the 6-second boot guard, or `xacpx web reset` |

Custom Web Root is a static host. xacpx does not bundle your application. Ship plain HTML/ESM, or build React, Vue, Svelte, or another framework and place its output in the shell directory.

## Create, preview, and activate

The CLI works offline and does not require the Web UI or a running daemon.

```bash
# Create <coreHome>/web/my-shell
xacpx web scaffold my-shell

# Inspect active and preview state
xacpx web status

# Preview without activating
xacpx web preview <coreHome>/web/my-shell
# Open /__preview/

# Activate the directory
xacpx web use <coreHome>/web/my-shell

# Return to the built-in workbench without deleting your files
xacpx web use builtin
xacpx web reset
```

`scaffold` supports `--template minimal|blank`, `--activate`, and `--overwrite`. The default `minimal` template includes `index.html`, `app.js`, and `style.css`, and sets the new directory as the preview. Existing directories require explicit `--overwrite`.

| Path | Contents |
|---|---|
| `<coreHome>/web-shell.json` | `mode`, `activeDir`, `previewDir`, `updatedAt` |
| `<coreHome>/web/<name>` | Default scaffold and custom source directory |

An activated directory must contain `index.html`. Assets are realpathed under that root and limited to 16 MiB per file. Resetting clears the active and preview configuration but keeps the source directory.

## Static site behavior

- `index.html` is the entry point.
- Missing extensionless routes fall back to `index.html` for client-side routing.
- Missing files with an extension return `404`.
- `/assets/*` tries the custom tree first, then falls back to the built-in workbench asset.
- `/api/*`, `/ws/*`, `/desktop/*`, `/sdk/*`, `/__preview/*`, and `/__rescue/*` are platform routes and cannot be replaced.
- Custom assets use `Cache-Control: no-store`; built-in content-hashed assets may be cached immutably.

Framework output needs no special adapter:

```text
my-shell/
├── index.html
├── assets/
│   ├── app-<hash>.js
│   └── app-<hash>.css
└── favicon.svg
```

There is no server-side rendering, framework runtime, or application transpilation in the shell host.

## Browser SDK

`GET /sdk/xacpx-client.js` is a zero-dependency browser ESM module with no bare package imports.

```js
import { createXacpxClient } from "/sdk/xacpx-client.js";

const client = createXacpxClient({
  // baseUrl: "https://relay.example.com",
  // token: "<access-token>",
  // instanceId: "local",
  // autoReady: false,
});
```

| Method | Purpose |
|---|---|
| `config()` | Read and cache host mode, default instance, capabilities, and metadata. |
| `me()` / `login(token)` / `logout()` | Manage the host session. |
| `instances()` | List instances visible to the current account. |
| `rpc(name, input, { instanceId }?)` | Call local `/api/rpc` or Relay `/api/instances/:instanceId/rpc`. |
| `schema(instanceId?)` | Read RPC and realtime JSON Schema from `/api/rpc/schema`. |
| `on(type, listener)` | Subscribe to `/ws/rpc`; `*` receives every event. Returns an unsubscribe function. |
| `ready()` | Call the boot guard's `window.__xacpxWebReady` after the UI mounts. |
| `rescueUrl()` | Return `/?safe=1` under the current host or `baseUrl`. |
| `webShell` | Call local Web Shell RPCs or Relay account APIs. |
| `dispose()` | Close sockets, cancel reconnect timers, and remove listeners. |

Relay instance selection uses the explicit option, `input.instanceId`, `input.executionInstanceId`, the client option, `config.defaultInstanceId`, then the first online instance. WebSocket reconnect uses exponential backoff from 250 ms to 8 seconds.

`autoReady` defaults to false. Render a usable screen before calling `ready()`:

```html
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

  const { items } = await client.rpc("threads.list", {});
  markdown.content = items?.map((thread) => `- ${thread.title ?? thread.id}`).join("\n")
    || "No Threads yet.";
</script>
```

### Web Shell helpers

| Helper | Route or RPC |
|---|---|
| `status()` / `activate(dir)` / `preview(dir)` / `reset()` / `scaffold(input)` | `plugin.web_shell.*` |
| `relayStatus()` | `GET /api/account/web-shell` |
| `setRelayMode(payload)` | `PUT /api/account/web-shell` |
| `uploadRelayBundle(payload)` | `PUT /api/account/web-shell/bundle` |
| `resetRelay()` | `DELETE /api/account/web-shell` |

## Authentication and logout

- A local host with an access token serves the built-in login workbench to unauthenticated HTML navigations, not the custom shell. `/api/config` and `/api/login` stay platform routes; the custom shell loads after login.
- Relay keeps `/login`, `/invite`, and `/invite/*` on the built-in workbench. Logout deletes the session cookie and returns `Clear-Site-Data: "storage"` for the Relay origin.
- `Clear-Site-Data` is origin-wide. Use a dedicated xacpx origin; unrelated apps on the same origin would also lose browser storage. A custom shell on another origin must clear its own storage separately.

## Native Web Components

`GET /sdk/xacpx-elements.js` registers the elements below and re-exports `createXacpxClient`. Importing it repeatedly is safe.

| Element | Attributes | Behavior |
|---|---|---|
| `<xacpx-markdown>` | `content`, `streaming` | Markdown and Mermaid in an isolated shadow root. Also exposes `content` and `streaming` properties. |
| `<xacpx-terminal>` | `instance-id`, `thread-id`, `cols`, `rows`, `theme` | xterm stream with replay, sequence deduplication, resize, reconnect, and cleanup. |
| `<xacpx-desktop>` | `instance-id`, `view-only` | RFB/VNC desktop with password handling, reconnect, and cleanup. |

```html
<xacpx-markdown content="## Live Thread"></xacpx-markdown>
<xacpx-terminal instance-id="local" thread-id="<thread-id>" cols="100" rows="30"></xacpx-terminal>
<xacpx-desktop instance-id="local" view-only></xacpx-desktop>
```

The local instance id is `local`. Relay pages normally use an id from `client.instances()`. Removing a terminal or desktop element closes its stream.

## Discover RPCs and events

`GET /api/rpc/schema` returns RPC input/output schemas and realtime event schemas. Local hosts return the 59 core RPCs plus dynamic plugin RPCs. Relay returns the core schema without `instanceId`; pass `?instanceId=<id>` to include an online instance's plugin RPCs. Offline instances fall back to the core schema with `instanceOffline: true`.

```js
const schema = await client.schema("local");
const names = schema.rpcs?.map((rpc) => rpc.name) ?? [];
```

## Build with an Agent

The kernel exposes five MCP tools:

| Tool | Input | Purpose |
|---|---|---|
| `web_shell_docs` | `{}` | Read the SDK, preview, rescue, and Relay guide. |
| `web_shell_status` | `{}` | Read active, preview, and built-in state. |
| `web_shell_scaffold` | `{ name, template?, activate? }` | Create a zero-build shell under `<coreHome>/web`. |
| `web_shell_activate` | `{ dir }` | Activate a directory containing `index.html`. |
| `web_shell_reset` | `{}` | Return to the built-in shell without deleting source files. |

Recommended flow: read the docs, inspect status, scaffold, edit the generated files, verify `/__preview/`, then activate. There is no `web_shell_preview` MCP tool. The scaffold sets a preview automatically; for another directory, call `plugin.web_shell.preview` with `{ dir }`.

## Relay Hub account isolation

Relay can replace the workbench for one authenticated account without affecting any other account.

| `mode` | Source |
|---|---|
| `builtin` | Packaged built-in workbench |
| `instance` | Custom Web Root on an instance owned by the current account |
| `bundle` | Static bundle uploaded to the hub for the current account |

Preview uses `previewMode: none | instance | bundle` and `previewInstanceId`.

| API | Purpose |
|---|---|
| `GET /api/account/web-shell` | Read mode, instance, preview, bundle counts/bytes, and update time. |
| `PUT /api/account/web-shell` | Update `mode`, `instanceId`, `previewMode`, or `previewInstanceId`. |
| `PUT /api/account/web-shell/bundle` | Replace an `active` or `preview` bundle. |
| `DELETE /api/account/web-shell` | Reset to `builtin` and remove uploaded bundles. |

All APIs derive `account.id` from the session cookie. Instance ids are rechecked for ownership, bundle directories are keyed by account id, and responses use `Cache-Control: private, no-store` with `Vary: Cookie`.

Bundles must contain `index.html`, contain at most 200 files, and decode to at most 16 MiB. Paths must be relative and cannot contain empty, `.` or `..` segments, backslashes, drive prefixes, or NUL. The JSON body limit is 24 MiB for base64 expansion.

Isolation boundaries:

- `/sdk/*` always comes from the built-in package.
- `/login`, `/invite`, `/invite/*`, and `/__rescue` always serve the built-in workbench.
- `/api/*`, `/ws/*`, and `/desktop/*` are never custom.
- Unauthenticated requests receive the built-in workbench.
- Offline or unavailable instance HTML navigations redirect to `/?safe=1&webShellRollback=1&reason=instance-offline` or `instance-unavailable`.
- Missing instance assets fall back to built-in assets where possible.
- Relay preview rewrites page assets under `/__preview/`; rescue rewrites them under `/__rescue/`.

## Zero-lockout recovery

| Layer | Trigger | Result |
|---|---|---|
| Explicit rescue | `/?safe=1` or `/__rescue` | Built-in workbench, custom HTML and assets bypassed |
| Boot heartbeat | Startup error, unhandled rejection, or no `client.ready()` within 6 seconds | Redirect to `/?safe=1&webShellRollback=1&reason=...` |
| Offline CLI | `xacpx web reset` or `xacpx web use builtin` | Restore `mode: builtin` directly from disk |

The built-in rollback banner can restore the built-in Web Shell permanently or ask the Agent to diagnose and fix the custom frontend.

## Operational checklist

- Keep a `/?safe=1` link in the custom page.
- Render a usable screen before `client.ready()`.
- Preview before activating.
- Use root-relative or relative asset URLs.
- Do not replace platform routes.
- Verify Relay instance ownership and availability.
- Back up shell source separately from xacpx state.
- Use the CLI reset path before editing state files by hand.

## Assembling an official workbench (Wave 4A)

The official preset is 11 capability domains (`officialWorkbenchPreset`): `plugin-files`, `plugin-terminal`, `plugin-desktop`, `plugin-workspaces`, `plugin-remote`, `plugin-team`, `plugin-agent-net`, `plugin-remote-control`, `plugin-usage`, `plugin-scheduler`, and `plugin-bots`. Boot exactly the domains you want with `bootXacpxKernel({ officialPlugins })` on the daemon. In the browser, `createWorkbench({ plugins })` comes from the served SDK module at `/sdk/xacpx-client.js` (the `@ganglion/xacpx-web` package exports only `.`, so there is no subpath import): omitted means the full preset, `[]` means the minimal kernel shell, a subset selects only those domains locally, and unknown ids throw instead of vanishing. The browser selection only gates the consumer's own view and probes (via `domains()` / `isEnabled()`). A custom shell should `await custom.domains()` and render the resolved `enabled` set; sampling sends the strict empty `plugins.list` input with the instance as routing only, and each target machine is gated against its own directory. It never enables server capability — the daemon boot selection decides what runs. The 33 pre-Wave-4A fragment ids no longer register; a fragment disabled before the upgrade keeps its domain disabled (`inheritedDisabled`) until the domain is enabled as a whole. Full examples live in the source doc (`docs/custom-web-shell.md`).

## Rolling back across the Wave 4A upgrade (A18)

Enable/disable state is `builtin-plugins.json` in the configured plugin home (default `<xacpxHome>/plugins/`, or `marketPlugin.pluginHome` when set). Wave 4A writes v2 (domain ids); older builds wrote v1 (fragment ids) and read only v1 — starting an older build against a v2 file enables every official plugin, so never do that. Keep a v1 backup before upgrading. To roll back while preserving your current configuration (the default), stop the daemon, keep a copy of the v2 file, and project its current effective disables into a v1 file: each disabled domain maps to its historical same-name id plus its renamed fragments (`plugin-files` → `plugin-files`, `plugin-attachments`, `plugin-files-explorer`, `plugin-git`; pure same-id domains such as `plugin-remote-control` and `plugin-scheduler` map to themselves alone). Restoring the pre-upgrade v1 backup is a separate, intentional path that discards post-upgrade toggle changes. Either way, verify conservatively in the plugin list after starting the older build before trusting it. The full mapping table and worked examples are in the source doc.
