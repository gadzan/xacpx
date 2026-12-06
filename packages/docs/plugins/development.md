# Plugin Development

## Overview

xacpx has two extension surfaces:

- **Channel plugins** are npm packages that connect a messaging platform. A channel plugin exports an `XacpxPlugin` object (the legacy name `WeacpxPlugin` also works) declaring one or more `ChannelPluginDefinition` entries. When the daemon starts, it reads `plugins[]` from `~/.xacpx/config.json`, dynamically imports each enabled package from `~/.xacpx/plugins/node_modules/<plugin-name>`, and registers its channel factories and CLI providers.
- **Kernel blocks** are Cordis components registered through `BootXacpxKernelOptions.plugins`. They add RPCs, slash commands, MCP tools, services, routing hooks, or channel registrations. Their lifecycle belongs to the kernel, and the Web workbench can enable, disable, and configure them at runtime. A block may also ship a browser module that extends the workbench UI.

This reference covers the channel package contract and the kernel block contract. The repo-level source of truth is `docs/plugin-development.md`.

## Kernel blocks

The kernel is a Cordis service graph. A block's constructor receives the context and optional config; `static inject` names the services it needs. Everything registered through `ctx` belongs to that component's fiber and is disposed when the block is disabled or unloaded.

```ts
import {
  Context,
  Service,
  defineRpc,
  s,
  type KernelPluginDefinition,
} from "xacpx/plugin-api";

class HelloBlock extends Service {
  static inject = ["rpc", "commands", "mcp"] as const;

  constructor(ctx: Context, private readonly config: { greeting?: string } = {}) {
    super(ctx, "hello");

    ctx.rpc.register(
      defineRpc(
        "plugin.hello.echo",
        "hello",
        s.object({ text: s.string().max(2_000) }),
        s.object({ text: s.string(), greeting: s.string() }),
      ),
      ({ text }) => ({ text, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.commands.register(
      { name: "/hello", description: "Say hello through the kernel block" },
      () => `${this.config.greeting ?? "hello"} from xacpx`,
    );

    ctx.mcp.registerTool(
      {
        name: "hello_echo",
        description: "Echo text back with a greeting",
        inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      },
      (input) => ({ input, greeting: this.config.greeting ?? "hello" }),
    );

    ctx.on("thread/turn.before", (event) => {
      // Observe or annotate an accepted Turn before routing.
      void event.threadId;
    });

    ctx.on("thread/route", (event) => {
      if (event.target?.agent !== "hello") return;
      return { agent: "codex" };
    }, { prepend: true });
  }
}

export const helloPlugin: KernelPluginDefinition = {
  id: "hello",
  name: "Hello block",
  version: "1.0.0",
  component: HelloBlock,
};
```

`thread/route` uses `ctx.bail`: the first non-`undefined` decision wins, and `DefaultRouterPlugin` is mounted before third-party blocks. Register a routing hook with `{ prepend: true }` to decide before the default router; return `undefined` to fall through. A decision selects members only (`memberIds` or `agent`); model, effort, and machine stay on the Thread switch target.

Register the definition when booting the kernel (in-tree, or by an embedder that vendors the kernel):
```ts
import { bootXacpxKernel } from "./kernel/bootstrap.js";
import { helloPlugin } from "./my-block.js";

const kernel = await bootXacpxKernel({ plugins: [helloPlugin] });
```

What this gives you:

- `plugin.hello.echo` is callable through `POST /api/rpc`, `POST /api/instances/:id/rpc`, and the Web client.
- `/hello` appears in `/help` and every channel's command hints.
- `hello_echo` appears in `plugin.mcp.list` for agents using the xacpx MCP server.
- Disabling the block through `plugins.set` or the Web `PluginsPanel` disposes its RPC, command, tool, and listeners in one effect.
- Config passed on enable reaches the component constructor.

> Kernel blocks can be registered in-tree, by an embedder, or installed through the Plugin Center from npm or a local directory. `plugins.list` / `plugins.set` operate on the host registry; the kernel does not scan `config.json` for block definitions.

> **Rename note (0.8.0):** imports come from `xacpx/plugin-api`. Prefer `XacpxPlugin` / `minXacpxVersion` / `compatibleXacpxVersions`; the legacy names remain recognized for published plugins.

## Plugin storage

Each plugin owns `<coreHome>/plugin-data/<pluginId>/` and accesses it through `ctx.storage`. The host closes every SQLite/KV handle on disable, reload, replacement, unload, or kernel stop, while keeping persistent data on disk.

| API | Purpose |
|---|---|
| `pluginId`, `dataDir`, `ephemeral` | Identify the plugin root and test mode. |
| `openSqlite(name = "plugin")` | Open `<name>.sqlite` with `node:sqlite` or `bun:sqlite`, WAL, and a 5-second busy timeout. Names match `^[a-z0-9][a-z0-9_-]{0,47}$`. |
| `kv` | JSON KV in `_kv.sqlite`: `get`, `set`, `delete`, `list(prefix?)`, `clear`. |
| `readJson` / `writeJson` | Read JSON or atomically replace a JSON file. |
| `readFile` / `writeFile` / `remove` | Confined binary/text file helpers. |
| `resolve(relativePath)` | Resolve inside the plugin root; rejects absolute paths, backslashes, dot segments, and symlink escapes. |

```ts
const db = ctx.storage.openSqlite("notes");
db.exec("CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, body TEXT NOT NULL)");
ctx.storage.kv.set("last-open", Date.now());
await ctx.storage.writeJson("meta.json", { version: 1 });
```

SQLite and KV are separate databases; do not attempt cross-database transactions with the core database. In-memory kernels use ephemeral storage.

```bash
xacpx plugin data <id>
xacpx plugin remove <id> --purge-data
```

Uninstall keeps data by default. `--purge` removes local plugin source; `--purge-data` removes runtime data.

## Official Bot Lego plugins

Five official plugins are ordinary Plugin Host entries and are enabled by default:

| Id | Responsibility |
|---|---|
| `plugin-router` | Default routing provider at fallback priority `-1000`; disabling it keeps Core's neutral member fallback. |
| `plugin-persona-bot` | Persona presets, Direct Thread creation, and bounded persona injection. |
| `plugin-memory` | Bounded memory snapshots, status, and monotonic per-member cursors after completed attempts. |
| `plugin-group` | Group templates and group creation with members, roles, and policy. |
| `plugin-topic` | Topic creation from a parent Thread with member inheritance and optional handoff. |

