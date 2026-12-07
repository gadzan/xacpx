import { beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import AttachmentViewer from "../../components/AttachmentViewer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { CompletionRegistry } from "../../lib/completion-registry";
import { MAX_ATTACHMENT_BYTES, type ManagedAttachment, type ReadManagedAttachment } from "../../lib/attachments";
import { COMPOSER_EXPANDED_KEY, COMPOSER_HEIGHT_KEY } from "../../lib/composer-prefs";
import { ThreadRpcError } from "../../thread/transport";
import { fakeClient, makeEvent, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };

function setupStore(handlers: Record<string, (input: unknown) => unknown> = {}) {
  const fake = fakeClient({
    "runtime.capabilities.get": () => ({
      models: [],
      efforts: {},
      commands: {},
    }),
    ...handlers,
  });
  const store = createThreadEngine(fake.client);
  return { fake, store };
}

function makeFile(name: string, type: string, content = "hello"): File {
  return new File([content], name, { type });
}

function uploaded(overrides: Partial<ManagedAttachment> = {}): ManagedAttachment {
  return {
    id: "att-1",
    filename: "photo.png",
    mimeType: "image/png",
    size: 5,
    sizeBytes: 5,
    kind: "image",
    createdAt: "2026-12-04T00:00:00.000Z",
    filePath: "/managed/photo.png",
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  if (typeof URL.createObjectURL !== "function") {
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn(() => "blob:test") });
  }
  if (typeof URL.revokeObjectURL !== "function") {
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  }
});

describe("ThreadComposer completions", () => {
  it("consumes runtime commands, marks skills, and commits with the keyboard", async () => {
    const { store } = setupStore({
      "threads.get": () => ({
        thread: makeThread({
          id: "t1",
          executionDriver: "codex",
          workspaceId: "w1",
        }),
      }),
      "runtime.capabilities.get": () => ({
        models: [],
        efforts: {},
        commands: {
          items: [
            { name: "deploy", description: "Deploy the app", kind: "skill", hasInput: true },
            { name: "help", description: "List commands", kind: "command", hasInput: false },
          ],
        },
      }),
    });
    await store.loadThread(scope);
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        scope,
        store,
        thread: store.pane(scope)?.thread,
      },
    });
    await flushPromises();

    await wrapper.get('[data-test="thread-composer-text"]').setValue("/de");
    await nextTick();
    await flushPromises();

    const items = wrapper.findAll('[data-test="thread-command-item"]');
    expect(items).toHaveLength(1);
    expect(items[0]?.text()).toContain("/deploy");
    expect(items[0]?.text()).toContain("Skill");

    await items[0]!.trigger("click");
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("/deploy ");
  });

  it("supports mention selection and third-party trigger providers", async () => {
    const registry = new CompletionRegistry();
    registry.register("plugin-tags", {
      id: "tags",
      trigger: "#",
      priority: 10,
      provide: () => [{
        id: "ship",
        label: "#ship",
        insert: "#ship",
        description: "Release tag",
      }],
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("group"),
        scope,
        members: [{ id: "m1", profileId: "reviewer-a", name: "Reviewer", role: "lead" }],
        completionRegistry: registry,
      },
    });

    await wrapper.get('[data-test="thread-composer-text"]').setValue("hi @rev");
    await nextTick();
    await flushPromises();
    const member = wrapper.findAll('[data-test="thread-completion-menu-item"]')[0]!;
    expect(member.text()).toContain("@Reviewer");
    expect(member.text()).toContain("lead");
    await member.trigger("click");
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("hi @reviewer-a ");

    await wrapper.get('[data-test="thread-composer-text"]').setValue("#sh");
    await nextTick();
    await flushPromises();
    const tag = wrapper.findAll('[data-test="thread-completion-menu-item"]')[0]!;
    expect(tag.text()).toContain("#ship");
    await tag.trigger("click");
    expect((wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value).toBe("#ship ");
  });

  it("submits an exact slash command when Enter is pressed", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/help", aliases: [], description: "Help" }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/help");
    await nextTick();
    await flushPromises();
    await textarea.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("send")?.[0]?.[0]).toMatchObject({ text: "/help" });
  });

  it("navigates completions with arrows and closes them with Escape", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [
          { name: "/help", aliases: [], description: "Help" },
          { name: "/health", aliases: [], description: "Health" },
        ],
      },
    });
    await wrapper.get('[data-test="thread-composer-text"]').setValue("/he");
    await nextTick();
    await flushPromises();
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.trigger("keydown", { key: "ArrowDown" });
    await textarea.trigger("keydown", { key: "Tab" });
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/health ");

    await textarea.setValue("/he");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(true);
    await textarea.trigger("keydown", { key: "Escape" });
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(false);
  });
});

