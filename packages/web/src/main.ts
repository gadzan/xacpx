import { createApp } from "vue";
import { createPinia } from "pinia";
import { registerSW } from "virtual:pwa-register";
import { registerPwa } from "./lib/pwa-update";
import App from "./App.vue";
import { router } from "./router";
import { i18n } from "./i18n";
import { useLocaleStore } from "./stores/locale";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "./style.css";

const app = createApp(App).use(createPinia()).use(router).use(i18n);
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
