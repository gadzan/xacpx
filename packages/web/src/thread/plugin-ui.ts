import { computed, effectScope, ref, shallowRef, type EffectScope } from "vue";
import type { PluginManifest, RealtimeEvent, ThreadEvent } from "@ganglion/xacpx-relay-protocol";
import { useThreadStore, type ThreadEngine, type ThreadScope } from "./store";
import { KindRegistry, type ThreadKindAdapter, type ThreadKindRegistration } from "./kind-adapters";
import { CompletionRegistry, type CompletionProviderRegistration } from "../lib/completion-registry";
import { QuickActionRegistry, type QuickActionChoice, type QuickActionEntry, type QuickActionRegistration } from "../lib/quick-actions";
import { ComposerGhostRegistry, type GhostSuggestionContext, type GhostSuggestionRegistration } from "../lib/composer-ghost";

export interface WebPluginManifest extends PluginManifest {
  webAssetUrl?: string;
  styleAssetUrl?: string;
  webRevision?: number;
  loadError?: string;
  /** True only for same-bundle UI activations that share the plugin host lifecycle. */
  builtinUi?: boolean;
}

/**
 * A built-in UI contribution. It goes through the exact same registration
 * surface as a remote plugin module, but without needing a loaded asset:
 * the host owns its lifecycle and removes every section it added.
 */
export interface BuiltInPluginActivation {
  id: string;
  name?: string;
  /**
   * Backend plugin this built-in UI belongs to. When set, the activation only
   * stays registered while that plugin is enabled on the confirmed instance;
   * an activation without one is kernel-resident and always stays.
   */
  pluginId?: string;
  activate: (ui: WorkbenchUI) => void;
}

/**
 * Drop the activations whose owning plugin is off.
 *
 * `isEnabled` must be the permissive gate: it answers `true` until the instance
 * has answered `plugins.list` once, so the first frame cannot unmount the
 * built-in cards and a failed refresh keeps the previous frame.
 */
export function filterBuiltInActivations(
  activations: readonly BuiltInPluginActivation[],
  isEnabled: (pluginId: string | undefined) => boolean,
): BuiltInPluginActivation[] {
  return activations.filter((activation) => isEnabled(activation.pluginId));
}

export interface WorkbenchState {
  safeMode: boolean;
  activeScope: ThreadScope | null;
  activeView: string | null;
  locale: string;
  theme: "dark" | "light";
}

export interface PluginRenderContext {
  state: WorkbenchState;
  scope?: ThreadScope;
  thread?: unknown;
  event?: ThreadEvent;
  [key: string]: unknown;
}

export interface TimelineCardContext extends PluginRenderContext {
  /** Normalized trace part (or the event payload for non-trace events). */
  part?: unknown;
  /** `prompt.tool_event`, `prompt.plan`, a custom plugin event type, etc. */
  streamType?: string;
  /** Lifecycle/switch action when the protocol normalizes the event kind. */
  action?: string;
}

export interface TimelineCardRegistration {
  id: string;
  match: (event: ThreadEvent, ctx: TimelineCardContext) => boolean;
  priority?: number;
  render: PluginRender;
}

export interface TimelineCardMatch {
  pluginId: string;
  id: string;
  render: PluginRender;
}

export interface WorkbenchCommandRegistration {
  /** Unique within the registering plugin. */
  id: string;
  label: string;
  description?: string;
  keywords?: string[];
  category?: string;
  shortcut?: string;
  /** Higher priority commands appear first. */
  priority?: number;
  /** Receives the live workbench state; a throwing predicate hides only this command. */
  when?: (state: WorkbenchState) => boolean;
  run: (ctx: PluginRenderContext) => void | Promise<void>;
}

export interface WorkbenchCommandEntry extends WorkbenchCommandRegistration {
  pluginId: string;
  order: number;
}

export type PluginRender = (el: HTMLElement, ctx: PluginRenderContext) => void | (() => void);

export type SettingsSectionGroup = "general" | "machines" | "engines" | "usage" | "plugins" | "storage" | "extensions";

export interface SettingsSectionRegistration {
  /** Unique within the registering plugin. */
  id: string;
  group: SettingsSectionGroup;
  label: string;
  description?: string;
  /** Lower values sort first within the group; ties break by id. */
  order?: number;
  /** Live badge text/count for the settings nav; a throwing badge hides only the badge. */
  badge?: () => string | number | undefined;
  /** Receives the live workbench state; a throwing predicate hides only this section. */
  when?: (state: WorkbenchState) => boolean;
  render: PluginRender;
}

export interface SettingsSectionEntry extends SettingsSectionRegistration {
  pluginId: string;
  orderSeq: number;
}

export type RootAppRender = (el: HTMLElement, ctx: PluginRenderContext) => void | (() => void) | Promise<void | (() => void)>;

export interface RootAppTakeover {
  pluginId: string;
  render: RootAppRender;
}

export interface WorkbenchView {
  title: string;
  icon?: string;
  render: PluginRender;
}

export interface WorkbenchUI {
  slot(name: string, render: PluginRender): void;
  override(name: string, render: PluginRender): void;
  messageRenderer(kind: string, render: PluginRender): void;
  style(css: string): void;
  registerView(id: string, view: WorkbenchView): void;
  openDrawer(title: string, render: PluginRender): void;
  toast(message: string, options?: { duration?: number; tone?: PluginToast["tone"]; action?: { label: string; run: () => void } }): void;
  rpc<T = unknown>(name: string, input?: unknown): Promise<T>;
  on(event: string, fn: (payload?: unknown) => void): () => void;
  getState(): WorkbenchState;
  effect(cleanup: () => void): void;
  replaceApp(render: RootAppRender): void;
  registerThreadKind(registration: ThreadKindRegistration): () => void;
  registerTimelineCard(card: TimelineCardRegistration): () => void;
  registerCompletionProvider(registration: CompletionProviderRegistration): () => void;
  registerCommand(command: WorkbenchCommandRegistration): () => void;
  /** One clickable recommended action beside the composer; replaces same-id built-ins when it outranks them. */
  registerQuickAction(action: QuickActionRegistration): () => void;
  registerSettingsSection(section: SettingsSectionRegistration): () => void;
  /** One next-message suggestion for the composer; data + callbacks only, the host owns the DOM. */
  registerComposerGhostSuggestion(registration: GhostSuggestionRegistration): () => void;
}

