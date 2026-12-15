import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import type { WorkItem } from "@ganglion/xacpx-relay-protocol";
import ThreadSidebarRow from "../../components/ThreadSidebarRow.vue";
import ThreadSidebar from "../../thread/ThreadSidebar.vue";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type WebPluginManifest } from "../../thread/plugin-ui";
import { createThreadEngine } from "../../thread/store";
import { fakeClient, makeEvent, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
  localStorage.clear();
});

const store = createThreadEngine(fakeClient({}).client);
const rowSource = readFileSync(`${process.cwd()}/src/components/ThreadSidebarRow.vue`, "utf8");

async function mountRow(overrides: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = mount(ThreadSidebarRow, {
    props: {
      instanceId: "i1",
      thread: makeThread({ id: "row-thread", title: "Row thread", kind: "session", workspaceId: "w1" }),
      store,
      active: false,
      pinned: false,
      kindLabel: "Session",
      unread: 0,
      needsYou: 0,
      running: false,
      renaming: false,
      renameDraft: "",
      deleteConfirm: false,
      locale: "en",
      ...overrides,
    },
  });
  wrappers.push(wrapper);
  return wrapper;
}

function sidebarSetup() {
  const idle = makeThread({
    id: "session-idle",
    title: "Idle session",
    kind: "session",
    workspaceId: "w1",
    executionDriver: "codex",
    updatedAt: "2026-12-02T00:00:00.000Z",
    nextSeq: 1,
  });
  const hot = makeThread({
    id: "session-hot",
    title: "Hot session",
    kind: "session",
    workspaceId: "w1",
    executionDriver: "codex",
    updatedAt: "2026-12-05T00:00:00.000Z",
    nextSeq: 1,
  });
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1", { online: true, name: "Laptop" })] }),
    "threads.list": (input) => ((input as { kind?: string }).kind === "session" ? { items: [idle, hot] } : { items: [] }),
    "workspaces.list": () => ({ workspaces: [{ ...makeWorkspace("w1"), name: "repo" }] }),
    "interactions.list": () => ({ interactions: [] }),
    "turns.queue.list": () => ({ items: [queuedItem(hot.id)] }),
  });
  return { store: createThreadEngine(fake.client), fake };
}

function queuedItem(threadId: string): WorkItem {
  return {
    id: `queue-${threadId}`,
    threadId,
    turnId: `turn-${threadId}`,
    kind: "assignment",
    state: "queued",
    dependsOn: [],
    attempt: 0,
    revision: 1,
  };
}

