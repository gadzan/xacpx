// The composer-quick-actions example is a shipped .mjs plugin module. It has no
// published Web SDK types (packages/web's release surface is only resolveWebRoot),
// so this declaration exists purely so the web package's own tests can import the
// real example through the plugin loader's activate(ui) contract.
declare module "*examples/composer-quick-actions/web.mjs" {
  import type { WorkbenchUI } from "../thread/plugin-ui";
  export function activate(ui: WorkbenchUI): void;
}