interface TimelineCardRecord extends TimelineCardRegistration {
  pluginId: string;
  order: number;
  runs: Map<HTMLElement, Array<() => void>>;
}

interface Registration {
  pluginId: string;
  key: string;
  render: PluginRender;
  runs: Map<HTMLElement, Array<() => void>>;
}

interface ActivePlugin {
  manifest: WebPluginManifest;
  signature: string;
  /** Confirmed instance this remote record was activated for; null for built-ins and local hosts. */
  instanceId: string | null;
  scope: EffectScope;
  cleanups: Array<() => void>;
  registrations: Registration[];
  timelineCards: TimelineCardRecord[];
  commands: WorkbenchCommandEntry[];
  settingsSections: SettingsSectionEntry[];
  rootApp: RootAppTakeover | null;
  disposed: boolean;
}

export interface PluginToast {
  id: number;
  text: string;
  pluginId?: string;
  tone?: "success" | "error" | "info";
  /** A toast that belongs to a workbench surface can jump back to it from Open. */
  scope?: ThreadScope;
  /** Coalesces consecutive updates into one toast with the same key. */
  key?: string;
  action?: { label: string; run: () => void };
}

export interface PluginDrawer {
  id: number;
  title: string;
  pluginId: string;
}

export interface PluginUIHostOptions {
  store: ThreadEngine;
  safeMode: boolean;
  getState: () => WorkbenchState;
  /**
   * The instance the user is currently confirmed on. The market catalog must be
   * fetched from this same instance as `plugins.list`; null keeps built-ins only.
   */
  confirmedInstanceId?: () => string | null;
  loadModule?: (url: string) => Promise<{ activate?: (ui: WorkbenchUI) => void | Promise<void> }>;
  onDisable?: (pluginId: string) => void | Promise<void>;
  onRepair?: (pluginId: string, error: unknown) => void | Promise<void>;
}

export interface PluginUIHostBindOptions {
  store?: ThreadEngine;
  safeMode?: boolean;
  getState?: () => WorkbenchState;
  confirmedInstanceId?: () => string | null;
  onDisable?: (pluginId: string) => void | Promise<void>;
  onRepair?: (pluginId: string, error: unknown) => void | Promise<void>;
}

export const PLUGIN_UI_HOST_KEY = Symbol("xacpx-plugin-ui-host");

let sharedPluginUIHost: PluginUIHost | null = null;

/**
 * The one host for the whole app. Every production entry point receives
 * this same instance; a later caller binds its engine/state callbacks onto
 * it through `bindOptions` rather than constructing a second host. The
 * `local` escape hatch exists only for isolated unit mounts.
 */
