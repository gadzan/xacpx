import type { BuiltInPluginActivation } from "../thread/plugin-ui";
import { PLUGIN_ID } from "../thread/plugin-gate";
import { useThreadStore } from "../thread/store";
import AgentNetSection from "./AgentNetSection.vue";
import RemoteControlSection from "./RemoteControlSection.vue";
import UsageDashboardSection from "./UsageDashboardSection.vue";
import { vueSettingsRender } from "./machine-settings-render";

/**
 * Official machine settings travel through the same plugin host as remote
 * modules: WorkbenchShell activates them once, SettingsView only renders the
 * resulting machines-group sections.
 */
export function machineSettingsActivations(): BuiltInPluginActivation[] {
  const store = useThreadStore();
  return [
    {
      id: "xacpx.agent-net-ui",
      name: "Agent Net",
      // Gated by the backend block that actually serves these RPCs.
      pluginId: PLUGIN_ID.agentNet,
      activate: (ui) => {
        ui.registerSettingsSection({
          id: "agent-net",
          group: "machines",
          label: "Agent Net",
          description: "Peers, paths, invitations and cross-device messages for this instance.",
          order: 10,
          render: vueSettingsRender(ui, AgentNetSection, store),
        });
      },
    },
    {
      id: "xacpx.remote-control-ui",
      name: "Remote control",
      pluginId: PLUGIN_ID.remoteControl,
      activate: (ui) => {
        ui.registerSettingsSection({
          id: "remote-control",
          group: "machines",
          label: "Remote control",
          description: "Transport, takeover, clipboard and privacy policy for remote desktop sessions.",
          order: 20,
          render: vueSettingsRender(ui, RemoteControlSection, store),
        });
      },
    },
    {
      id: "xacpx.usage-dashboard-ui",
      name: "Usage dashboard",
      pluginId: PLUGIN_ID.usage,
      activate: (ui) => {
        ui.registerSettingsSection({
          id: "usage-dashboard",
          group: "usage",
          label: "Usage & quota",
          description: "Token usage, estimated cost and activity dashboards.",
          order: 10,
          render: vueSettingsRender(ui, UsageDashboardSection, store),
        });
      },
    },
  ];
}
