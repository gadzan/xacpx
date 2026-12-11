/**
 * Third-party example: composer quick actions.
 *
 * Everything here goes through the one public contract the official activations
 * use — `ui.registerQuickAction` — so nothing in this file is specific to this
 * plugin, and disabling it in the Plugin Center (or with
 * `/plugins disable composer-quick-actions-example`) removes every chip it
 * added and restores whatever official chip it took over.
 */

export function activate(ui) {
  // Two of its own recommended instructions.
  ui.registerQuickAction({
    id: "team:standup",
    label: "Daily standup",
    text: "Summarize what changed in this workspace today and list what still needs verification.",
    description: "Ask the agent for a standup summary of today's work",
    keywords: ["standup", "summary", "daily"],
    priority: 20,
  });
  ui.registerQuickAction({
    id: "team:review",
    label: "Review the diff",
    text: "Review the current diff for correctness gaps and missing evidence.",
    description: "Ask the agent to review the current diff",
    keywords: ["review", "diff", "audit"],
    priority: 20,
  });

  // Take over an official chip by reusing its id. A plugin registration outranks
  // a built-in one, so this label wins while the plugin is enabled and the
  // official label comes back as soon as it is disabled.
  ui.registerQuickAction({
    id: "core:help",
    label: "Team handbook",
    text: "/help",
    description: "Open the command reference this team maintains",
    keywords: ["handbook", "reference"],
    priority: 20,
    // Chip only while a Thread is open, which is the only time it can be used.
    when: (state) => state.activeScope !== null,
  });
}