export function ensureSharedPluginUIHost(options?: {
  store?: ThreadEngine;
  safeMode?: boolean;
  getState?: () => WorkbenchState;
  confirmedInstanceId?: () => string | null;
  onDisable?: (pluginId: string) => void | Promise<void>;
  onRepair?: (pluginId: string, error: unknown) => void | Promise<void>;
  local?: boolean;
}): PluginUIHost {
  if (options?.local) {
    return new PluginUIHost({
      store: options.store ?? useThreadStore(),
      safeMode: options.safeMode ?? false,
      getState: options.getState ?? (() => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" })),
      confirmedInstanceId: options.confirmedInstanceId,
      onDisable: options.onDisable,
      onRepair: options.onRepair,
    });
  }
  if (sharedPluginUIHost) {
    sharedPluginUIHost.bindOptions(options);
    return sharedPluginUIHost;
  }
  sharedPluginUIHost = new PluginUIHost({
    store: options?.store ?? useThreadStore(),
    safeMode: options?.safeMode ?? false,
    getState: options?.getState ?? (() => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" })),
    confirmedInstanceId: options?.confirmedInstanceId,
    onDisable: options?.onDisable,
    onRepair: options?.onRepair,
  });
  return sharedPluginUIHost;
}

/** Test-only seam: drop the shared instance so suites cannot leak into each other. */
export function resetSharedPluginUIHostForTests(): void {
  sharedPluginUIHost?.dispose();
  sharedPluginUIHost = null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.stack ?? error.message : String(error);
}

function errorCard(pluginId: string, error: unknown, host: PluginUIHost): HTMLElement {
  const card = document.createElement("div");
  card.className = "xacpx-plugin-error";
  card.dataset.test = "plugin-slot-error";
  const title = document.createElement("strong");
  title.textContent = `Plugin “${pluginId}” failed in this area.`;
  const detail = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = "Error details";
  const pre = document.createElement("pre");
  pre.textContent = errorText(error);
  detail.append(summary, pre);
  const actions = document.createElement("div");
  const disable = document.createElement("button");
  disable.type = "button";
  disable.dataset.test = "plugin-error-disable";
  disable.textContent = "Disable plugin";
  disable.addEventListener("click", () => { void host.disable(pluginId); });
  const repair = document.createElement("button");
  repair.type = "button";
  repair.dataset.test = "plugin-error-repair";
  repair.textContent = "Ask Agent to fix";
  repair.addEventListener("click", () => { void host.repair(pluginId, error); });
  actions.append(disable, repair);
  card.append(title, detail, actions);
  return card;
}

/** Native-DOM extension host. Every registration belongs to one plugin scope. */
export class PluginUIHost {
  readonly revision = ref(0);
  readonly toasts = ref<PluginToast[]>([]);
  readonly drawer = ref<PluginDrawer | null>(null);
  readonly views = ref<Array<WorkbenchView & { id: string }>>([]);
  readonly activeView = ref<string | null>(null);
  readonly failures = ref<Array<{ pluginId: string; message: string }>>([]);
  readonly rootApp = ref<RootAppTakeover | null>(null);
  readonly commands = shallowRef<WorkbenchCommandEntry[]>([]);
  readonly settingsSections = shallowRef<SettingsSectionEntry[]>([]);
  readonly kindRegistry = new KindRegistry();
  readonly completionRegistry = new CompletionRegistry();
  readonly quickActionRegistry = new QuickActionRegistry();
  readonly composerGhostRegistry = new ComposerGhostRegistry();
  readonly creatableKinds = computed(() => this.kindRegistry.creatableKinds());
  safeMode: boolean;

  private store: ThreadEngine;
  private stateGetter: () => WorkbenchState;
  private confirmedInstanceGetter?: () => string | null;
  private readonly loadModule: NonNullable<PluginUIHostOptions["loadModule"]>;
  private onDisable?: PluginUIHostOptions["onDisable"];
  private onRepair?: PluginUIHostOptions["onRepair"];
  private readonly active = new Map<string, ActivePlugin>();
  private readonly channels = new Map<string, Registration[]>();
  private readonly timelineCards: TimelineCardRecord[] = [];
  private nextTimelineCardOrder = 0;
  private nextCommandOrder = 0;
  private nextSettingsSectionOrder = 0;
  private readonly listeners = new Map<string, Set<(payload?: unknown) => void>>();
  private readonly toastTimers = new Map<number, ReturnType<typeof setTimeout>>();
  private nextToast = 0;
  private nextDrawer = 0;
  private ready = false;
  private refreshing: Promise<void> | null = null;
  private refreshAgain = false;
  private disposed = false;
  /** Every built-in activation this app declared, kept for gate re-runs. */
  private builtInActivations: BuiltInPluginActivation[] = [];
  /**
   * `undefined` means "not yet resolved". A failed `config()` never downgrades
   * a previously confirmed relay host (mirrors the transport's own mode rule);
   * before the first successful answer, this stays unknown instead of guessed.
   */
  private readonly relayScope = { value: undefined as boolean | undefined };

  constructor(options: PluginUIHostOptions) {
    this.store = options.store;
    this.safeMode = options.safeMode;
    this.stateGetter = options.getState;
    this.confirmedInstanceGetter = options.confirmedInstanceId;
    this.loadModule = options.loadModule ?? ((url) => import(/* @vite-ignore */ url));
    this.onDisable = options.onDisable;
    this.onRepair = options.onRepair;
  }

  /**
   * Bind late-arriving production wiring onto the shared instance. Only
   * supplied fields change; `loadModule` stays construction-time.
   * `safeMode` changes only when explicitly passed, so a caller that
   * omits it can never accidentally leave rescue mode.
   */
  bindOptions(options: PluginUIHostBindOptions = {}): void {
    if (options.store) this.store = options.store;
    // Explicit-value only: omitting safeMode must never clear rescue mode.
    if (options.safeMode !== undefined) this.safeMode = options.safeMode;
    if (options.getState) this.stateGetter = options.getState;
    if (options.confirmedInstanceId) this.confirmedInstanceGetter = options.confirmedInstanceId;
    if (options.onDisable) this.onDisable = options.onDisable;
    if (options.onRepair) this.onRepair = options.onRepair;
  }

  getState(): WorkbenchState {
    return this.stateGetter();
  }

  /**
   * A relay host multiplexes instances, so every plugin RPC needs an explicit
   * instance in its routing envelope. A local host serves exactly one daemon and
   * keeps its existing unscoped calls. A failed `config()` keeps the last
   * confirmed mode: it never silently de-scopes a relay host, and before any
   * successful answer the scope stays unknown (no unscoped calls are made).
   */
  private async requiresInstanceScope(): Promise<boolean | undefined> {
    const configFn = this.store.client.config;
    // No config seam at all (local/test assemblies): the host is local by
    // construction, exactly as before this scope routing existed.
    if (!configFn) return this.relayScope.value ?? false;
    let config: Awaited<ReturnType<typeof configFn>> | undefined;
    try {
      config = await configFn();
    } catch {
      config = undefined;
    }
    // A transient config failure keeps the last confirmed mode; before the
    // first successful answer the scope stays unknown.
    if (!config) return this.relayScope.value;
    this.relayScope.value = config.hostMode === "relay";
    return this.relayScope.value;
  }

  private instanceIdAtRoundStart: string | null | undefined;

  /**
   * The confirmed instance changes underneath an in-flight refresh: invalidate
   * the previous instance's remote records right now, so a deferred module or
   * activation that resolves later is dropped by the record checks in
   * `activate()` instead of landing on the new instance. Runs synchronously
   * on the refresh entry path; built-in UI is never touched here.
   */
  private invalidateRemoteForScope(confirmed: string | null): void {
    if (this.instanceIdAtRoundStart === undefined) {
      this.instanceIdAtRoundStart = confirmed;
      return;
    }
    if (confirmed === this.instanceIdAtRoundStart) return;
    this.instanceIdAtRoundStart = confirmed;
    for (const [id, record] of [...this.active]) {
      if (record.manifest.builtinUi) continue;
      if (record.instanceId !== confirmed) this.deactivate(id);
    }
  }

  private currentScopeInstanceId(): string | null {
    return this.confirmedInstanceGetter?.() ?? null;
  }

  get hasRootApp(): boolean {
    return !this.safeMode && this.rootApp.value !== null;
  }

  adapterFor(kind: string | undefined): ThreadKindAdapter {
    return this.kindRegistry.adapterFor(kind);
  }

  async refresh(): Promise<void> {
    if (this.safeMode || this.disposed) return;
    // The confirmed instance may have changed since the previous round
    // started (pane switch, logout, fast A->B->A). Invalidate the previous
    // instance's remote records synchronously, before any early return below,
    // so its pending activations cannot land on the new scope.
    this.invalidateRemoteForScope(this.currentScopeInstanceId());
    if (this.refreshing) {
      this.refreshAgain = true;
      return this.refreshing;
    }
    this.refreshing = (async () => {
      do {
        this.refreshAgain = false;
        // Plugin state and the web-asset catalog must come from the one instance
        // the user is actually looking at. In relay mode a hub-local call with no
        // instance is rejected (400), so without a confirmed instance nothing is
        // requested and the first instance is never guessed. In local mode there
        // is exactly one daemon, so the unscoped call is the correct one.
        const relay = await this.requiresInstanceScope();
        const confirmed = this.currentScopeInstanceId();
        // Scope mode still unknown (config never answered): make no plugin
        // calls at all rather than guessing an unscoped relay request.
        if (relay === undefined) return;
        this.invalidateRemoteForScope(confirmed);
        const routing = relay && confirmed ? { instanceId: confirmed } : undefined;
        if (relay && !routing) {
          // Nothing to show for a remote host, and stale entries from a
          // previous instance must not survive the switch.
          await this.clearRemotePlugins();
          this.ready = true;
          continue;
        }
        const [pluginsResult, catalogResult] = await Promise.allSettled([
          this.store.listPlugins(routing),
          this.store.rpc<{ plugins?: WebPluginManifest[]; catalog?: WebPluginManifest[] }>("plugin.market.catalog", {}, routing),
        ]);
        // The user switched instances while this round was in flight: a late
        // reply for the previous instance must not leave its plugins behind.
        if (this.currentScopeInstanceId() !== confirmed) {
          this.refreshAgain = true;
          continue;
        }
        const plugins = pluginsResult.status === "fulfilled"
          ? [...pluginsResult.value] as WebPluginManifest[]
          : [];
        if (pluginsResult.status === "rejected") {
          // This instance cannot answer (offline hub, auth blip): its
          // extensions are gone, never keep the previous instance's.
          await this.clearRemotePlugins();
          return;
        }
        if (catalogResult.status === "fulfilled") {
          const catalogValue = catalogResult.value as { plugins?: WebPluginManifest[]; catalog?: WebPluginManifest[] } | undefined;
          const catalogEntries: WebPluginManifest[] = catalogValue?.plugins ?? catalogValue?.catalog ?? [];
          const catalog = new Map<string, WebPluginManifest>(catalogEntries.map((entry) => [entry.id, entry] as const));
          for (const plugin of plugins) {
            const market = catalog.get(plugin.id);
            if (!market) continue;
            if (market.webAssetUrl) plugin.webAssetUrl = market.webAssetUrl;
            if (market.styleAssetUrl) plugin.styleAssetUrl = market.styleAssetUrl;
            if (market.webRevision !== undefined) plugin.webRevision = market.webRevision;
          }
        }
        await this.sync(plugins);
        this.ready = true;
      } while (this.refreshAgain && !this.disposed);
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  async sync(plugins: WebPluginManifest[]): Promise<void> {
    if (this.safeMode) return;
    const enabled = new Map(plugins.filter((plugin) => plugin.enabled).map((plugin) => [plugin.id, plugin]));
    const webEnabled = new Map([...enabled].filter(([, manifest]) => Boolean(manifest.webAssetUrl)));
    const remoteActiveCount = [...this.active.values()].filter((record) => !record.manifest.builtinUi).length;
    const unchanged = webEnabled.size === remoteActiveCount
      && [...webEnabled].every(([id, manifest]) => this.active.get(id)?.signature === this.signature(manifest));
    if (unchanged) return;

    for (const [id, record] of this.active) {
      // Built-in UI records are owned by syncBuiltInPlugins, never by the
      // remote plugin catalog: a refresh (or an authGate sync([])) must not
      // wipe the machine settings cards.
      if (record.manifest.builtinUi) continue;
      const next = enabled.get(id);
      const signature = next ? this.signature(next) : "";
      if (!next || signature !== record.signature) this.deactivate(id);
    }
    for (const [id, manifest] of webEnabled) {
      if (this.active.has(id)) continue;
      await this.activate(manifest, this.ready);
    }
    this.revision.value += 1;
  }

  /**
   * Drop every remote (non-built-in) record but keep built-in UI registrations.
   * Used when the confirmed instance has no answer (or none is confirmed):
   * the previous instance's extensions must never outlive the switch.
   */
  private async clearRemotePlugins(): Promise<void> {
    for (const [id, record] of [...this.active]) {
      if (record.manifest.builtinUi) continue;
      this.deactivate(id);
    }
  }

  /**
   * Remember every built-in activation this app has, then apply the gate.
   *
   * The full list is kept on the host so `plugins.list` landing, a
   * `plugin.changed` frame, a local toggle and an instance switch can all
   * re-run the same filter without the caller having to remember the list.
   */
  setBuiltInActivations(activations: readonly BuiltInPluginActivation[]): void {
    this.builtInActivations = [...activations];
  }

  /** Re-apply the gate to the remembered activations. Cheap when nothing
   *  changed: `syncBuiltInPlugins` is a diff, not a remount. */
  async resyncBuiltInPlugins(isEnabled: (pluginId: string | undefined) => boolean): Promise<void> {
    if (this.builtInActivations.length === 0) return;
    await this.syncBuiltInPlugins(filterBuiltInActivations(this.builtInActivations, isEnabled));
  }

  async syncBuiltInPlugins(activations: BuiltInPluginActivation[]): Promise<void> {
    if (this.safeMode || this.disposed) return;
    const desired = new Map(activations.map((activation) => [activation.id, activation]));
    for (const [id, record] of [...this.active]) {
      if (record.manifest.builtinUi && !desired.has(id)) this.deactivate(id);
    }
    for (const [id, activation] of desired) {
      if (this.active.has(id)) continue;
      const manifest: WebPluginManifest = {
        id,
        name: activation.name ?? id,
        revision: 1,
        version: "builtin",
        enabled: true,
        builtinUi: true,
        rpcs: [],
      };
      const record: ActivePlugin = {
        manifest,
        signature: this.signature(manifest),
        instanceId: null,
        scope: effectScope(),
        cleanups: [],
        registrations: [],
        timelineCards: [],
        commands: [],
        settingsSections: [],
        rootApp: null,
        disposed: false,
      };
      this.active.set(id, record);
      this.failures.value = this.failures.value.filter((failure) => failure.pluginId !== id);
      try {
        await record.scope.run(() => activation.activate(this.uiFor(record)));
        if (this.active.get(id) !== record || this.disposed) this.disposeRecord(record);
      } catch (error) {
        if (this.active.get(id) === record) this.deactivate(id);
        else this.disposeRecord(record);
        this.failures.value = [...this.failures.value, { pluginId: id, message: errorText(error) }];
      }
      this.revision.value += 1;
    }
  }

  private signature(manifest: WebPluginManifest): string {
    return `${manifest.revision}:${manifest.webRevision ?? ""}:${manifest.webAssetUrl ?? ""}:${manifest.styleAssetUrl ?? ""}`;
  }

  private async activate(manifest: WebPluginManifest, notify: boolean): Promise<void> {
    const record: ActivePlugin = {
      manifest,
      signature: this.signature(manifest),
      instanceId: this.currentScopeInstanceId(),
      scope: effectScope(),
      cleanups: [],
      registrations: [],
      timelineCards: [],
      commands: [],
      settingsSections: [],
      rootApp: null,
      disposed: false,
    };
    this.active.set(manifest.id, record);
    this.failures.value = this.failures.value.filter((failure) => failure.pluginId !== manifest.id);
    try {
      if (manifest.styleAssetUrl) {
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = `${manifest.styleAssetUrl}?v=${manifest.webRevision ?? manifest.revision}`;
        link.dataset.xacpxPlugin = manifest.id;
        document.head.append(link);
        record.cleanups.push(() => link.remove());
      }
      const url = `${manifest.webAssetUrl}?v=${manifest.webRevision ?? manifest.revision}`;
      const module = await record.scope.run(() => this.loadModule(url));
      if (this.active.get(manifest.id) !== record || this.disposed) {
        this.disposeRecord(record);
        return;
      }
      await record.scope.run(() => module?.activate?.(this.uiFor(record)));
      if (this.active.get(manifest.id) !== record || this.disposed) {
        this.disposeRecord(record);
        return;
      }
      if (notify) this.toast(`${manifest.name} loaded`, { pluginId: manifest.id, action: { label: "Disable", run: () => { void this.disable(manifest.id); } } });
    } catch (error) {
      if (this.active.get(manifest.id) === record) {
        this.deactivate(manifest.id);
        this.failures.value = [...this.failures.value, { pluginId: manifest.id, message: errorText(error) }];
      } else {
        this.disposeRecord(record);
      }
    }
    this.revision.value += 1;
  }

  deactivate(pluginId: string): void {
    const record = this.active.get(pluginId);
    if (!record) return;
    this.active.delete(pluginId);
    if (this.rootApp.value?.pluginId === pluginId) this.rootApp.value = null;
    this.disposeRecord(record);
  }

  private disposeRecord(record: ActivePlugin): void {
    if (record.disposed) return;
    record.disposed = true;
    this.completionRegistry.unregisterOwner(record.manifest.id);
    for (const registration of record.registrations) {
      const list = this.channels.get(registration.key);
      if (list) this.channels.set(registration.key, list.filter((entry) => entry !== registration));
      for (const cleanups of registration.runs.values()) {
        for (const cleanup of cleanups) {
          try { cleanup(); } catch (error) { console.error("plugin cleanup failed", error); }
        }
      }
      registration.runs.clear();
    }
    for (const card of record.timelineCards) this.removeTimelineCard(card);
    for (const command of record.commands) this.removeCommand(command);
    for (const section of record.settingsSections) this.removeSettingsSection(section);
    for (const cleanup of record.cleanups.reverse()) {
      try { cleanup(); } catch (error) { console.error("plugin cleanup failed", error); }
    }
    try { record.scope.stop(); } catch (error) { console.error("plugin scope stop failed", error); }
    this.views.value = this.views.value.filter((view) => this.viewOwners.get(view.id) !== record);
    for (const [id, owner] of this.viewOwners) if (owner === record) this.viewOwners.delete(id);
    if (this.activeView.value && !this.views.value.some((view) => view.id === this.activeView.value)) this.activeView.value = null;
    // A superseded record (same plugin id re-activated on the new instance) must
    // not clear the new record's drawer or toasts when it is disposed late.
    const superseded = this.active.get(record.manifest.id) !== undefined
      && this.active.get(record.manifest.id) !== record;
    if (!superseded && this.drawer.value?.pluginId === record.manifest.id) this.drawer.value = null;
    if (!superseded) {
      const removedToasts = this.toasts.value.filter((toast) => toast.pluginId === record.manifest.id);
      this.toasts.value = this.toasts.value.filter((toast) => toast.pluginId !== record.manifest.id);
      for (const toast of removedToasts) {
        const timer = this.toastTimers.get(toast.id);
        if (timer) clearTimeout(timer);
        this.toastTimers.delete(toast.id);
      }
    }
    this.revision.value += 1;
  }

  private readonly viewOwners = new Map<string, ActivePlugin>();

  private register(record: ActivePlugin, key: string, render: PluginRender): void {
    if (record.disposed) return;
    const registration: Registration = { pluginId: record.manifest.id, key, render, runs: new Map() };
    const list = this.channels.get(key) ?? [];
    list.push(registration);
    this.channels.set(key, list);
    record.registrations.push(registration);
    this.revision.value += 1;
  }

  private uiFor(record: ActivePlugin): WorkbenchUI {
    return {
      slot: (name, render) => this.register(record, `slot:${name}`, render),
      override: (name, render) => this.register(record, `override:${name}`, render),
      messageRenderer: (kind, render) => this.register(record, `message:${kind}`, render),
      style: (css) => {
        if (record.disposed) return;
        const style = document.createElement("style");
        style.dataset.xacpxPlugin = record.manifest.id;
        style.textContent = css;
        document.head.append(style);
        record.cleanups.push(() => style.remove());
      },
      registerView: (id, view) => {
        if (record.disposed) return;
        const registered = { ...view, id };
        this.viewOwners.set(id, record);
        this.views.value = [...this.views.value.filter((entry) => entry.id !== id), registered];
        this.revision.value += 1;
      },
      openDrawer: (title, render) => {
        if (record.disposed) return;
        const id = ++this.nextDrawer;
        this.register(record, `drawer:${id}`, render);
        this.drawer.value = { id, title, pluginId: record.manifest.id };
        this.revision.value += 1;
      },
      toast: (message, options) => {
        if (record.disposed) return;
        this.toast(message, { ...options, pluginId: record.manifest.id });
      },
      rpc: (name, input) => {
        if (record.disposed) return Promise.reject(new Error(`plugin ${record.manifest.id} is disposed`));
        return this.store.rpc(name, input);
      },
      on: (event, fn) => {
        if (record.disposed) return () => {};
        return this.on(event, fn, record);
      },
      getState: () => this.getState(),
      effect: (cleanup) => {
        if (record.disposed) {
          try { cleanup(); } catch (error) { console.error("plugin cleanup failed", error); }
          return;
        }
        record.cleanups.push(cleanup);
      },
      replaceApp: (render) => {
        if (record.disposed) return;
        const previous = this.rootApp.value;
        if (previous) {
          const owner = this.active.get(previous.pluginId);
          if (owner) owner.rootApp = null;
        }
        const takeover = { pluginId: record.manifest.id, render };
        record.rootApp = takeover;
        this.rootApp.value = takeover;
        this.revision.value += 1;
      },
      registerThreadKind: (registration) => {
        if (this.safeMode || record.disposed) return () => {};
        const unregister = this.kindRegistry.register(
          // A plugin contribution outweighs a built-in by default. An explicit
          // priority can opt into the lexical tie-break instead.
          { ...registration, priority: registration.priority ?? 10 },
          record.manifest.id,
        );
        record.cleanups.push(unregister);
        this.revision.value += 1;
        return unregister;
      },
      registerTimelineCard: (card) => {
        if (this.safeMode || record.disposed) return () => {};
        const entry: TimelineCardRecord = {
          ...card,
          pluginId: record.manifest.id,
          order: ++this.nextTimelineCardOrder,
          runs: new Map(),
        };
        this.timelineCards.push(entry);
        record.timelineCards.push(entry);
        this.revision.value += 1;
        return () => this.removeTimelineCard(entry);
      },
      registerCompletionProvider: (registration) => {
        if (this.safeMode || record.disposed) return () => {};
        const unregister = this.completionRegistry.register(record.manifest.id, registration);
        record.cleanups.push(unregister);
        this.revision.value += 1;
        return unregister;
      },
      registerCommand: (command) => this.registerCommand(record, command),
      registerQuickAction: (action) => this.registerQuickAction(record, action),
      registerSettingsSection: (section) => this.registerSettingsSection(record, section),
      registerComposerGhostSuggestion: (registration) => this.registerComposerGhostSuggestion(record, registration),
    };
  }

  private registerCommand(record: ActivePlugin, command: WorkbenchCommandRegistration): () => void {
    if (this.safeMode || record.disposed) return () => {};
    if (!command?.id || !command.label || typeof command.run !== "function") return () => {};
    // Re-registering an id from the same plugin replaces its previous entry by
    // identity, while a hot reload still removes the whole owner atomically.
    for (const previous of [...record.commands]) {
      if (previous.id === command.id) this.removeCommand(previous);
    }
    const entry: WorkbenchCommandEntry = {
      ...command,
      keywords: command.keywords ? [...command.keywords] : undefined,
      pluginId: record.manifest.id,
      order: ++this.nextCommandOrder,
    };
    record.commands.push(entry);
    this.commands.value = [...this.commands.value, entry];
    this.revision.value += 1;
    return () => this.removeCommand(entry);
  }

  private removeCommand(command: WorkbenchCommandEntry): void {
    if (!this.commands.value.includes(command)) return;
    this.commands.value = this.commands.value.filter((entry) => entry !== command);
    const record = this.active.get(command.pluginId);
    if (record) record.commands = record.commands.filter((entry) => entry !== command);
    this.revision.value += 1;
  }

  /** Sorted, condition-filtered commands for the palette. Predicate failures are isolated. */
  visibleCommands(state: WorkbenchState): WorkbenchCommandEntry[] {
    return this.commands.value
      .filter((command) => {
        if (!command.when) return true;
        try {
          return command.when(state) === true;
        } catch (error) {
          console.warn(`plugin command ${command.pluginId}/${command.id} predicate failed`, error);
          return false;
        }
      })
      .slice()
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.order - right.order);
  }

  private registerSettingsSection(record: ActivePlugin, section: SettingsSectionRegistration): () => void {
    if (this.safeMode || record.disposed) return () => {};
    if (!section?.id || !section.label || typeof section.render !== "function") return () => {};
    // Re-registering an id from the same plugin replaces its previous entry by
    // identity, while a hot reload still removes the whole owner atomically.
    for (const previous of [...record.settingsSections]) {
      if (previous.id === section.id) this.removeSettingsSection(previous);
    }
    const entry: SettingsSectionEntry = {
      ...section,
      pluginId: record.manifest.id,
      orderSeq: ++this.nextSettingsSectionOrder,
    };
    record.settingsSections.push(entry);
    this.settingsSections.value = [...this.settingsSections.value, entry];
    this.revision.value += 1;
    return () => this.removeSettingsSection(entry);
  }

  private removeSettingsSection(section: SettingsSectionEntry): void {
    if (!this.settingsSections.value.includes(section)) return;
    this.settingsSections.value = this.settingsSections.value.filter((entry) => entry !== section);
    const record = this.active.get(section.pluginId);
    if (record) record.settingsSections = record.settingsSections.filter((entry) => entry !== section);
    this.revision.value += 1;
  }

  /** Sections for one settings group, condition-filtered and stably sorted. A throwing
   *  `when` hides only its own section; official and third-party plugins share this path. */
  visibleSettingsSections(group: SettingsSectionGroup, state: WorkbenchState): SettingsSectionEntry[] {
    return this.settingsSections.value
      .filter((section) => section.group === group)
      .filter((section) => {
        if (!section.when) return true;
        try {
          return section.when(state) === true;
        } catch (error) {
          console.warn(`plugin settings section ${section.pluginId}/${section.id} predicate failed`, error);
          return false;
        }
      })
      .slice()
      .sort((left, right) => (left.order ?? 0) - (right.order ?? 0)
        || left.id.localeCompare(right.id)
        || left.orderSeq - right.orderSeq);
  }

  /** Live nav badge for a section; a throwing badge hides only the badge. */
  settingsSectionBadge(section: SettingsSectionEntry): string | number | undefined {
    if (!section.badge) return undefined;
    try {
      const value = section.badge();
      return value === undefined || value === "" ? undefined : value;
    } catch (error) {
      console.warn(`plugin settings section ${section.pluginId}/${section.id} badge failed`, error);
      return undefined;
    }
  }

  /** Render one registered settings section into a host-owned element. Render failures
   *  are replaced with the standard error card and never break the settings page. */
  renderSettingsSection(section: SettingsSectionEntry, el: HTMLElement, ctx: PluginRenderContext): () => void {
    el.replaceChildren();
    const mount = document.createElement("div");
    mount.className = "xacpx-plugin-mount";
    mount.dataset.plugin = section.pluginId;
    mount.dataset.settingsSection = section.id;
    el.append(mount);
    const run: Array<() => void> = [];
    let done = false;
    try {
      const cleanup = section.render(mount, ctx);
      if (typeof cleanup === "function") {
        run.push(() => { if (done) return; done = true; cleanup(); });
      }
    } catch (error) {
      mount.replaceChildren(errorCard(section.pluginId, error, this));
    }
    return () => {
      for (const cleanup of run.reverse()) {
        try { cleanup(); } catch (error) { console.error("plugin settings section cleanup failed", error); }
      }
      mount.remove();
    };
  }

  /** Run a palette command without letting a plugin failure break the panel. */
  async runCommand(command: WorkbenchCommandEntry, ctx: PluginRenderContext): Promise<boolean> {
    if (this.safeMode || this.disposed || !this.commands.value.includes(command)) return false;
    try {
      await command.run({ ...ctx, state: this.getState() });
      return true;
    } catch (error) {
      console.error(`plugin command ${command.pluginId}/${command.id} failed`, error);
      this.failures.value = [...this.failures.value, { pluginId: command.pluginId, message: errorText(error) }];
      this.toast(`Plugin command “${command.label}” failed`, { pluginId: command.pluginId, tone: "error" });
      return false;
    }
  }

  private registerQuickAction(record: ActivePlugin, action: QuickActionRegistration): () => void {
    if (this.safeMode || record.disposed) return () => {};
    if (!action?.id || !action.label || typeof action.text !== "string") return () => {};
    // Official activations start below plugin contributions so a third-party
    // registration can take over the same id; an explicit priority wins either way.
    const unregister = this.quickActionRegistry.register(record.manifest.id, action, record.manifest.builtinUi ? 0 : 10);
    record.cleanups.push(unregister);
    this.revision.value += 1;
    return unregister;
  }

  private registerComposerGhostSuggestion(record: ActivePlugin, registration: GhostSuggestionRegistration): () => void {
    if (this.safeMode || record.disposed) return () => {};
    const unregister = this.composerGhostRegistry.register(record.manifest.id, registration, record.manifest.builtinUi ? 0 : 10);
    record.cleanups.push(unregister);
    // Deliberately NO host revision bump: the ghost registry already carries
    // its own reactive revision for composer consumers. Bumping the global
    // host revision here made every settings card body remount (and re-read
    // its machine) whenever the prediction activation merely registered or
    // unregistered — an observable side effect with no settings meaning.
    return unregister;
  }

  /** The winning ghost provider for a composer context, if any. */
  ghostSuggestionWinner(ctx: GhostSuggestionContext) {
    return this.composerGhostRegistry.winner(ctx);
  }

  /** Chips for the current workbench state. The composer reads the registry
directly, optionally applying this thread's pinned implementation choices. */
  visibleQuickActions(state: WorkbenchState = this.getState(), choices?: Readonly<Record<string, QuickActionChoice>>): QuickActionEntry[] {
    return this.quickActionRegistry.list(state, choices);
  }

  /** Every visible implementation of one action, best first. */
  quickActionProviders(id: string, state: WorkbenchState = this.getState()): QuickActionEntry[] {
    return this.quickActionRegistry.providers(id, state);
  }

  /** Actions that currently have more than one implementation: the chooser's entry point. */
  contestedQuickActionIds(state: WorkbenchState = this.getState()): string[] {
    return this.quickActionRegistry.contestedIds(state);
  }

  private removeTimelineCard(card: TimelineCardRecord): void {
    const index = this.timelineCards.indexOf(card);
    if (index < 0) return;
    this.timelineCards.splice(index, 1);
    for (const cleanups of card.runs.values()) {
      for (const cleanup of cleanups.reverse()) {
        try { cleanup(); } catch (error) { console.error("plugin timeline cleanup failed", error); }
      }
    }
    card.runs.clear();
    this.revision.value += 1;
  }

  matchTimelineCard(event: ThreadEvent, ctx: TimelineCardContext): TimelineCardMatch | null {
    const candidates = this.timelineCards
      .slice()
      .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0) || left.order - right.order);
    for (const card of candidates) {
      try {
        if (card.match(event, ctx)) return card;
      } catch (error) {
        console.error("plugin timeline match failed", error);
      }
    }
    return null;
  }

  renderTimelineCard(card: TimelineCardMatch, el: HTMLElement, ctx: TimelineCardContext): () => void {
    const record = this.timelineCards.find((entry) => entry === card);
    if (!record) return () => {};
    el.replaceChildren();
    const mount = document.createElement("div");
    mount.className = "xacpx-plugin-mount xacpx-timeline-card-mount";
    mount.dataset.plugin = record.pluginId;
    mount.dataset.timelineCard = record.id;
    el.append(mount);
    const run: Array<() => void> = [];
    record.runs.set(mount, run);
    try {
      const cleanup = record.render(mount, ctx);
      if (typeof cleanup === "function") {
        let done = false;
        run.push(() => { if (done) return; done = true; cleanup(); });
      }
    } catch (error) {
      for (const cleanup of run.reverse()) {
        try { cleanup(); } catch (cleanupError) { console.error("plugin timeline cleanup failed", cleanupError); }
      }
      record.runs.delete(mount);
      mount.remove();
      throw error;
    }
    return () => {
      for (const cleanup of run.reverse()) {
        try { cleanup(); } catch (error) { console.error("plugin timeline cleanup failed", error); }
      }
      record.runs.delete(mount);
      mount.remove();
    };
  }

  private on(event: string, fn: (payload?: unknown) => void, record?: ActivePlugin): () => void {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(fn);
    this.listeners.set(event, listeners);
    const off = () => { listeners.delete(fn); };
    record?.cleanups.push(off);
    return off;
  }

  emit(event: string, payload?: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(payload);
  }

  subscribe(listener: (event: RealtimeEvent) => void): () => void {
    return this.store.subscribe((event) => {
      if (event.type === "plugin.changed") void this.refresh();
      listener(event);
    });
  }

  hasOverride(name: string, message = false): boolean {
    return (this.channels.get(message ? `message:${name}` : `override:${name}`)?.length ?? 0) > 0;
  }

  clearRootApp(pluginId?: string): void {
    if (pluginId && this.rootApp.value?.pluginId !== pluginId) return;
    const current = this.rootApp.value;
    if (current) {
      const owner = this.active.get(current.pluginId);
      if (owner?.rootApp === current) owner.rootApp = null;
    }
    this.rootApp.value = null;
    this.revision.value += 1;
  }

  renderRoot(el: HTMLElement, ctx: PluginRenderContext): () => void {
    el.replaceChildren();
    const takeover = this.rootApp.value;
    if (!takeover) return () => {};
    const mount = document.createElement("div");
    mount.className = "xacpx-plugin-mount xacpx-root-app-mount";
    mount.dataset.plugin = takeover.pluginId;
    el.append(mount);
    let cleanup: (() => void) | undefined;
    let done = false;
    const fail = (error: unknown) => {
      if (done || this.rootApp.value !== takeover) return;
      this.clearRootApp(takeover.pluginId);
      this.failures.value = [...this.failures.value, { pluginId: takeover.pluginId, message: errorText(error) }];
    };
    try {
      const result = takeover.render(mount, ctx);
      if (result instanceof Promise) {
        void result.then((value) => {
          if (typeof value !== "function") return;
          if (!done && this.rootApp.value === takeover) cleanup = value;
          else value();
        }).catch(fail);
      } else if (typeof result === "function") {
        cleanup = result;
      }
    } catch (error) {
      fail(error);
    }
    return () => {
      if (done) return;
      done = true;
      try { cleanup?.(); } catch (error) { console.error("plugin root cleanup failed", error); }
      mount.remove();
    };
  }

  render(channel: "slot" | "message" | "view" | "drawer", name: string, el: HTMLElement, ctx: PluginRenderContext): () => void {
    el.replaceChildren();
    const keys = channel === "slot" ? [`slot:${name}`, `override:${name}`] : [`${channel}:${name}`];
    const registrations = keys.flatMap((key) => this.channels.get(key) ?? []);
    const cleanups: Array<() => void> = [];
    for (const registration of registrations) {
      const mount = document.createElement("div");
      mount.className = "xacpx-plugin-mount";
      mount.dataset.plugin = registration.pluginId;
      el.append(mount);
      const run: Array<() => void> = [];
      registration.runs.set(mount, run);
      try {
        const cleanup = registration.render(mount, ctx);
        if (typeof cleanup === "function") {
          let done = false;
          run.push(() => { if (done) return; done = true; cleanup(); });
        }
      } catch (error) {
        mount.replaceChildren(errorCard(registration.pluginId, error, this));
      }
      cleanups.push(() => {
        for (const cleanup of run.reverse()) cleanup();
        registration.runs.delete(mount);
        mount.remove();
      });
    }
    return () => {
      if (cleanups.length === 0) return;
      const pending = cleanups.splice(0).reverse();
      for (const cleanup of pending) cleanup();
      el.replaceChildren();
    };
  }

  toast(message: string, options: { duration?: number; pluginId?: string; tone?: PluginToast["tone"]; scope?: ThreadScope; key?: string; action?: { label: string; run: () => void } } = {}): void {
    if (options.key) {
      for (const existing of this.toasts.value) {
        if (existing.key !== options.key) continue;
        const existingTimer = this.toastTimers.get(existing.id);
        if (existingTimer) clearTimeout(existingTimer);
        this.toastTimers.delete(existing.id);
      }
      this.toasts.value = this.toasts.value.filter((toast) => toast.key !== options.key);
    }
    const id = ++this.nextToast;
    this.toasts.value = [...this.toasts.value, { id, text: message, ...options }];
    while (this.toasts.value.length > 24) {
      const evicted = this.toasts.value[0]!;
      this.toasts.value = this.toasts.value.slice(1);
      const timer = this.toastTimers.get(evicted.id);
      if (timer) clearTimeout(timer);
      this.toastTimers.delete(evicted.id);
    }
    const timer = setTimeout(() => this.dismissToast(id), options.duration ?? 4_000);
    this.toastTimers.set(id, timer);
  }

  dismissToast(id: number): void {
    const timer = this.toastTimers.get(id);
    if (timer) clearTimeout(timer);
    this.toastTimers.delete(id);
    this.toasts.value = this.toasts.value.filter((toast) => toast.id !== id);
  }

  runToastAction(id: number): void {
    const toast = this.toasts.value.find((entry) => entry.id === id);
    try {
      toast?.action?.run();
    } finally {
      this.dismissToast(id);
    }
  }

  setActiveView(id: string | null): void {
    this.activeView.value = id;
    this.emit("view:change", id);
  }

  closeDrawer(): void {
    this.drawer.value = null;
    this.revision.value += 1;
  }

  async disable(pluginId: string): Promise<void> {
    await this.onDisable?.(pluginId);
    await this.refresh();
  }

  async repair(pluginId: string, error: unknown): Promise<void> {
    await this.onRepair?.(pluginId, error);
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.active.keys()]) this.deactivate(id);
    for (const timer of this.toastTimers.values()) clearTimeout(timer);
    this.toastTimers.clear();
    this.listeners.clear();
    this.toasts.value = [];
    this.drawer.value = null;
    this.views.value = [];
    this.rootApp.value = null;
  }
}
