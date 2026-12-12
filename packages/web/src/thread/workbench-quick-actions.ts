import type { BuiltInPluginActivation } from "./plugin-ui";

/**
 * Official recommended commands for the composer. They register through
 * `ui.registerQuickAction` — the same public contract a third-party plugin
 * uses — and every chip writes a real slash command that the kernel already
 * executes, so no new command surface is invented here.
 */
export function quickActionActivations(): BuiltInPluginActivation[] {
  return [
    {
      id: "xacpx.quick-actions-ui",
      name: "Recommended commands",
      activate: (ui) => {
        ui.registerQuickAction({
          id: "core:status",
          label: "/status",
          text: "/status",
          description: "Show the bound thread, queue and runtime health",
          priority: 0,
        });
        ui.registerQuickAction({
          id: "core:help",
          label: "/help",
          text: "/help",
          description: "List every command this instance accepts",
          priority: 0,
        });
        ui.registerQuickAction({
          id: "core:plugins",
          label: "/plugins list",
          text: "/plugins list",
          description: "Show installed plugins and which ones are enabled",
          priority: 0,
        });
      },
    },
  ];
}