The kernel exposes three ports:

- `ctx.threads.routing`: snapshots plus `register(handler, { priority?, pluginId? })`. Descending priority, then plugin id and registration order; first `select`/`reject` wins, `pass` falls through. Providers run before Core's fallback and `plugin-router` sits below it.
- `ctx.threads.creation`: `createBundle(input)` atomically creates the Thread, workspace, members, and initial event.
- `ctx.threads.memory`: `snapshot(scope, limit)` and monotonic CAS `advance({ scope, expectedCursor, throughSeq })`; only completed attempts may commit.

Disable an official plugin to remove its behavior. Replace routing with a higher-priority provider and dispose it with the plugin fiber:

```ts
const off = ctx.threads.routing.register(
  (snapshot) => snapshot.candidates.length
    ? { kind: "select", memberIds: [snapshot.candidates[0].memberId] }
    : { kind: "pass" },
  { priority: 100, pluginId: "my-router" },
);
ctx.effect(() => off, "my-router");
```

`creation` and `memory` are direct service ports, not priority queues. Call them to reuse Core semantics; to replace official behavior, disable the corresponding official plugin and implement the policy in a custom block.

## Local plugin packages and the market

A local plugin is a directory with `xacpx-plugin.json` at its root. Plugin Center, the `plugin.market.*` RPCs and the Agent authoring tools all use this one contract.

```json
{
  "id": "pomodoro",
  "name": "Pomodoro",
  "version": "0.1.0",
  "description": "A focus timer in the top bar",
  "server": "server.mjs",
  "web": "web.js",
  "style": "style.css",
  "configSchema": { "type": "object", "properties": {} }
}
```

| Field | Required | Contract |
|---|---|---|
| `id` | Yes | Matches `^[a-z0-9][a-z0-9-]{0,47}$` and keys the registry. |
| `name`, `version` | Yes | Non-empty display name and version. |
| `description` | No | Short catalog text. |
| `server` | No | Relative path to the Cordis component. Without it, an npm package resolves its own entry. |
| `web` | No | Relative ESM path loaded by the workbench extension host. |
| `style` | No | Optional stylesheet loaded with the Web module. |
| `configSchema` | No | JSON Schema rendered by Plugin Center. |

`server`, `web` and `style` must be relative paths without dot segments, backslashes or absolute paths. Install validates the manifest, realpaths the plugin root and rejects absolute or dot-segment manifest paths. The Agent install tool also realpaths every declared target and rejects symlinks that resolve outside the root.

Installed records live in `<xacpxHome>/plugins/registry.json` (`schemaVersion: 1`, keyed by plugin id). The CLI and Plugin Center read the same records, so `xacpx plugin list`, `disable` and `remove` work when the Web UI is broken or the daemon is stopped.

### Market RPCs

All four accept an optional `instanceId` and return the installed plugin shape: `id`, `name`, `version`, `enabled`, `hasServer`, `hasWebUi`, `webAssetUrl`, `styleAssetUrl`, `webRevision`, `configSchema`, `loadError`.

| RPC | Input | Result |
|---|---|---|
| `plugin.market.catalog` | `{ instanceId? }` | `{ plugins: [...] }` with installed and official entries. |
| `plugin.market.install` | `{ kind: "npm", spec, enable? }` or `{ kind: "local", path, enable? }`; nested `source` is also accepted | `{ plugin }`. Validates, installs, mounts and publishes `plugin.changed`. |
| `plugin.market.reload` | `{ pluginId }` | `{ plugin }`. Re-reads the manifest, imports a new revision, remounts and increments `webRevision`. |
| `plugin.market.uninstall` | `{ pluginId, purgeFiles? }` | `{ pluginId, uninstalled: true }`. Unregisters, removes an npm package, and deletes local source only with `purgeFiles`. |

A failed install restores the previous registry record and component. A failed reload records `loadError` and keeps the last revision. Local uninstall refuses to delete the plugin home itself.

### Web asset hosting

Only the public Web surface is served, with traversal checks and a 16 MB limit. Supported extensions are `.js`, `.mjs`, `.css`, `.html`, `.json`, `.svg`, images, fonts and source maps.

| Surface | Route |
|---|---|
| Local workbench | `GET /api/plugins/:pluginId/web/*?v=<webRevision>` |
| Relay remote workbench | `GET /api/instances/:instanceId/plugins/:pluginId/web/*?v=<webRevision>` |

The local route is registered by the Web channel and resolves through the kernel RPC gateway. Relay rewrites catalog, install and reload asset URLs to the instance-scoped route, then forwards the request to the owning instance. Paths are decoded, rejected when absolute or containing dot segments or backslashes, realpathed under the plugin root, and limited to the Web entry directory or the declared `style` file.

### Agent authoring tools

The workbench's **Create a plugin with Agent** action opens a guided Thread with six MCP tools.

| Tool | Purpose |
|---|---|
| `plugin_sdk_docs` | Return the concise manifest, Web SDK, 20-slot and server examples. |
| `plugin_scaffold` | Write a template. Defaults: `includeWeb: true`, `includeServer: true`, `includeStyle: false`. Without `targetDir`, writes to `<xacpxHome>/plugins/local/<id>`. |
| `plugin_install_local` | Validate a local directory and hot-install it. `enable` defaults to true. |
| `plugin_reload` | Re-import an installed plugin and bump its Web revision. |
| `plugin_uninstall` | Uninstall a plugin; `purgeFiles` optionally removes local source. |
| `plugin_list` | Return installed and official catalog entries. |

`plugin_install_local` accepts a directory, not a file. It realpaths the root, requires the manifest, validates `id`, `name`, `version` and every declared path, then realpaths each `server`, `web` and `style` target. A symlink that resolves outside the root, a missing file, a directory used as a file, or an absolute / dot-segment path fails with `plugin-file-outside-root`, `missing-plugin-file` or `invalid-plugin-file` before the market is called.

## Web workbench extensions

A plugin can ship a browser module next to its kernel block. The workbench imports `webAssetUrl + "?v=" + webRevision`, loads optional `styleAssetUrl`, and calls `activate(ui)`. Disabling, reloading, or uninstalling the plugin removes every frontend registration and style.

```ts
export function activate(ui) {
  ui.slot("topbar.right", (el) => { el.textContent = "My plugin"; });
  ui.override("pane.empty", (el) => { el.textContent = "Plugin-owned empty state"; });
  ui.messageRenderer("message", (el, ctx) => { el.textContent = ctx.event?.payload?.text ?? ""; });
  ui.style(":root { --my-plugin-accent: #6d5dfc; }");
  ui.registerView("board", { title: "Board", render: (el) => { el.textContent = "Board"; } });
}
```

