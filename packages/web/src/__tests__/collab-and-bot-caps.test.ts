import { createPinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createThreadEngine } from "../thread/store";
import { adapterFor } from "../thread/kind-adapters";
import CollabHubDrawer from "../components/CollabHubDrawer.vue";
import BotCapabilitiesSection from "../components/BotCapabilitiesSection.vue";
import ThreadHeader from "../thread/ThreadHeader.vue";
import { fakeClient, makeThread } from "./thread/helpers";
import { settleConfirm, useConfirmState } from "../lib/use-confirm";
import type { Thread } from "@ganglion/xacpx-relay-protocol";

const scope = { instanceId: "i1", threadId: "t-self" };

function threadList(threads: Thread[]) {
  return (input: unknown) => {
    const kind = (input as { kind?: string } | null)?.kind;
    return { items: threads.filter((thread) => !kind || thread.kind === kind) };
  };
}

function makeCollabStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}) {
  const botThread = makeThread({ id: "t-bot", kind: "direct", title: "Ada the Bot" });
  const sessionThread = makeThread({ id: "t-session", kind: "session", title: "Ship the release" });
  const selfThread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
  const fake = fakeClient({
    "threads.list": threadList([selfThread, botThread, sessionThread]),
    "plugin.collab.list": () => ({ records: [] }),
    ...extraHandlers,
  });
  const store = createThreadEngine(fake.client);
  return { fake, store, botThread, sessionThread, selfThread };
}

function mountDrawer(store: ReturnType<typeof makeCollabStore>["store"], locale = "en") {
  return mount(CollabHubDrawer, {
    props: { scope, store, thread: makeThread({ id: "t-self", kind: "direct", title: "Me" }), locale },
    attachTo: document.body,
  });
}