async function mountSidebar(setup = sidebarSetup(), global: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = mount(ThreadSidebar, { props: { store: setup.store }, global });
  wrappers.push(wrapper);
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function manifest(): WebPluginManifest {
  return {
    id: "sidebar-polish-plugin",
    name: "Sidebar polish plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/sidebar-polish-plugin/web/asset.js",
    rpcs: [],
  };
}

describe("ThreadSidebarRow trailing status", () => {
  it("keeps exactly one status in the slot, running ahead of everything else", async () => {
    const wrapper = await mountRow({ running: true, needsYou: 2, unread: 5, queued: true });

    expect(wrapper.get('[data-test="thread-status-running"]').attributes("aria-label")).toBe("Running");
    expect(wrapper.get('[data-test="thread-status-running"]').attributes("title")).toBe("Running");
    expect(wrapper.find('[data-test="live-turn-row"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="needs-you-badge"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-status-queued"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="unread-badge"]').exists()).toBe(false);
  });

  it("lets a pending approval own the slot over queued input and unread history", async () => {
    const wrapper = await mountRow({ needsYou: 2, unread: 5, queued: true });

    const dot = wrapper.get('[data-test="needs-you-badge"]');
    expect(dot.attributes("aria-label")).toBe("Needs You: 2");
    expect(dot.attributes("title")).toBe("Needs You: 2");
    expect(dot.classes()).toContain("thread-row-status-dot");
    expect(wrapper.find('[data-test="thread-status-queued"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="unread-badge"]').exists()).toBe(false);
  });

  it("shows queued input as a static dashed ring so idle-with-work never looks like unread", async () => {
    const wrapper = await mountRow({ queued: true, unread: 5, locale: "zh" });

    const queued = wrapper.get('[data-test="thread-status-queued"]');
    expect(queued.attributes("aria-label")).toBe("排队中");
    expect(queued.find("svg").exists()).toBe(true);
    expect(wrapper.find('[data-test="unread-badge"]').exists()).toBe(false);
  });

  it("falls back to a compact unread count and renders nothing when the row is quiet", async () => {
    const unread = await mountRow({ unread: 5 });
    expect(unread.get('[data-test="unread-badge"]').text()).toBe("5");
    expect(unread.get('[data-test="unread-badge"]').attributes("aria-label")).toBe("Unread events: 5");
    unread.unmount();

    const quiet = await mountRow();
    expect(quiet.get('[data-test="thread-row-badges"]').text()).toBe("");
  });

  it("keeps the selected row's semantic dot instead of inverting it with the row foreground", async () => {
    const wrapper = await mountRow({ active: true, needsYou: 1 });

    expect(wrapper.classes()).toContain("active");
    expect(wrapper.find('[data-test="thread-row-badges"] [data-test="needs-you-badge"]').exists()).toBe(true);
    expect(rowSource).not.toContain(".thread-row.active .thread-row-status-dot");
    expect(rowSource).toContain("background: var(--warning)");
  });
});

describe("ThreadSidebarRow motion and geometry", () => {
  it("spins the running ring only when motion is allowed", () => {
    expect(rowSource).toContain("@keyframes thread-row-spin");
    expect(rowSource).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.thread-row-spinner svg \{ animation: none; \}/);
  });

  it("selects with a soft fill and no border or shadow, so the row never changes size", () => {
    const active = rowSource.match(/\.thread-row\.active \{([^}]*)\}/)?.[1] ?? "";
    expect(active).toContain("box-shadow: none;");
    expect(active).toContain("background: color-mix(in srgb, var(--fg) 8%, transparent)");
    expect(active).toContain("border-radius: 8px;");
    expect(active).not.toContain("--hairline-strong");
    expect(active).not.toContain("--shadow-select");
    expect(active).not.toContain("border:");
    const title = rowSource.match(/\.thread-row\.active \.thread-row-title \{([^}]*)\}/)?.[1] ?? "";
    expect(title).toContain("font-weight: 500;");
    expect(title).toContain("color: var(--fg);");
    const gridActive = rowSource.match(/\.thread-row-grid\.active \{([^}]*)\}/)?.[1] ?? "";
    expect(gridActive).toContain("background: transparent;");
    expect(gridActive).toContain("box-shadow: none;");
    expect(rowSource).not.toContain("min-height: 5.25rem");

    const base = rowSource.match(/\.thread-row \{([^}]*)\}/)?.[1] ?? "";
    expect(base).toContain("border: 0;");
  });

  it("draws the keyboard focus ring inside the row as well", () => {
    const focus = rowSource.match(/\.thread-row-main:focus-visible \{([^}]*)\}/)?.[1] ?? "";
    expect(focus).toContain("box-shadow: inset 0 0 0 2px");
    expect(focus).toContain("outline: none;");
  });

  it("keeps the mobile row, thumb-sized menu and row slots untouched", () => {
    expect(rowSource).toContain("min-height: 3.25rem;");
    expect(rowSource).toContain("width: 2.75rem;");
    expect(rowSource).toContain("height: 2.75rem;");
    expect(rowSource).toContain('display: flex;\n    opacity: 1;');
  });

  it("keeps compact grid avatars background-free on hover, with a restrained scale, active ring, and reduced-motion fallback", () => {
    expect(rowSource).toMatch(/\.thread-row-grid:hover \{ background: transparent; \}/);
    expect(rowSource).toMatch(/\.thread-row-grid-main:hover \{ background: transparent; \}/);
    expect(rowSource).toContain("@media (hover: hover) and (prefers-reduced-motion: no-preference)");
    expect(rowSource).toContain("transform: scale(1.06);");
    expect(rowSource).toMatch(/\.thread-row-grid\.active \.thread-row-grid-avatar \{([^}]*)\}/);
    const activeAvatar = rowSource.match(/\.thread-row-grid\.active \.thread-row-grid-avatar \{([^}]*)\}/)?.[1] ?? "";
    expect(activeAvatar).toContain("box-shadow: 0 0 0 2px var(--bg), 0 0 0 3.5px");
    expect(rowSource).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.thread-row-grid-avatar \{ transition: none; \}/);
    expect(rowSource).not.toContain("minmax(4.25rem");
    expect(rowSource).toContain("width: 2rem;");
    expect(rowSource).toContain("height: 2rem;");
  });

  it("tightens list rows and session glyphs without shrinking the mobile tap target", () => {
    const base = rowSource.match(/\.thread-row \{([^}]*)\}/)?.[1] ?? "";
    expect(base).toContain("border-radius: 8px;");
    expect(base).toContain("padding: 0.0625rem 1.75rem 0.0625rem 0.0625rem;");
    const main = rowSource.match(/(?:^|\n)\.thread-row-main \{([^}]*)\}/)?.[1] ?? "";
    expect(main).toContain("padding: 0.3125rem 0.375rem;");
    const glyph = rowSource.match(/\.thread-row-session-glyph \{([^}]*)\}/)?.[1] ?? "";
    expect(glyph).toContain("width: 1.75rem;");
    expect(glyph).toContain("height: 1.75rem;");
    expect(glyph).toContain("background: transparent;");
    expect(rowSource).toContain("min-height: 3.25rem;");
  });
});

