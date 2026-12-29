import { createApp, watch } from "vue";
import { createPinia } from "pinia";
import { registerSW } from "virtual:pwa-register";
import { registerPwa } from "./lib/pwa-update";
import App from "./App.vue";
import { router } from "./router";
import { i18n } from "./i18n";
import { useLocaleStore } from "./stores/locale";
import {
  ensureSharedPluginUIHost,
  PLUGIN_UI_HOST_KEY,
  type BuiltInPluginActivation,
} from "./thread/plugin-ui";
import { isPluginCapabilityEnabled } from "./thread/plugin-gate";
import { useThreadStore } from "./thread/store";
import { machineSettingsActivations } from "./settings/machine-settings";
import { quickActionActivations } from "./thread/workbench-quick-actions";
import { promptPredictionActivations } from "./workbench/prompt-prediction-activation";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./style.css";

const app = createApp(App).use(createPinia()).use(router).use(i18n);
const pluginHost = ensureSharedPluginUIHost({ getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: i18n.global.locale.value, theme: "light" }) });
app.provide(PLUGIN_UI_HOST_KEY, pluginHost);

/**
 * Boot-time built-in activations, re-applied whenever the plugin catalogue
 * changes.
 *
 * Every official card and chip declares the backend block it belongs to, so one
 * filter decides all of them: no card stays mounted for a disabled plugin, and
 * no polling or per-card probe is needed. `isEnabled` is the permissive gate —
 * until the first `plugins.list` lands everything stays up, so the first frame
 * is not a flash of empty settings, and a failed refresh keeps the last frame
 * instead of unmounting the whole settings page.
 */
const store = useThreadStore();
const allBuiltInActivations: BuiltInPluginActivation[] = [...machineSettingsActivations(), ...quickActionActivations(), ...promptPredictionActivations()];
pluginHost.setBuiltInActivations(allBuiltInActivations);

/**
 * Re-apply the gate whenever the answered catalogue changes.
 *
 * The key is the catalogue itself, not a mutation count: one watcher covers all
 * four triggers (the first `plugins.list`, a `plugin.changed` frame, a local
 * toggle through `setPlugin`, and an instance switch), and a stream of terminal
 * output or token deltas re-runs nothing. `syncBuiltInPlugins` is a diff, so
 * even a burst of toggles never double-mounts a card.
 */
const gateKey = (): string => {
  const registry = store.pluginRegistryFor();
  return `${registry.loaded ? 1 : 0}|${registry.known.size}|${[...registry.enabled].sort().join(",")}`;
};
watch(gateKey, () => {
  void pluginHost.resyncBuiltInPlugins(
    (pluginId) => isPluginCapabilityEnabled(store.pluginRegistryFor(), pluginId),
  );
}, { immediate: true });

// Instantiate the locale store so the persisted/detected locale is applied to
// i18n before mount (mirrors how the theme store applies on construction).
useLocaleStore();
app.mount("#app");

// Register the service worker in prompt mode. A new shell is prepared in the
// background, but the open workbench is never silently reloaded: update readiness
// is exposed as `xacpx:pwa-update-ready` and `data-pwa-update-ready="true"`.
// No-ops in dev and where service workers are unsupported or the page is not in
// a secure context (HTTP over LAN). Once registered, poll for a new worker on an
// interval and whenever the tab regains focus.
registerPwa(registerSW);

// Push-subscription ownership stays with auth.login()/fetchMe(); an
// unauthenticated page load must not rebind a subscription to an unknown account.