/** CollabHubDrawer renders through a body Teleport, so its DOM lives outside the wrapper tree. */
function byTest(id: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-test="${id}"]`);
  if (!found) throw new Error(`no element with data-test="${id}"`);
  return found;
}
function allByTest(id: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`[data-test="${id}"]`)];
}
async function click(element: HTMLElement): Promise<void> {
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  await flushPromises();
}
async function setText(element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  element.value = value;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
}
async function setChecked(element: HTMLInputElement, checked: boolean): Promise<void> {
  element.checked = checked;
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  await flushPromises();
}

const confirmState = useConfirmState();

beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  if (confirmState.value) settleConfirm(false);
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("CollabHubDrawer collaboration modes", () => {
  it("sends a plain message through plugin.collab.send with the chosen peer", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.send": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Hello Ada");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.send");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({
      instanceId: "i1",
      threadId: "t-self",
      peerThreadId: "t-bot",
      text: "Hello Ada",
    });
    expect(byTest("collab-hub-notice").textContent).toContain("Sent");
  });

  it("delegates with autoReturn defaulted on", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.delegate": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-delegate"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Please ship the fix");
    expect((byTest("collab-auto-return") as HTMLInputElement).checked).toBe(true);
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.delegate");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ peerThreadId: "t-session", autoReturn: true });
    void wrapper;
  });

  it("hands off with the recent-message count attached", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.handoff": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-handoff"));
    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Continue from here");
    await setText(byTest("collab-attach-count") as HTMLInputElement, "3");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.handoff");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ peerThreadId: "t-bot", attachLastMessages: 3 });
    void wrapper;
  });

  it("runs the review loop through plugin.collab.reviewLoop", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.reviewLoop": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-mode-review"));
    await setChecked(byTest("collab-target-t-session") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Review the diff");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.collab.reviewLoop");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ peerThreadId: "t-session" });
    void wrapper;
  });
});

describe("CollabHubDrawer activity stream", () => {
  it("renders direction, mode, status and opens the peer thread", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => ({
        records: [
          {
            id: "r1", mode: "delegate", direction: "outbound", peerThreadId: "t-bot",
            peerName: "Ada the Bot", status: "completed", summary: "Fix the login bug",
            resultPreview: "Done — see PR #42", createdAt: "2026-12-04T00:00:00.000Z",
          },
          {
            id: "r2", mode: "message", direction: "inbound", peerThreadId: "t-session",
            peerName: "Ship the release", status: "running", summary: "Still working",
          },
        ],
      }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    const recordEls = document.querySelectorAll(".collab-record");
    expect(recordEls).toHaveLength(2);
    expect(recordEls[0]!.textContent).toContain("Sent");
    expect(recordEls[0]!.textContent).toContain("Delegate");
    expect(recordEls[0]!.textContent).toContain("Completed");
    expect(allByTest("collab-record-status")[1]!.textContent).toBe("Running");

    await click(allByTest("collab-record-peer")[0]!);
    await flushPromises();
    expect(wrapper.emitted("open")).toEqual([[{ instanceId: "i1", threadId: "t-bot" }]]);
    expect(wrapper.emitted("close")).toHaveLength(1);
  });

  it("cancels a running collaboration", async () => {
    const { fake, store } = makeCollabStore({
      "plugin.collab.list": () => ({
        records: [{
          id: "r9", mode: "delegate", direction: "outbound", peerThreadId: "t-bot",
          status: "running", summary: "Long task",
        }],
      }),
      "plugin.collab.cancel": () => ({ ok: true }),
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await click(byTest("collab-record-cancel"));
    await flushPromises();
    await flushPromises();

    void wrapper;
    const call = fake.calls.find((entry) => entry.name === "plugin.collab.cancel");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ instanceId: "i1", threadId: "t-self", id: "r9" });
  });
});

describe("CollabHubDrawer degradation", () => {
  it("hides the compose form and explains itself when the plugin is missing", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.list": () => { throw new Error("unknown rpc plugin.collab.list"); },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-hub-unavailable"]')?.textContent).toContain("not enabled");
    expect(document.querySelector('[data-test="collab-hub-compose"]')).toBeNull();
    expect(document.querySelector('[data-test="collab-hub-error"]')).toBeNull();
    void wrapper;
  });

  it("shows an inline error instead of throwing on a failed send", async () => {
    const { store } = makeCollabStore({
      "plugin.collab.send": () => { throw new Error("peer offline"); },
    });
    const wrapper = mountDrawer(store);
    await flushPromises();
    await flushPromises();

    await setChecked(byTest("collab-target-t-bot") as HTMLInputElement, true);
    await setText(byTest("collab-hub-text") as HTMLTextAreaElement, "Ping");
    await click(byTest("collab-hub-send"));
    await flushPromises();
    await flushPromises();

    expect(document.querySelector('[data-test="collab-hub-error"]')).not.toBeNull();
    expect(document.querySelector('[data-test="collab-hub-error"]')?.textContent).toContain("peer offline");
    expect(document.querySelector('[data-test="collab-hub-compose"]')).not.toBeNull();
    void wrapper;
  });

  it("closes on Escape without unhandled errors", async () => {
    const { store } = makeCollabStore();
    const wrapper = mountDrawer(store);
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});

describe("BotCapabilitiesSection", () => {
  function makeCapsStore(extraHandlers: Record<string, (input: unknown) => unknown> = {}) {
    const fake = fakeClient({
      "plugin.bot_caps.overview": () => ({
        packs: [
          { id: "pack-builtin", name: "Research", description: "Deep web research", builtin: true },
          { id: "pack-custom", name: "Release checker" },
        ],
        boundPackIds: ["pack-builtin"],
      }),
      "plugin.bot_caps.todos.list": () => ({
        todos: [
          { id: "todo-1", title: "Write the changelog", status: "open" },
          { id: "todo-2", title: "Publish the release", status: "in_progress" },
        ],
      }),
      "plugin.bot_caps.routines.list": () => ({
        routines: [{ id: "routine-1", name: "Daily digest", text: "Summarise overnight CI", enabled: true, nextRunAt: 1767225600000 }],
        schedulerAvailable: true,
      }),
      ...extraHandlers,
    });
    const store = createThreadEngine(fake.client);
    return { fake, store };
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
    const { fake, store } = makeCapsStore({
      "plugin.bot_caps.createPack": () => ({ ok: true }),
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    await wrapper.get('[data-test="bot-capabilities-new-pack"]').trigger("click");
    await wrapper.get('[data-test="bot-capabilities-pack-name"]').setValue("Docs writer");
    await wrapper.get('[data-test="bot-capabilities-pack-description"]').setValue("Keeps docs tidy");
    await wrapper.get('[data-test="bot-capabilities-pack-create"]').trigger("click");
    await flushPromises();
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.bot_caps.createPack");
    expect(call).toBeTruthy();
    expect(call!.input).toMatchObject({ name: "Docs writer", description: "Keeps docs tidy" });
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
    expect(call!.input).toMatchObject({ id: "routine-1", enabled: false });
  });

  it("degrades quietly when the bot_caps plugin is missing", async () => {
    const gone = () => { throw new Error("unknown rpc plugin.bot_caps.overview"); };
    const { store } = makeCapsStore({
      "plugin.bot_caps.overview": gone,
      "plugin.bot_caps.todos.list": gone,
      "plugin.bot_caps.routines.list": gone,
    });
    const wrapper = mountCaps(store);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="bot-capabilities-unavailable"]').text()).toContain("not enabled");
    expect(wrapper.find('[data-test="bot-capabilities-error"]').exists()).toBe(false);
  });
});

describe("ThreadHeader collaboration entry", () => {
  it("offers the collaboration hub in the more menu and emits on open", async () => {
    const { store } = (() => {
      const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
      return { store: createThreadEngine(fake.client) };
    })();
    const thread = makeThread({ id: "t-self", kind: "direct", title: "Me" });
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread,
        adapter: adapterFor("direct"),
        locale: "en",
      },
      attachTo: document.body,
    });
    await flushPromises();

    await wrapper.get('[data-test="thread-more-toggle"]').trigger("click");
    await flushPromises();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await flushPromises();

    const item = document.querySelector<HTMLElement>('[data-test="thread-collab-open"]');
    expect(item).not.toBeNull();
    expect(item!.textContent).toContain("Collaboration hub");
    await click(item!);
    await flushPromises();
    expect(wrapper.emitted("collab")).toHaveLength(1);
  });

  it("hides the collaboration entry when there is no active thread", async () => {
    const fake = fakeClient({ "threads.list": () => ({ items: [] }) });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(ThreadHeader, {
      props: {
        scope,
        store,
        thread: null,
        adapter: adapterFor("direct"),
        locale: "en",
      },
      attachTo: document.body,
    });
    await flushPromises();
    expect(wrapper.find('[data-test="thread-collab-open"]').exists()).toBe(false);
  });
});