describe("ThreadSidebar folded groups and overrides", () => {
  it("folds idle rows away but keeps running, waiting and unread rows visible", async () => {
    const setup = sidebarSetup();
    const wrapper = await mountSidebar(setup);

    setup.fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "session-hot",
      seq: 4,
      event: makeEvent("session-hot", 4, { kind: "lifecycle", turnId: "turn-hot", payload: { attemptId: "attempt-hot" } }),
    });
    await nextTick();

    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1"]').trigger("click");
    await nextTick();

    const folded = wrapper.get('[data-test="collapsed-attention"]');
    expect(folded.attributes("data-group-key")).toBe("w1");
    expect(folded.find('[data-test="thread-row-session-hot"]').exists()).toBe(true);
    expect(folded.find('[data-test="thread-row-session-idle"]').exists()).toBe(false);
    expect(folded.find('[data-test="thread-status-running"]').exists()).toBe(true);

    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1"]').trigger("click");
    await nextTick();
    expect(wrapper.find('[data-test="collapsed-attention"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-row-session-idle"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-row-session-hot"]').exists()).toBe(true);
  });

  it("still hands folded attention rows to row-badge plugins", async () => {
    const setup = sidebarSetup();
    const host = new PluginUIHost({
      store: setup.store,
      safeMode: false,
      getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
      loadModule: async () => ({
        activate(ui) {
          ui.override("sidebar.row.badges", (el) => {
            el.dataset.test = "plugin-row-badge";
            el.textContent = "Plugin badge";
          });
        },
      }),
    });
    await host.sync([manifest()]);
    const wrapper = await mountSidebar(setup, { provide: { [PLUGIN_UI_HOST_KEY]: host } });

    setup.fake.emit({
      type: "thread.event",
      instanceId: "i1",
      threadId: "session-hot",
      seq: 4,
      event: makeEvent("session-hot", 4, { kind: "lifecycle", turnId: "turn-hot", payload: { attemptId: "attempt-hot" } }),
    });
    await nextTick();
    await wrapper.get('[data-test="session-group-toggle"][data-group-key="w1"]').trigger("click");
    await nextTick();

    const row = wrapper.get('[data-test="collapsed-attention"] [data-test="thread-row-session-hot"]');
    expect(row.get('[data-test="plugin-row-badge"]').text()).toBe("Plugin badge");
    expect(row.get('[data-test="thread-status-running"]').isVisible()).toBe(false);
    host.dispose();
  });

  it("shows an idle row with queued input as queued instead of unread", async () => {
    const setup = sidebarSetup();
    const wrapper = await mountSidebar(setup);

    await setup.store.loadQueue({ instanceId: "i1", threadId: "session-idle" });
    await flushPromises();
    await nextTick();

    const row = wrapper.get('[data-test="thread-row-session-idle"]');
    expect(row.get('[data-test="thread-status-queued"]').attributes("aria-label")).toBe("Queued");
    expect(row.find('[data-test="unread-badge"]').exists()).toBe(false);
  });
});
