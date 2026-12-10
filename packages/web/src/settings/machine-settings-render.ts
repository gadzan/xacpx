import { createApp, type App, type Component } from "vue";
import { i18n } from "../i18n";
import { createPinia } from "pinia";
import type { PluginRender, PluginRenderContext, WorkbenchUI } from "../thread/plugin-ui";

/**
 * Mount a normal Vue settings component behind the native-DOM plugin render
 * contract. The component receives the host RPC surface explicitly, so every
 * card can degrade when its backend plugin is absent.
 */
export interface MachineSettingsStore {
  rpc: MachineSettingsRpc;
  loadRemoteInstances?: (includeOffline?: boolean) => Promise<unknown>;
  data?: { remoteInstances?: Array<{ instanceId: string; online: boolean }> };
}

export function vueSettingsRender(
  ui: WorkbenchUI,
  component: Component,
  store?: MachineSettingsStore,
  props: Record<string, unknown> = {},
): PluginRender {
  return (element: HTMLElement, ctx: PluginRenderContext) => {
    const app: App = createApp(component, {
      ...props,
      rpc: store?.rpc ?? ui.rpc,
      store,
      workbenchState: ctx.state,
    });
    app.use(i18n);
    app.use(createPinia());
    app.mount(element);
    return () => app.unmount();
  };
}

export interface MachineSettingsRpc {
  <T = unknown>(name: string, input?: unknown): Promise<T>;
}
