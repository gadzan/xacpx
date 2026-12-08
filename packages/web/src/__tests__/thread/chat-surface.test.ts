import { beforeEach, describe, expect, it } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { JsonValue } from "@ganglion/xacpx-relay-protocol";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { PluginUIHost, PLUGIN_UI_HOST_KEY, type WorkbenchUI } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeEvent } from "./helpers";
import timelineSource from "../../thread/ThreadTimeline.vue?raw";
import transcriptSource from "../../components/TranscriptRow.vue?raw";
import turnPartsSource from "../../components/TurnParts.vue?raw";

const scope = { instanceId: "i1", threadId: "t1" };
const state = { safeMode: false, activeScope: scope, activeView: null, locale: "en", theme: "dark" as const };

function trace(turnId: string, memberId: string | undefined, seq: number, stream: Record<string, unknown>) {
  return makeEvent("t1", seq, {
    kind: "trace",
    turnId,
    ...(memberId ? { memberId } : {}),
    payload: { stream: stream as unknown as JsonValue },
  });
}

function reply(turnId: string, memberId: string | undefined, seq: number, text: string) {
  return makeEvent("t1", seq, {
    kind: "message",
    turnId,
    ...(memberId ? { memberId } : {}),
    payload: { text, role: "assistant", ...(memberId ? { speaker: memberId } : {}) },
  });
}

function manifest() {
  return {
    id: "web",
    name: "Web plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/web/web/asset.js",
    rpcs: [],
  };
}

function pluginHost(activate: (ui: WorkbenchUI) => void): PluginUIHost {
  const fake = fakeClient({
    "plugins.list": () => ({ plugins: [manifest()] }),
    "plugin.market.catalog": () => ({ plugins: [] }),
  });
  const store = createThreadEngine(fake.client);
  return new PluginUIHost({ store, safeMode: false, getState: () => state, loadModule: async () => ({ activate }) });
}

beforeEach(() => { setActivePinia(createPinia()); });

