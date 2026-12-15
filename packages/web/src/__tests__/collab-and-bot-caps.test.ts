import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../thread/store";
import { adapterFor } from "../thread/kind-adapters";
import BotCapabilitiesSection from "../components/BotCapabilitiesSection.vue";
import BotEditPanel from "../components/BotEditPanel.vue";
import ThreadHeader from "../thread/ThreadHeader.vue";
import { fakeClient, makeThread, deferred } from "./thread/helpers";
import { settleConfirm, useConfirmState } from "../lib/use-confirm";

const scope = { instanceId: "i1", threadId: "t-self" };

const confirmState = useConfirmState();

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  if (confirmState.value) settleConfirm(false);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("BotCapabilitiesSection", () => {
  interface FakePack { id: string; name: string; description: string; instructions: string; allowedModes: string[]; mcpToolHints: string[]; builtin: boolean }

  /** Real 17B contract: overview.packs carries bound packs only; the full catalog is plugin.bot_caps.packs. */
  function makeCapsStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}, catalog?: FakePack[]) {
    const allPacks: FakePack[] = catalog ?? [
      { id: "pack-builtin", name: "Research", description: "Deep web research", instructions: "Search thoroughly", allowedModes: [], mcpToolHints: [], builtin: true },
      { id: "pack-custom", name: "Release checker", description: "", instructions: "Check the release", allowedModes: [], mcpToolHints: [], builtin: false },
    ];
    const fake = fakeClient({
      "plugin.bot_caps.packs": () => ({ packs: allPacks }),
      "plugin.bot_caps.overview": () => ({
        packs: allPacks.filter((pack) => pack.id === "pack-builtin"),
        boundPackIds: ["pack-builtin"],
        todos: [
          { id: "todo-1", threadId: "t-self", title: "Write the changelog", status: "open", createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" },
          { id: "todo-2", threadId: "t-self", title: "Publish the release", status: "in_progress", createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" },
        ],
        routines: [{ id: "routine-1", threadId: "t-self", name: "Daily digest", prompt: "Summarise overnight CI", trigger: { type: "cron", expression: "0 9 * * *" }, enabled: true, createdAt: "2026-12-04T00:00:00.000Z", updatedAt: "2026-12-04T00:00:00.000Z" }],
        schedulerAvailable: true,
        memoryCount: 0,
      }),
      ...extraHandlers,
    });
    const store = createThreadEngine(fake.client);
    return { fake, store, allPacks };
  }

  function mountCaps(store: ReturnType<typeof makeCapsStore>["store"]) {
    return mount(BotCapabilitiesSection, {
      props: { store, scope, locale: "en" },
      attachTo: document.body,
    });
  }

  it("renders packs with their bound state", async () => {
    const { store } = makeCapsStore();
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    const packs = wrapper.findAll('[data-test="bot-capability-pack"]');
    expect(packs).toHaveLength(2);
    expect(packs[0]!.text()).toContain("Research");
    expect(packs[0]!.text()).toContain("Built-in");
    expect(wrapper.get('[data-test="bot-capability-pack-pack-builtin"]').attributes("aria-checked")).toBe("true");
    expect(wrapper.get('[data-test="bot-capability-pack-pack-custom"]').attributes("aria-checked")).toBe("false");
  });

  it("binds and unbinds a pack with one toggle each", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.bindPack": () => ({ ok: true }),
      "plugin.bot_caps.unbindPack": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capability-pack-pack-custom"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.bindPack"
      && (call.input as { packId?: string }).packId === "pack-custom")).toBe(true);

    await wrapper.get('[data-test="bot-capability-pack-pack-builtin"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.unbindPack"
      && (call.input as { packId?: string }).packId === "pack-builtin")).toBe(true);
  });

  it("creates a custom pack from the inline form", async () => {
    const catalog: FakePack[] = [
      { id: "pack-builtin", name: "Research", description: "Deep web research", instructions: "Search thoroughly", allowedModes: [], mcpToolHints: [], builtin: true },
    ];
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.createPack": (input: unknown) => {
        const body = input as { name: string; description?: string; instructions: string };
        catalog.push({ id: "pack-new", name: body.name, description: body.description ?? "", instructions: body.instructions, allowedModes: [], mcpToolHints: [], builtin: false });
        return { ok: true };
      },
    }, catalog);
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capabilities-new-pack"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-pack-name"]').setValue("Docs writer");
    await wrapper.get('[data-test="bot-capabilities-pack-description"]').setValue("Keeps docs tidy");
    expect(wrapper.get('[data-test="bot-capabilities-pack-create"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="bot-capabilities-pack-instructions"]').setValue("Always cite sources");
    await wrapper.get('[data-test="bot-capabilities-pack-create"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.bot_caps.createPack");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ name: "Docs writer", description: "Keeps docs tidy", instructions: "Always cite sources" });
    expect(call!.input).not.toHaveProperty("threadId");
    // The new pack comes back through the catalog reload and shows up immediately.
    expect(wrapper.find('[data-test="bot-capability-pack-pack-new"]').exists()).toBe(true);
    expect(wrapper.html()).toContain("Docs writer");
  });

  it("shows unbound catalog packs the overview omits and binds one", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.bindPack": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    // overview.packs only carried pack-builtin; the catalog adds pack-custom.
    expect(wrapper.findAll('[data-test="bot-capability-pack"]')).toHaveLength(2);
    expect(wrapper.get('[data-test="bot-capability-pack-pack-custom"]').attributes("aria-checked")).toBe("false");

    await wrapper.get('[data-test="bot-capability-pack-pack-custom"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.bindPack"
      && (call.input as { packId?: string }).packId === "pack-custom")).toBe(true);
  });

  it("adds a todo and changes its status", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.todos.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="bot-capability-todo"]').length).toBeGreaterThan(0);

    // Add
    await wrapper.get('[data-test="bot-capabilities-new-todo"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-todo-title"]').setValue("Chase the flaky test");
    await wrapper.get('[data-test="bot-capabilities-todo-add"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.todos.upsert"
      && (call.input as { title?: string }).title === "Chase the flaky test")).toBe(true);

    // Change status via the select
    const select = wrapper.get('[data-test="bot-capability-todo-status-todo-1"]');
    await select.setValue("done");
    await flushPromises();
    await flushPromises();
    const statusCall = [...fake.calls].reverse().find((call) => call.name === "plugin.bot_caps.todos.upsert");
    expect(statusCall!.input).toMatchObject({ id: "todo-1", status: "done" });
  });

  it("deletes a todo after confirmation", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.todos.remove": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.findAll('[data-test="bot-capability-todo"]').length).toBeGreaterThan(0);
    const del = wrapper.findAll('[data-test="bot-capability-todo-delete"]')[0]!;
    await del.trigger("click");
    await flushPromises();
    expect(useConfirmState().value?.title).toBeTruthy();
    settleConfirm(true);
    await flushPromises();
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.bot_caps.todos.remove"
      && (call.input as { id?: string }).id === "todo-1")).toBe(true);
  });


  it("shows routines with scheduler state and toggles them", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.routines.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="bot-capabilities-scheduler-off"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="bot-capability-routine"]')).toHaveLength(1);
    expect(wrapper.get('[data-test="bot-capability-routine-routine-1"]').attributes("aria-checked")).toBe("true");

    await wrapper.get('[data-test="bot-capability-routine-routine-1"]').trigger("click");
    await flushPromises();
    const call = [...fake.calls].reverse().find((entry) => entry.name === "plugin.bot_caps.routines.upsert");
    expect(call!.input).toMatchObject({
      id: "routine-1",
      name: "Daily digest",
      prompt: "Summarise overnight CI",
      trigger: { type: "cron", expression: "0 9 * * *" },
      enabled: false,
    });
    expect(call!.input).not.toHaveProperty("text");
  });

  it("creates a routine with a cron trigger", async () => {
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.routines.upsert": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capabilities-new-routine"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-routine-name"]').setValue("Nightly audit");
    await wrapper.get('[data-test="bot-capabilities-routine-text"]').setValue("Audit today's changes");
    await wrapper.get('[data-test="bot-capabilities-routine-cron"]').setValue("0 3 * * *");
    await wrapper.get('[data-test="bot-capabilities-routine-create"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.bot_caps.routines.upsert");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({
      name: "Nightly audit",
      prompt: "Audit today's changes",
      trigger: { type: "cron", expression: "0 3 * * *" },
      enabled: true,
    });
    expect(call!.input).not.toHaveProperty("text");
  });

  it("waits for a slow capability write when the Bot settings panel leaves Automations", async () => {
    const write = deferred<{ ok: true }>();
    let resolveWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => { resolveWrite = resolve; });
    const { store } = makeCapsStore({
      "plugin.scheduler.list": () => ({ jobs: [] }),
      "plugin.bot_caps.todos.upsert": () => { resolveWrite(); return write.promise; },
    });
    const bot = makeThread({ id: "t-self", kind: "direct", title: "Ada the Bot", profileId: "pf-1", workspaceId: "w1", settings: {} });
    store.ensurePane(scope);
    store.pane(scope)!.thread = bot;
    const panel = mount(BotEditPanel, {
      props: { scope, store, thread: bot },
      attachTo: document.body,
    });
    await flushPromises();
    await flushPromises();

    await panel.get('[data-test="bot-settings-nav-automations"]').trigger("click");
    await flushPromises();
    await flushPromises();
    expect(panel.find('[data-test="bot-capabilities"]').exists()).toBe(true);

    const status = panel.get('[data-test="bot-capability-todo-status-todo-1"]');
    void status.setValue("done");
    await writeStarted;
    await flushPromises();

    const leaving = panel.get('[data-test="bot-settings-back"]').trigger("click");
    await Promise.resolve();
    // Still on Automations: canLeave is waiting for the in-flight todo write.
    expect(panel.find('[data-test="bot-settings-nav-automations"]').exists()).toBe(false);
    write.resolve({ ok: true });
    await leaving;
    await flushPromises();
    await flushPromises();
    expect(panel.find('[data-test="bot-settings-nav-automations"]').exists()).toBe(true);
    panel.unmount();
  });

  it("degrades quietly when the bot_caps plugin is missing", async () => {
    const gone = () => { throw new Error("unknown rpc plugin.bot_caps.overview"); };
    const { store } = makeCapsStore({
      "plugin.bot_caps.overview": gone,
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').text()).toContain("not enabled");
    expect(wrapper.find('[data-test="bot-capabilities-error"]').exists()).toBe(false);
  });
});

describe("ThreadHeader without the retired collaboration entry", () => {
  it("no longer offers a Collaboration hub row in the more menu", async () => {
    const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
    const store = createThreadEngine(fake.client);
    const thread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
    const wrapper = mount(ThreadHeader, {
      props: { scope, store, thread, adapter: adapterFor("direct"), locale: "en" },
      attachTo: document.body,
    });
    await flushPromises();

    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();

    expect(document.querySelector('[data-test="thread-collab-open"]')).toBeNull();
    expect(wrapper.find('[data-test="thread-collab-open"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("reflects default-ready Team on the header pill and never shows Collab", async () => {
    const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
    const store = createThreadEngine(fake.client);
    const thread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
    const wrapper = mount(ThreadHeader, {
      props: { scope, store, thread, adapter: adapterFor("direct"), locale: "en", teamAvailable: true },
    });
    await flushPromises();
    const pill = wrapper.get('[data-test="thread-team-toggle"]');
    expect(pill.attributes("aria-pressed")).toBe("true");
    expect(pill.attributes("data-team-mode")).toBe("ready");
    expect(wrapper.find('[data-test="thread-collab-open"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