| SDK | Purpose |
|---|---|
| `slot` / `override` | Append to or replace a named region; returns cleanup from the renderer. |
| `messageRenderer` | Own a message/event kind. |
| `style` | Inject plugin-scoped CSS. |
| `registerView` / `openDrawer` | Add a full view or right drawer. |
| `toast` / `rpc` / `on` | Feedback, RPC access, and workbench events. |
| `getState` / `effect` | Read workbench state and register cleanup. |
| `replaceApp` | Take over the whole workbench. The renderer may be async and return cleanup; the last activation wins. |
| `registerThreadKind` | Register or override a Thread kind adapter and creation entry; returns an idempotent unregister function. |

The 20 slots are:

- Top bar: `topbar.left`, `topbar.center`, `topbar.right`
- Sidebar: `sidebar.top`, `sidebar.sections`, `sidebar.bottom`, `sidebar.thread-actions`
- Pane: `pane.header.actions`, `pane.banner`, `pane.empty`
- Timeline: `timeline.before`, `timeline.message-actions`, `timeline.after`
- Composer: `composer.above`, `composer.toolbar`, `composer.below`
- Whole surfaces: `drawer.right`, `panel.bottom`, `modal.overlay`, `workbench.view`

Every activation and render is isolated. A broken renderer shows an inline error card with **Disable plugin** and **Ask Agent to fix**; the repair action opens a Direct Thread with the stack. If activation is broken, open `?safe=1` or `/__rescue` to skip all plugin scripts/styles and recover from the Plugin Center or CLI:

```bash
xacpx plugin disable <id>
xacpx plugin remove <id>
```

The Plugin Center's **Installed** tab handles enable/disable, reload, JSON Schema config, `loadError`, Web UI badges, and uninstall. **Marketplace** installs npm specs; **Local private** installs a directory or starts **Create a plugin with Agent**, which guides the Agent through `plugin_sdk_docs` → `plugin_scaffold` → code → `plugin_install_local`. When the host advertises the capability, **Web Shell** manages a local Custom Web Root or Relay account shell.

For whole-page takeover, call `ui.replaceApp(render)`. The host renders at full viewport size, restores the official shell when the plugin is disabled or unloaded, and rolls back with a failure card if a synchronous or asynchronous renderer throws. A low-profile `xacpx` control and `Esc` return to the official workbench or Plugin Center. Safe mode skips the plugin module.

```ts
export function activate(ui) {
  ui.replaceApp(async (el) => {
    el.innerHTML = "<main><h1>Plugin-owned workbench</h1></main>";
    const timer = setInterval(() => ui.toast("still alive"), 30_000);
    return () => clearInterval(timer);
  });
}
```

Use [Custom Web Shell](/plugins/custom-web-shell) when the frontend should own the document before plugin modules load.

## Dynamic Thread kinds

`ui.registerThreadKind(registration)` contributes an adapter without `kind`, plus `create?: { label } | false` and an optional priority. Built-in adapters use priority `0` and owner `builtin`; Web plugin contributions default to priority `10`. Higher priority wins, equal priority uses lexicographic plugin id, then the latest same-owner contribution.

```ts
ui.registerThreadKind({
  kind: "direct",
  adapter: {
    fallbackTitle: "Bot",
    capabilities: {
      participants: false, policies: false, switchTarget: true, fork: true,
      worktree: false, mentions: false, roundtable: false, stopAll: false,
      persona: true, topicDrawer: false,
    },
    composer: { placeholder: "Message this bot…", showAttachments: true, showMentions: false },
    header: {
      showExecutionMachine: true, showParticipants: false, showPersona: true,
      showTopicDrawer: false, showStopAll: false,
    },
  },
  create: { label: "New bot" },
  priority: 20,
});
```

`create: false` hides a creation entry. Omitting `create` inherits the next lower provider's decision, so an adapter-only override keeps the built-in menu item. Disable, reload, and unload remove the contribution automatically; an open Thread falls back to the next provider, built-in, or generic adapter without being reselected.

The generic adapter keeps title, timeline/history, Composer send/cancel, target switching, and fork. It disables `participants`, `policies`, `mentions`, `roundtable`, `worktree`, `persona`, `topicDrawer`, and `stopAll`. Safe mode (`?safe=1` or `/__rescue`) ignores plugin overrides. Components can read the injected host's `kindRegistry`, `adapterFor(kind)`, and `creatableKinds`.

## Package shape

Recommended directory layout:

```
my-channel/
├── package.json           # name, peerDependencies: { xacpx: ">=0.24.10-beta.18" }
├── tsconfig.json
├── README.md
├── src/
│   ├── index.ts           # default export XacpxPlugin
│   ├── channel.ts         # implements MessageChannelRuntime
│   ├── cli-provider.ts    # implements ChannelCliProvider (optional but strongly recommended)
│   ├── config.ts          # parse / validate options
│   └── ...                # gateway, signing, message codec, etc.
└── dist/                  # published build artifacts (src is not published)
    ├── index.js
    └── index.d.ts
```

Key `package.json` fields:

```jsonc
{
  "name": "@scope/xacpx-channel-my",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": { "types": "./dist/index.d.ts", "default": "./dist/index.js" }
  },
  "files": ["dist", "README.md"],
  "peerDependencies": { "xacpx": ">=0.24.10-beta.18" },
  "peerDependenciesMeta": { "xacpx": { "optional": true } }
}
```

Declare `xacpx` as an `optional` peer: install a copy locally during development, and the xacpx runtime provides it at run time. All imports **must** come from `xacpx/plugin-api` — never from `xacpx/dist/*` or `xacpx/src/*` (those are internal, not part of the stable API surface).

## Plugin manifest and exports

### `XacpxPlugin` / `WeacpxPlugin`

```ts
import type { XacpxPlugin } from "xacpx/plugin-api";
import {
  WEACPX_PLUGIN_API_VERSION,
  WEACPX_PLUGIN_MIN_CORE_VERSION,
} from "xacpx/plugin-api";

// New name (preferred):
const plugin: XacpxPlugin = {
  apiVersion: XACPX_PLUGIN_API_VERSION,            // currently fixed at 1
  minXacpxVersion: XACPX_PLUGIN_MIN_CORE_VERSION,  // e.g. "0.5.0"
  channels: [/* ... */],
};

export default plugin;
```