describe("Chat surface turn grouping", () => {
  it("shares one avatar between process and final reply in the same turn", () => {
    const events = [
      trace("turn-1", "member-a", 1, { type: "prompt.segment", text: "Let me inspect." }),
      trace("turn-1", "member-a", 2, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read file", kind: "read", status: "success" } }),
      reply("turn-1", "member-a", 3, "Done."),
    ];
    const wrapper = mount(ThreadTimeline, { props: { events, kind: "group" } });

    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.find('[data-test="turn-parts"]').exists()).toBe(true);
    expect(replies[0]!.text()).toContain("Let me inspect.");
    expect(replies[0]!.text()).toContain("Done.");
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(1);
  });

  it("keeps the group together when a running process settles into the reply", async () => {
    const process = trace("turn-1", "member-a", 1, { type: "prompt.thought", text: "Checking the diff." });
    const wrapper = mount(ThreadTimeline, { props: { events: [process], kind: "group" } });
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(1);

    await wrapper.setProps({ events: [process, reply("turn-1", "member-a", 2, "All good.")] });
    await flushPromises();
    expect(wrapper.findAll('[data-test="timeline-agent-reply"]')).toHaveLength(1);
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="timeline-agent-reply"]').text()).toContain("All good.");
  });

  it("merges segmented reply messages from the same speaker", () => {
    const events = [
      trace("turn-1", "member-a", 1, { type: "prompt.segment", text: "Working." }),
      reply("turn-1", "member-a", 2, "First part."),
      reply("turn-1", "member-a", 3, "Second part."),
    ];
    const wrapper = mount(ThreadTimeline, { props: { events, kind: "group" } });

    const replies = wrapper.findAll('[data-test="timeline-agent-reply"]');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.text()).toContain("First part.");
    expect(replies[0]!.text()).toContain("Second part.");
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(1);
  });

  it("starts a new avatar for each turn and each member", () => {
    const events = [
      trace("turn-a", "member-a", 1, { type: "prompt.segment", text: "A process." }),
      reply("turn-a", "member-a", 2, "A reply."),
      trace("turn-a", "member-b", 3, { type: "prompt.segment", text: "B process." }),
      reply("turn-a", "member-b", 4, "B reply."),
      trace("turn-b", "member-a", 5, { type: "prompt.segment", text: "C process." }),
      reply("turn-b", "member-a", 6, "C reply."),
    ];
    const wrapper = mount(ThreadTimeline, { props: { events, kind: "group" } });

    expect(wrapper.findAll('[data-test="timeline-agent-reply"]')).toHaveLength(3);
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(3);
    expect(wrapper.text()).toContain("A reply.");
    expect(wrapper.text()).toContain("B reply.");
    expect(wrapper.text()).toContain("C reply.");
  });

  it("does not merge a plugin-card-owned process into the native reply", async () => {
    const process = trace("turn-1", "member-a", 1, { type: "prompt.tool_event", event: { toolCallId: "tool-1", title: "Read", kind: "read", status: "success" } });
    const host = pluginHost((ui) => {
      ui.registerTimelineCard({
        id: "process-card",
        priority: 5,
        match: (event) => event.id === process.id,
        render: (element) => { element.textContent = "Plugin process"; },
      });
    });
    await host.refresh();
    const wrapper = mount(ThreadTimeline, {
      props: { events: [process, reply("turn-1", "member-a", 2, "Native reply")], kind: "group" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.get('[data-test="plugin-timeline-card"]').text()).toContain("Plugin process");
    const replyRow = wrapper.get('[data-test="timeline-agent-reply"]');
    expect(replyRow.find('[data-test="turn-parts"]').exists()).toBe(false);
    expect(replyRow.text()).toContain("Native reply");
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(1);
    host.dispose();
  });

  it("keeps timeline slots and message actions on the merged turn row", async () => {
    const host = pluginHost((ui) => {
      ui.slot("timeline.before", (element) => { element.textContent = "before"; });
      ui.slot("timeline.message-actions", (element) => { element.textContent = "plugin action"; });
      ui.slot("timeline.after", (element) => { element.textContent = "after"; });
      ui.slot("timeline.footer", (element) => { element.textContent = "footer"; });
    });
    await host.refresh();
    const wrapper = mount(ThreadTimeline, {
      props: {
        events: [
          trace("turn-1", "member-a", 1, { type: "prompt.segment", text: "Process." }),
          reply("turn-1", "member-a", 2, "Reply."),
        ],
        kind: "group",
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.findAll('[data-test="timeline-agent-reply"]')).toHaveLength(1);
    const meta = wrapper.get('[data-test="timeline-meta"]');
    expect(meta.findAll('[data-plugin-slot="timeline.message-actions"]').length).toBeGreaterThan(0);
    expect(meta.text()).toContain("plugin action");
    expect(wrapper.text()).toContain("before");
    expect(wrapper.text()).toContain("after");
    expect(wrapper.text()).toContain("footer");
    host.dispose();
  });

  it("keeps a message-renderer-owned reply independent from the process", async () => {
    const process = trace("turn-1", "member-a", 1, { type: "prompt.segment", text: "Process." });
    const host = pluginHost((ui) => {
      ui.messageRenderer("message", (element) => { element.textContent = "Plugin reply"; });
    });
    await host.refresh();
    const wrapper = mount(ThreadTimeline, {
      props: { events: [process, reply("turn-1", "member-a", 2, "Native reply")], kind: "group" },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();
    expect(wrapper.text()).toContain("Plugin reply");
    expect(wrapper.findAll('[data-test="timeline-agent-reply"]')).toHaveLength(2);
    expect(wrapper.findAll('[data-avatar-key="row"]')).toHaveLength(2);
    host.dispose();
  });

  it("renders an own message exactly once", () => {
    const wrapper = mount(ThreadTimeline, {
      props: { events: [makeEvent("t1", 1, { payload: { text: "Only once", role: "user" } })], kind: "session" },
    });
    expect(wrapper.findAll('[data-test="timeline-user-bubble"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="timeline-user-message"]').text().match(/Only once/g)).toHaveLength(1);
  });

  it("keeps the mobile 44px action targets, selectable prose and bar inset contract", () => {
    expect(timelineSource).toContain("@media (max-width: 1023px), (pointer: coarse)");
    expect(timelineSource).toContain("width: 2.75rem");
    expect(timelineSource).toContain("height: 2.75rem");
    expect(timelineSource).toContain("var(--mobile-bar-inset, 0px)");
    expect(timelineSource).toContain("user-select: text");
    expect(transcriptSource).toContain("user-select: text");
    expect(turnPartsSource).toContain("user-select: text");
  });
});