describe("ThreadComposer prompt history", () => {
  it("walks sent prompts while preserving the unsent draft", async () => {
    const { store } = setupStore();
    store.setRecentNamespace("relay:alice");
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, draftKey: "i1:t1" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');

    await textarea.setValue("first prompt");
    await wrapper.get("form").trigger("submit");
    await textarea.setValue("second prompt");
    await wrapper.get("form").trigger("submit");
    await textarea.setValue("unfinished draft");

    await textarea.trigger("keydown", { key: "ArrowUp" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("second prompt");
    await textarea.trigger("keydown", { key: "ArrowUp" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("first prompt");
    await textarea.trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("second prompt");
    await textarea.trigger("keydown", { key: "ArrowDown" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("unfinished draft");
  });

  it("never reads another account's prompt history", async () => {
    const first = setupStore().store;
    first.setRecentNamespace("relay:alice");
    const alice = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store: first, draftKey: "i1:t1" },
    });
    await alice.get('[data-test="thread-composer-text"]').setValue("alice secret");
    await alice.get("form").trigger("submit");
    alice.unmount();

    const second = setupStore().store;
    second.setRecentNamespace("relay:bob");
    const bob = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store: second, draftKey: "i1:t1" },
    });
    const textarea = bob.get('[data-test="thread-composer-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("");
    await textarea.setValue("bob draft");
    await textarea.trigger("keydown", { key: "ArrowUp" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("bob draft");
    expect(bob.text()).not.toContain("alice secret");
  });

  it("toggles and persists the expanded composer height", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    expect((textarea.element as HTMLTextAreaElement).style.height).toBe("104px");
    await wrapper.get('[data-test="thread-composer-expand"]').trigger("click");
    expect((textarea.element as HTMLTextAreaElement).style.height).toBe("220px");
    expect(localStorage.getItem(COMPOSER_EXPANDED_KEY)).toBe("1");
    await wrapper.get('[data-test="thread-composer-expand"]').trigger("click");
    expect((textarea.element as HTMLTextAreaElement).style.height).toBe("104px");
    expect(localStorage.getItem(COMPOSER_EXPANDED_KEY)).toBe("0");
  });

  it("drags the resize handle and persists the new height", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await wrapper.get('[data-test="composer-resize"]').trigger("pointerdown", { clientY: 300, pointerId: 1 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientY: 220 }));
    window.dispatchEvent(new MouseEvent("pointerup"));
    await nextTick();

    expect((textarea.element as HTMLTextAreaElement).style.height).toBe("184px");
    expect(localStorage.getItem(COMPOSER_HEIGHT_KEY)).toBe("184");
    expect(localStorage.getItem(COMPOSER_EXPANDED_KEY)).toBe("1");
  });

  it("validates empty, oversized and unsupported files before upload", async () => {
    const { fake, store } = setupStore();
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store },
    });
    const input = wrapper.get('[data-test="thread-composer-file-input"]');
    const files = [
      new File([], "empty.png", { type: "image/png" }),
      makeFile("notes.txt", "text/plain"),
      new File([new Uint8Array(MAX_ATTACHMENT_BYTES + 1)], "huge.png", { type: "image/png" }),
    ];
    Object.defineProperty(input.element, "files", { configurable: true, value: files });
    await input.trigger("change");
    await flushPromises();

    expect(wrapper.get('[data-test="composer-attachment-error"]').text()).toContain("16 MiB");
    expect(fake.calls.some((call) => call.name === "plugin.attachments.upload")).toBe(false);
  });
});

describe("ThreadComposer queue strip", () => {
  it("cancels a queued item through the shared thread engine", async () => {
    const { fake, store } = setupStore({
      "turns.queue.cancel": () => ({}),
    });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("group"),
        scope,
        store,
        queue: [{
          id: "queue-1",
          threadId: "t1",
          turnId: "turn-q",
          kind: "member-turn",
          state: "queued",
          dependsOn: [],
          attempt: 0,
          revision: 1,
        }],
        events: [makeEvent("t1", 1, { turnId: "turn-q", payload: { text: "Queued prompt", role: "user" } })],
      },
    });
    expect(wrapper.get('[data-test="queue-strip"]').text()).toContain("Queued prompt");
    await wrapper.get('[data-test="queue-strip"]').get('[data-test="queue-cancel"]').trigger("click");
    await flushPromises();
    expect(fake.calls.find((call) => call.name === "turns.queue.cancel")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      queueItemId: "queue-1",
    });
  });
});