| Field | Required | Description |
| --- | --- | --- |
| `apiVersion` | Yes | Must be the literal `1`. xacpx will increment this for future breaking changes. `WEACPX_PLUGIN_API_SUPPORTED_VERSIONS` lists versions the current xacpx accepts. |
| `name` | No | If set, must equal the npm package name (including scope); otherwise startup validation rejects it. |
| `minXacpxVersion` | Recommended | Minimum xacpx core version this plugin requires (e.g. `"0.5.0"`). When the installed xacpx is older, loading fails with an `upgrade xacpx` message. First-party plugins must set this; third-party plugins are strongly encouraged to. |
| `compatibleXacpxVersions` | No | Explicit version range (`x.y.z` / `>=x.y.z` / `^x.y.z`). When declared alongside `minXacpxVersion`, both constraints must be satisfied. |
| `channels` | No | List of channel definitions. May be empty (reserved for future non-channel extension points). |

Constraints:

- Must use a **default export** (`export default plugin`). Named exports are ignored.
- The module is imported once per daemon process; avoid top-level side effects (timers, global listeners, etc.).

### Compatibility errors

| Error keyword | Meaning | User action |
| --- | --- | --- |
| `requires xacpx >=X.Y.Z; ... upgrade xacpx` | Plugin is newer than the installed xacpx | Upgrade `xacpx` to ≥ that version, or install a plugin version compatible with the current xacpx |
| `apiVersion N; supported: ...; install a compatible plugin` | Plugin uses an API version xacpx doesn't recognize | Upgrade or downgrade the **plugin** to a version compatible with the installed xacpx |
| `invalid plugin metadata` | `minXacpxVersion` / `compatibleXacpxVersions` field is malformed | Contact the plugin author or check the published metadata |

`xacpx plugin doctor` prints these as `ERROR <plugin>: ...` lines — suitable for CI or pre-publish preflight.

### `ChannelPluginDefinition`

```ts
export interface ChannelPluginDefinition {
  type: string;
  factory: ChannelFactory;
  cliProvider?: ChannelCliProvider;
  retireChannel?: (ctx: ChannelRetireContext) => Promise<void>;
}
```

| Field | Required | Description |
| --- | --- | --- |
| `type` | Yes | Channel type string, e.g. `"feishu"`, `"yuanbao"`. Must be globally unique within the process. |
| `factory` | Yes | Factory function; called during daemon startup to instantiate `MessageChannelRuntime`. |
| `cliProvider` | No | Parsing and prompt logic for `xacpx channel add <type>`. Without it, users must manually edit `~/.xacpx/config.json`. Strongly recommended. |
| `retireChannel` | No | CLI lifecycle hook for `xacpx channel disable` / `xacpx channel rm`. Core dispatches by channel type after configured plugins load; it does not import the plugin package. Use for one-shot resource cleanup. |

`type` constraints: non-empty, no `:` character (the chatKey uses `:` as a separator), cannot conflict with an already-registered type (core registers no channel type by default).

## Channel lifecycle

### `ChannelFactory`

```ts
export type ChannelFactory = (
  options: Record<string, unknown> | undefined,
  deps?: CreateChannelDeps,
) => MessageChannelRuntime;

export interface CreateChannelDeps {
  mediaStore?: RuntimeMediaStore;
  allowedMediaRoots?: string[];
}
```

| Parameter | Description |
| --- | --- |
| `options` | The `channels[].options` object from config — typed as `Record<string, unknown>`, not pre-validated. Parse and validate inside the factory. |
| `deps.mediaStore` | xacpx-provided temporary media storage utility. Use when handling image or file attachments. |
| `deps.allowedMediaRoots` | Set of registered workspace `cwd` paths. Determines which directories may be used as sources for outbound file attachments from agent output. |

**Only parse arguments and initialize state in the factory** — do not open network connections or read external tokens. Reserve all side effects for `start()`. This allows `doctor` and `dry-run` to safely import the plugin.

Example:

```ts
factory: (options) => new MyChannel(options)

class MyChannel implements MessageChannelRuntime {
  private readonly config: MyConfig;
  constructor(options: Record<string, unknown> | undefined) {
    this.config = parseMyConfig(options); // throw on invalid config
  }
  // ...
}
```

### `MessageChannelRuntime`

```ts
export type ChannelStopReason = "shutdown" | "disabled" | "removed" | "logout";

export interface MessageChannelRuntime {
  id: string;

  isLoggedIn(): boolean;
  login(): Promise<string>;
  logout(): void | Promise<void>;

  start(input: ChannelStartInput): Promise<void>;

  stop?(reason?: ChannelStopReason): void | Promise<void>;

  createConsumerLock?(options?: ConsumerLockOptions): ConsumerLock;
  configureOrchestration?(callbacks: OrchestrationDeliveryCallbacks): void;

  notifyTaskCompletion(task: OrchestrationTaskRecord): Promise<void>;
  notifyTaskProgress(task: OrchestrationTaskRecord, text: string): Promise<void>;
  sendCoordinatorMessage(input: CoordinatorMessageInput): Promise<void>;
  sendScheduledMessage?(input: ScheduledChannelMessageInput): Promise<void>;
  requestPermission?(request: ChannelPermissionRequest): Promise<ChannelPermissionDecision>;
  requestElicitation?(request: ChannelElicitationRequest): Promise<ChannelElicitationDecision>;
}
```

**`id`** — Unique instance identifier. xacpx currently requires `id === type`, so write `readonly id = "<type>"`. Used in log context.

**`isLoggedIn()`** — Synchronous, pure. Returns whether usable credentials are present. Called once before startup to decide whether `login()` is needed.

**`login()`** — Non-interactive channels (OAuth, appKey/appSecret) typically return a status string:

```ts
async login(): Promise<string> {
  if (this.isLoggedIn()) return "credentials configured";
  throw new Error("Provide options.appKey and options.appSecret in channels[].options");
}
```

Interactive channels (WeChat QR scan) block here until login completes. If your channel never needs interactive login, set `cliProvider.supportsLogin` to `false`.

**`logout()`** — **Destructive credential removal.** It is reached only through an explicit channel removal (`xacpx channel rm <type>`) — never as part of a normal shutdown or a re-login. Signature: `logout(): void | Promise<void>`. Because it wipes stored credentials, the user must re-run `login()` / `xacpx channel add <type>` to reconnect, so never call it from your own teardown paths.