describe("ThreadComposer attachments", () => {
  it("uploads a pasted/selected image and sends its managed metadata", async () => {
    const { fake, store } = setupStore({
      "plugin.attachments.upload": () => uploaded(),
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store },
    });
    const input = wrapper.get('[data-test="thread-composer-file-input"]');
    Object.defineProperty(input.element, "files", {
      configurable: true,
      value: [makeFile("photo.png", "image/png")],
    });
    await input.trigger("change");
    await flushPromises();

    expect(wrapper.get('[data-test="composer-attachments"]').text()).toContain("photo.png");
    await vi.waitFor(() => {
      expect(wrapper.get('[data-test="composer-attachments"] [data-test^="attachment-"]').attributes("data-status")).toBe("ready");
    });
    expect(wrapper.get('[data-test="composer-attachments"]').text()).not.toContain("Uploading");
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("send")?.[0]?.[0]).toMatchObject({
      text: "",
      attachments: [{ id: "att-1", filename: "photo.png", kind: "image" }],
    });
    expect(fake.calls.find((call) => call.name === "plugin.attachments.upload")?.input).toMatchObject({
      instanceId: "i1",
      threadId: "t1",
      filename: "photo.png",
      mimeType: "image/png",
    });
  });

  it("hides uploads without an error when the attachments plugin is unavailable", async () => {
    const { store } = setupStore({
      "plugin.attachments.upload": () => {
        throw new ThreadRpcError("METHOD_NOT_FOUND", 404, "plugin.attachments.upload is not registered");
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store },
    });
    const input = wrapper.get('[data-test="thread-composer-file-input"]');
    Object.defineProperty(input.element, "files", {
      configurable: true,
      value: [makeFile("photo.png", "image/png")],
    });
    await input.trigger("change");
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="composer-attachments-unavailable"]').exists()).toBe(true);
    });

    expect(wrapper.find('[data-test="thread-composer-attach"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="composer-attachment-error"]').exists()).toBe(false);
    expect(wrapper.get('[data-test="composer-attachments-unavailable"]').text()).toContain("disabled");
  });

  it("accepts an image pasted into the composer", async () => {
    const { store } = setupStore({
      "plugin.attachments.upload": () => uploaded({ id: "att-paste", filename: "pasted.png" }),
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store },
    });
    await wrapper.get('[data-test="thread-composer-text"]').trigger("paste", {
      clipboardData: { files: [makeFile("pasted.png", "image/png")] },
    });
    await vi.waitFor(() => {
      expect(wrapper.get('[data-test="composer-attachments"]').text()).toContain("pasted.png");
      expect(wrapper.get('[data-test="composer-attachments"] [data-test^="attachment-"]').attributes("data-status")).toBe("ready");
    });
  });

  it("hides the upload entry when the attachments plugin is disabled", () => {
    const { store } = setupStore();
    store.data.pluginStates["plugin-attachments"] = { pluginId: "plugin-attachments", enabled: false, revision: 1 };
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store },
    });
    expect(wrapper.find('[data-test="thread-composer-attach"]').exists()).toBe(false);
  });

  it("loads sent attachments through the managed read RPC and revokes object URLs", async () => {
    const readResult: ReadManagedAttachment = {
      ...uploaded(),
      contentBase64: btoa("hello"),
    };
    const { fake, store } = setupStore({
      "plugin.attachments.read": () => readResult,
    });
    const create = vi.fn(() => "blob:sent");
    const revoke = vi.fn();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: revoke });
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        scope,
        store,
        events: [makeEvent("t1", 1, {
          payload: {
            text: "look",
            role: "assistant",
            attachments: [{
              id: "att-1",
              filename: "photo.png",
              mimeType: "image/png",
              size: 5,
              kind: "image",
            }],
          },
        })],
      },
      attachTo: document.body,
    });
    await wrapper.get('[data-test="thread-composer-attachments"]').trigger("click");
    await flushPromises();
    expect(fake.calls.some((call) => call.name === "plugin.attachments.read")).toBe(true);
    const viewer = document.querySelector('[data-test="attachment-viewer"]');
    expect(viewer?.querySelector("img")?.getAttribute("src")).toBe("blob:sent");
    wrapper.unmount();
    expect(revoke).toHaveBeenCalledWith("blob:sent");
  });
});

describe("AttachmentViewer", () => {
  it("shows the plugin-disabled note instead of an error", async () => {
    const { store } = setupStore({
      "plugin.attachments.read": () => {
        throw new ThreadRpcError("METHOD_NOT_FOUND", 404);
      },
    });
    const wrapper = mount(AttachmentViewer, {
      props: {
        open: true,
        scope,
        store,
        attachments: [uploaded()],
      },
      attachTo: document.body,
    });
    await flushPromises();
    await vi.waitFor(() => {
      expect(document.querySelector('[data-test="attachment-viewer-unavailable"]')?.textContent).toContain("disabled");
    });
    wrapper.unmount();
  });
});