**`start(input)`** — The entry point for the channel to begin receiving messages. See [Inbound messages](#inbound-messages) below.

**`stop?(reason?)`** — Optional. The **non-destructive** shutdown hook: release runtime resources (close sockets, cancel timers, drop in-memory sessions) without touching stored credentials. The daemon's `stopAll` prefers `stop()` and falls back to `logout()` only for channels published before `stop()` existed (whose `logout()` was a benign client stop). `reason` is `"shutdown"` (signal or startup-error cleanup), `"disabled"` / `"removed"` (CLI change) or `"logout"` (explicit logout command). Implement it — new channels should never rely on the `logout()` fallback.

**`createConsumerLock?(options?)`** — Optional. Implement if your channel needs **process-level mutual exclusion** (e.g., a single WeChat account that can only be connected from one xacpx process at a time). See `ConsumerLock` below.

**`configureOrchestration?(callbacks)`**, **`notifyTaskCompletion(task)`**, **`notifyTaskProgress(task, text)`**, **`sendCoordinatorMessage(input)`** — **Legacy.** The Cordis kernel does not construct an orchestration service or call these methods. Scheduled and grouped work runs through Threads, and the workbench reads the timeline directly. Implement `notifyTaskCompletion` / `notifyTaskProgress` as no-ops and omit `configureOrchestration` in new plugins; keep the signatures only when an existing plugin must still compile.

**`sendScheduledMessage?(input)`** — **Legacy.** The scheduler writes Turns into the Thread timeline instead of delivering outside the normal channel reply path. Keep it only for published plugins that already implement it.

**`requestPermission?(request)`** — Optional. Interactive permission UI (plan approval). Absent means interactive permission is unavailable for this channel and the broker fails closed. Implementations MUST verify the responder equals `request.requester.senderId` and MUST settle exactly once (first terminal decision wins).

**`requestElicitation?(request)`** — Optional. Interactive ACP form Elicitation UI. Absent means Elicitation is unavailable for this channel and the broker fails closed. Render only for `request.requester.senderId` and return the platform-authenticated responder id (never a self-reported one); display `request.agent.name` and never substitute agent-controlled `message`/`title`/`description` text for identity; present `request.message`; expose separate Decline and Cancel controls; let the user review and modify responses before Accept; keep pending form state in server-side memory only (never encode answer values into control ids/URLs, never persist answers); settle exactly once — every member of `ChannelElicitationDecision` is a user action and requires an authenticated `responderId`, there is no responder-free variant. External cancellation (timeout, turn disposal, agent `$/cancel_request`, shutdown) is not a user decision: withdraw your UI immediately, stop collecting input, and reject/throw (or never settle) — core owns that terminal cancellation and settles it as `cancel` itself.

## Inbound messages

### `ChannelStartInput`

```ts
export interface ChannelStartInput {
  agent: ChatAgent;
  abortSignal: AbortSignal;
  quota?: OutboundQuota;
  logger: AppLogger;
  perfTracer?: PerfTracer;
  commandHints?: CommandHint[];
  coreVersion?: string;
  locale?: Locale;
  rpcGateway?: RpcGatewayPort;
  remoteAgentHost?: RemoteAgentHost;
  remoteAgentTransportReady?: (input: { transport: RemoteSessionTransport; instanceId?: string }) => void;
}
```

| Field | Purpose |
| --- | --- |
| `agent` | Command/Thread entry point (`ChatAgent`). Call `await agent.chat(request)` and reply through the returned response or `request.reply`. |
| `abortSignal` | Daemon shutdown signal. Stop all long connections and timers on `aborted`. |
| `quota?` | Optional channel-owned outbound budget. |
| `logger` | Structured logger. |
| `perfTracer?` | Performance tracing; attach the `PerfSpan` to `ChatRequest.perfSpan`. |
| `rpcGateway?` | Kernel RPC gateway. Forward `POST /api/rpc` and `WS /ws/rpc` here; do not build a second API surface. |
| `remoteAgentHost?` | Present when this instance may execute work for a paired machine. |
| `remoteAgentTransportReady?` | Callback for a channel establishing the connector transport; the kernel binds it to the remote Agent host and instance id. |
| `commandHints?` | Built-in command catalog for input-box hints. |
| `coreVersion?` | xacpx core version string. |
| `locale?` | Active runtime language (`"en"` \| `"zh"`). |

A structured channel binds `(channelId, accountId, chatKey)` to a Thread through the kernel `ChannelBridge`. Inbound text goes through the kernel command registry and `turns.send`; outbound envelopes carry a `threadId`. The channel does not keep Session aliases or a second conversation store.

Calling the agent:

```ts
const response = await input.agent.chat({
  accountId,                       // this channel's account id
  conversationId: chatKey,         // the `<type>:<...>` chatKey you built for this inbound message
  text,
  ...(replyContextToken ? { replyContextToken } : {}),
  ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  metadata: { channel: "<type>", chatType: "group", origin: "human" as const },
  reply: async (segment) => { await this.sendText(chatKey, segment); },  // streaming segments
});

if (response.text) await this.sendText(chatKey, response.text);          // final reply
```

`ChatRequest` / `ChatResponse` are exported from `xacpx/plugin-api`. `reply` streams mid-turn segments; when it is used, `response.text` is the final message. The full `ChatRequest` also carries `media`, `humanStopSignal`, the `onToolEvent` / `onThought` / `onPlan` / `onUsage` / `onCommands` side-channels, `perfSpan`, and routing metadata (`channelMessageId`, `authenticatedHuman`, `senderId`, `isOwner`, `boundSessionAlias`, …). See `packages/channel-weixin/src/weixin/messaging/handle-weixin-message-turn.ts` for a complete inbound request.

Keep references to `agent`, `quota`, and `logger` until `stop?()` / `logout()` is called or `abortSignal` is triggered — they are not passed again after `start()` returns.

`start()` is typically a long-running promise that returns once callbacks are wired up. The message loop may continue in the background asynchronously.

## Internationalization (i18n)

xacpx's interface language is controlled by `config.language` (`en` | `zh`), defaulting to the system locale. A channel plugin can make its own user-facing text follow the same language.

**Read the language from `ChannelStartInput.locale`** inside `start(input)` (type `Locale`, exported from `xacpx/plugin-api`). This is the **recommended** source — the core passes it by value, so it is independent of module instances.

`xacpx/plugin-api` also exports `getLocale()`, but **don't rely on it as the primary source**: a plugin package and the daemon are typically bundled with separate copies of the i18n state, so `getLocale()` reads the *plugin's* copy, which may not reflect the daemon's `config.language`. Use it only as a fallback.

**Recommended pattern** — keep a small per-package catalog (do **not** import the core's internal `src/i18n`):

```ts
// my-channel/src/i18n.ts
import { getLocale, type Locale } from "xacpx/plugin-api";

const en = { greeting: "Hi", failed: (id: string) => `Task ${id} failed` };
const zh: typeof en = { greeting: "你好", failed: (id) => `任务 ${id} 执行失败` };

let active: Locale | null = null;
export function setChannelLocale(locale: Locale): void { active = locale; }
export function t() { return (active ?? getLocale()) === "zh" ? zh : en; }
```

```ts
// my-channel/src/channel.ts
async start(input: ChannelStartInput): Promise<void> {
  setChannelLocale(input.locale ?? "en");   // pin the language before emitting any text
  // ... then use t().greeting / t().failed(id) for user-facing output
}
```

> Call `t()` inside function bodies (never capture a catalog value at module load), so language switching takes effect.

**Do not localize strings you match against.** Tokens you compare against user input or external tool output — e.g. Chinese abort words like `停止` / `取消`, or markers matched against acpx output — must be locale-independent constants, **not** gated on `locale`: a Chinese user types `停止` regardless of the UI language.

## Replies and media

### `OutboundQuota`

```ts
export interface OutboundQuota {
  onInbound(chatKey: string): void;
  reserveMidSegment(chatKey: string): boolean;
  reserveFinal(chatKey: string): boolean;
  finalRemaining(chatKey: string): number;
  hasPendingFinal(chatKey: string): boolean;
  drainPendingFinalUpToBudget(chatKey: string, available: number): PendingFinalChunk[];
  prependPendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  enqueuePendingFinal(chatKey: string, chunks: PendingFinalChunk[]): void;
  clearPendingFinal(chatKey: string): void;
}
```

This abstraction originated from WeChat's 24-hour proactive-message limit. Other channels (Feishu, Yuanbao) have no practical quota, but xacpx uses the same facade for all channels to simplify orchestration scheduling.

The two methods you'll use most:

- **`onInbound(chatKey)`** — Call whenever a user message arrives. Resets the 24-hour window for that chatKey.
- **`reserveFinal(chatKey)`** — Call before sending a final reply. Returns `true` if you may send; `false` if the quota is exhausted. On `false`, enqueue the content and retry after the next inbound.

Non-WeChat channels can usually implement outbound like this:

```ts
async sendFinalText(chatKey: string, text: string) {
  if (!this.quota?.reserveFinal(chatKey)) {
    this.quota?.enqueuePendingFinal(chatKey, [{ text }]);
    return;
  }
  await this.gateway.sendText(chatKey, text);
}
```

### `AppLogger`

```ts
export interface AppLogger {
  debug: (event: string, message: string, context?: LogContext) => Promise<void>;
  info: (event: string, message: string, context?: LogContext) => Promise<void>;
  error: (event: string, message: string, context?: LogContext) => Promise<void>;
}
```

Usage:

```ts
await logger.info("feishu.inbound.message", "received message", { chatKey });
```

Conventions:
- Use `<channel>.<area>.<verb>` event codes, e.g. `"feishu.inbound.message"`, `"yuanbao.gateway.connected"`.
- Strip secrets and PII from the `context` object. Never include `appSecret` or user tokens.
- The daemon already adds timestamps and PID — do not repeat them.

Logs are written to `~/.xacpx/runtime/app.log` and surfaced by `xacpx doctor --verbose`.

### Legacy orchestration callbacks

```ts
export interface OrchestrationDeliveryCallbacks {
  markTaskNoticeDelivered: (taskId: string, accountId: string) => Promise<void>;
  markTaskNoticeFailed: (taskId: string, errorMessage: string) => Promise<void>;
}
```

These types and the `configureOrchestration` / `notifyTaskCompletion` / `sendCoordinatorMessage` methods remain in the channel interface so published plugins keep compiling and loading. The Cordis kernel does not construct an orchestration service or call them; scheduled and grouped work runs through Threads and the scheduler.

New channel plugins should implement `notifyTaskCompletion` and `notifyTaskProgress` as no-ops and omit `configureOrchestration`.

### `ConsumerLock`

```ts
export interface ConsumerLockMetadata {
  pid: number;
  mode: "foreground" | "daemon";
  startedAt: string;
  configPath: string;
  statePath: string;
  hostname?: string;
}

export interface ConsumerLock {
  acquire(meta: ConsumerLockMetadata): Promise<void>;
  release(): Promise<void>;
}

export interface ConsumerLockOptions {
  lockFilePath?: string;
  onDiagnostic?: (event: string, context: Record<string, string | number | boolean | undefined>) => void | Promise<void>;
}
```

Implement `createConsumerLock` when your channel uses single-point credentials connected to a persistent gateway session — where multiple xacpx processes connecting simultaneously would cause mutual disconnection (the WeChat web protocol is the canonical example). Pure HTTP webhooks or channels with independent bot IDs (Feishu self-built apps, Yuanbao multi-bot) do not need this.

Implementation notes:
- Use a file lock (`proper-lockfile` or a custom `fcntl`) for physical mutual exclusion.
- On `acquire` failure, throw an error with metadata (see `ActiveWeixinConsumerLockError`) so the daemon can report "another process holds the lock, pid=xxx" in the log.
- `release` must be idempotent.
- Core acquires the channel-independent runtime lock first, then **one fence per lock-capable channel** (all of them, not just the first), strictly sequentially in deterministic channel-id order, rolling back in reverse order on partial conflict. Diagnostic events are prefixed with each channel's own id.
- `options.lockFilePath` is **config-scoped**: a path inside the active config root's runtime dir, named `<channelId>-consumer.lock.json`. Two runs with different config roots get different paths, so never anchor a credential-global or token-global namespace on it. If your mutual exclusion must hold machine-wide (Discord: one Gateway session per bot token), derive your own path under the user-global core home and ignore the injected path.
- Unreadable or corrupt lock metadata must fail closed: re-read a bounded number of times, then refuse to start. Never `rm()` a lock file you cannot read — that would delete another live process's fence.

Reference implementations: [`packages/channel-weixin/src/weixin/monitor/consumer-lock.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-weixin/src/weixin/monitor/consumer-lock.ts) (config-scoped) and [`createConsumerLock()` in packages/channel-discord/src/channel.ts](https://github.com/gadzan/xacpx/blob/main/packages/channel-discord/src/channel.ts) (user-global, per bot token).

## Configuration

### `ChannelRuntimeConfig`

```ts
export interface ChannelRuntimeConfig {
  id: string;
  type: string;
  enabled: boolean;
  options?: Record<string, unknown>;
}
```

- `id === type` (multi-instance support is planned but not yet available).
- `enabled: false` channels are not instantiated by the daemon but still appear in `xacpx channel list`.
- `options` is any JSON object; your factory parses it. Write a dedicated `parseMyConfig(options): MyConfig` function that throws a readable error on bad input, then let the constructor trust the result.

Top-level `~/.xacpx/config.json` shape:

```jsonc
{
  "plugins": [
    { "name": "@scope/xacpx-channel-my", "version": "0.1.0", "enabled": true }
  ],
  "channels": [
    { "id": "weixin", "type": "weixin", "enabled": true },
    {
      "id": "my",
      "type": "my",
      "enabled": true,
      "options": { "appKey": "...", "appSecret": "..." }
    }
  ]
}
```

### CLI provider

```ts
export interface ChannelCliProvider {
  type: string;
  displayName: string;
  supportsLogin: boolean;
  parseAddArgs(args: string[]): ChannelCliParseResult;
  buildDefaultConfig(input: ChannelCliInput): ChannelRuntimeConfig;
  validateConfig(config: ChannelRuntimeConfig): ChannelCliValidationIssue[];
  renderSummary(config: ChannelRuntimeConfig): string[];
  promptForMissingFields(input: ChannelCliInput, io: ChannelCliIo): Promise<ChannelCliInput>;
}
```

All behavior of `xacpx channel add <type>` is driven by the CLI provider. Method contracts:

- **`type` / `displayName`** — `type` must match `ChannelPluginDefinition.type`. `displayName` is used in interactive prompts (e.g. `"Feishu"`).
- **`supportsLogin`** — `true` means `xacpx channel login <type>` will trigger interactive credential acquisition (currently only WeChat). `false` means all credentials are passed via `channels[].options`.
- **`parseAddArgs(args)`** — Parse CLI flags from `xacpx channel add feishu --app-id x --app-secret y`. Return `{ ok: true; input: ChannelCliInput }` or `{ ok: false; message: string }`. Do not throw — always use `ok: false` for errors. Unrecognized flags must immediately return `ok: false`.
- **`buildDefaultConfig(input)`** — Convert the fully-filled `ChannelCliInput` into a `ChannelRuntimeConfig` suitable for writing to `~/.xacpx/config.json`. `id` must equal `type`.
- **`validateConfig(config)`** — Return an array of validation issues (never throw). Two kinds: `{ kind: "missing-required-field"; flag: string; message: string }` and `{ kind: "invalid-config"; message: string }`. The `flag` field of `missing-required-field` is the CLI flag that is missing (e.g. `"--app-id"`).
- **`renderSummary(config)`** — Return display lines for `xacpx channel show <type>`. **Secret fields must be shown as `***`** — never print them verbatim.
- **`promptForMissingFields(input, io)`** — Called only when `io.isInteractive()` is true. Use `io.promptText` / `io.promptSecret` to fill in missing fields. `promptSecret` does not echo to the terminal.

Supporting types:

```ts
export type ChannelCliInput = Record<string, string | boolean | undefined>;

export interface ChannelCliIo {
  print: (line: string) => void;
  stderr: (text: string) => void;
  isInteractive: () => boolean;
  promptText: (message: string) => Promise<string>;
  promptSecret: (message: string) => Promise<string>;
}
```

The helper functions `parseBooleanFlag` and `takeFlagValue` are **not** currently exported from `xacpx/plugin-api` at runtime. Both first-party plugins (`@ganglion/xacpx-channel-yuanbao`, `@ganglion/xacpx-channel-feishu`) carry private copies — copy the first ~10 lines of [`packages/channel-yuanbao/src/yuanbao-provider.ts`](https://github.com/gadzan/xacpx/blob/main/packages/channel-yuanbao/src/yuanbao-provider.ts) directly.

### ChatKey convention

`chatKey` is the globally-unique conversation identifier across all channels:

```
<channelId>:<channel-internal-id>
```

Examples:
- WeChat: `weixin:<accountId>:<userId>` (group: `weixin:<accountId>:group:<groupId>`)
- Feishu: `feishu:<accountId>:<chatId>` (thread: `feishu:<accountId>:<chatId>:thread:<threadId>`)
- Yuanbao: `yuanbao:<accountId>:<chatType>:<target>` (`chatType` is `direct` or `group`)

Your channel must:
1. Construct `<type>:<...>` chatKeys for inbound messages and pass them as `conversationId` inside the `agent.chat(request)` object.
2. Strip the `<type>:` prefix when translating a chatKey back to an internal ID for outbound messages.
3. In `notifyTaskCompletion` and similar callbacks, check whether `task.chatKey` starts with `<type>:` before acting — return immediately if not (the daemon broadcasts to all channels).

## Testing a plugin

Minimum recommended test coverage:

1. **Unit layer** (no xacpx dependency): config parse/validate functions, message encoding/decoding, signature algorithm, chatKey construction and parsing.
2. **CLI provider unit tests**: feed various argument combinations to `parseAddArgs` and assert the resulting `ChannelCliInput`; feed intentionally incomplete configs to `validateConfig` and assert the issues.
3. **Channel contract tests**: instantiate `MyChannel(options)`, inject a fake `ChannelStartInput` (a mock `OutboundQuota` and `AppLogger`), and assert that one inbound message reaches the fake `agent.chat`.
4. **Integration layer** (optional): run `runCli(["channel", "add", "<type>", ...])` in a test and assert that `~/.xacpx/config.json` is written correctly.

See `tests/unit/packages/channel-feishu/feishu-start-wiring.test.ts` and `tests/unit/channels/channel-plugin.test.ts` for examples.

### Validation rules enforced at startup

The daemon validates every imported plugin (`src/plugins/validate-plugin.ts`). Any failure rejects registration with an actionable error:

| Check | Failure message |
| --- | --- |
| `apiVersion === 1` | `unsupported plugin apiVersion` |
| `name` (if set) must equal the npm package name | `plugin name does not match package name` |
| Each channel `type` is non-empty and contains no `:` | `channel type must be non-empty / must not contain ":"` |
| No duplicate `type` within a single plugin | `plugin registers duplicate channel type` |
| No two plugins register the same `type` in one process | `channel type ... is already provided by ...` |
| Cannot register the same channel type twice | `channel type is already registered: <type>` |

CLI does not automatically disable a failing plugin. Users must manually run `xacpx plugin disable <name>` or fix the issue and re-run `xacpx plugin doctor`.

### plugin doctor diagnostics

`xacpx plugin doctor` output (from `src/plugins/plugin-doctor.ts`):

| Level | Message pattern | Meaning / action |
| --- | --- | --- |
| `error` | `package not installed in plugin home; run xacpx plugin add <name>` | Plugin listed in config but not installed. Reinstall. |
| `error` | `failed to import plugin: ...` | Package installed but import fails. Check the stack trace — usually a dependency version conflict or missing `dist`. |
| `error` | `unsupported plugin apiVersion` | Validation failed. |
| `error` | `channel type X is already provided by ...` | Two plugins declare the same type. Remove one. |
| `error` | `channel X is configured but no enabled plugin provides it` | Channel referenced in config but no matching enabled plugin. Run `xacpx plugin add` or `xacpx plugin enable`. |
| `warn` | `plugin is installed and valid but disabled; run xacpx plugin enable` | Installed but `enabled: false`. |
| `error` | `channel X is configured but provider plugin is disabled` | Channel configured but provider plugin is disabled — daemon startup will fail. Run `plugin enable` or `channel disable`. |
| `ok` | `plugin is installed and valid; channels: ...` | Healthy. |

Use this table to verify that your plugin reaches the `ok` state before running `xacpx restart`.

## Publishing a plugin

### Official plugin naming

First-party plugins follow the path `packages/channel-<type>/` and are published as `@ganglion/xacpx-channel-<type>`. Third-party plugins may use any npm package name, but if `XacpxPlugin.name` is set it **must** match the npm package name exactly.

Official plugins listed by `xacpx plugin known`:

```text
- feishu   @ganglion/xacpx-channel-feishu   Feishu channel
- yuanbao  @ganglion/xacpx-channel-yuanbao  Tencent Yuanbao channel
- discord  @ganglion/xacpx-channel-discord  Discord channel
- relay    @ganglion/xacpx-channel-relay    Relay hub connector (drive this instance from a self-hosted relay hub)

Install:
  xacpx plugin add <package>
```

Third-party plugins are discovered through npm itself (search / GitHub / README) and do not appear in `plugin known`. If you publish a third-party channel plugin, include the `xacpx plugin add <your-package-name>` command directly in your README.

### Pre-publish checklist

- `dist/` contains both `.js` and `.d.ts` files.
- `peerDependencies.xacpx` uses `>=x.y` (not `^x.y`) to avoid locking minor versions.
- `peerDependenciesMeta.xacpx.optional = true` (otherwise npm may try to install xacpx into the plugin home directory).
- Published artifacts only import from `xacpx/plugin-api`. Verify with `bunx publint`.
- Full ESM: `"type": "module"`.

### Plugin lifecycle CLI commands

| Phase | Command | Effect |
| --- | --- | --- |
| Install | `xacpx plugin add <pkg> [--version <v>]` | `bun add` / `npm install` to `~/.xacpx/plugins`, import + validate, write `plugins[]` |
| Upgrade | `xacpx plugin update <pkg> [--version <v>]` or `--all` | Reinstall, re-import + validate; `--version` updates `plugins[].version` |
| Check | `xacpx plugin doctor [<pkg>]` | Read-only health report for each plugin and channel |
| Disable | `xacpx plugin disable <pkg>` | Set `plugins[].enabled = false`; package stays installed |
| Re-enable | `xacpx plugin enable <pkg>` | Set `enabled = true` |
| Remove | `xacpx plugin remove <pkg>` (alias: `rm`) | Uninstall npm package and remove from `plugins[]`; **does not** auto-remove from `channels[]` |
| Channel | `xacpx channel add/rm/enable/disable/show/list <type>` | Modify `channels[]` via the plugin's `cliProvider` (if provided) |
| Activate | `xacpx restart` | Daemon re-imports all enabled plugins |

Each plugin command accepts `--restart` / `--no-restart`; interactive terminals prompt by default.

### Module caching semantics

The daemon imports each plugin once in step 3 of the startup sequence. **Module objects are cached for the daemon process lifetime.** `xacpx plugin update` only changes disk — the running daemon does not see new code until `xacpx restart`.

The `plugin add/update/remove` CLI commands run in a separate short-lived Node process, so their import validation uses the disk version. The window between "CLI says valid" and "daemon actually loaded the new version" is exactly one `xacpx restart` away.

### Rollback behavior

| Failure point | Behavior | Recovery |
| --- | --- | --- |
| `plugin add` import fails | CLI reports error immediately; **config is not written** | Fix the package or try a different `--version` |
| `plugin add` validation fails | CLI reports error immediately; **config is not written** | Fix the plugin metadata |
| Cross-plugin type conflict | Not caught at `add` time; caught by `plugin doctor` or daemon startup | Run `xacpx plugin doctor` after each install |
| `plugin update` import/validate fails | CLI reports error; rolls back to the previous `plugins[].version` if set | See the error; manually `xacpx plugin add <pkg>` to return to latest |
| Daemon startup import fails | Daemon exits; error written to `~/.xacpx/runtime/app.log` | Run `xacpx plugin doctor`; use `plugin disable <name>` to bypass temporarily |
| `channel add` cliProvider validation fails | CLI reports which fields are missing | Supply the missing fields |

### Reference implementations

| Package | Path | What to study |
| --- | --- | --- |
| `@ganglion/xacpx-channel-feishu` | `packages/channel-feishu/` | Standard OAuth2 / self-built app, HTTP webhook, mention handling, group/direct chat routing |
| `@ganglion/xacpx-channel-yuanbao` | `packages/channel-yuanbao/` | Long-lived WebSocket, custom signing, message deduplication, heartbeat notifications |
| `@ganglion/xacpx-channel-weixin` | `packages/channel-weixin/` | QR pairing, `supportsLogin: true`, `ConsumerLock`, media pipeline and quota management |

Each first-party package has `src/index.ts` (plugin entry) + `src/channel.ts` (runtime) + `src/<type>-provider.ts` (CLI provider). Reading them in parallel is the fastest way to understand the pattern.
