import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { nextTick } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import ThreadComposer from "../../components/ThreadComposer.vue";
import AttachmentViewer from "../../components/AttachmentViewer.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { CompletionRegistry } from "../../lib/completion-registry";
import { MAX_ATTACHMENT_BYTES, type ManagedAttachment, type ReadManagedAttachment } from "../../lib/attachments";
import { composerAutogrowCap } from "../../lib/composer-prefs";
import { PLUGIN_UI_HOST_KEY, PluginUIHost, type PluginRenderContext, type WebPluginManifest, type WorkbenchUI } from "../../thread/plugin-ui";
import { ThreadRpcError } from "../../thread/transport";
import { fakeClient, deferred, makeEvent, makeThread } from "./helpers";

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

function manifest(): WebPluginManifest {
  return {
    id: "composer-plugin",
    name: "Composer plugin",
    version: "1.0.0",
    enabled: true,
    revision: 1,
    webRevision: 1,
    webAssetUrl: "/api/plugins/composer-plugin/web/asset.js",
    rpcs: [],
  };
}

function setupHost(store: ReturnType<typeof setupStore>["store"], activate: (ui: WorkbenchUI) => void): PluginUIHost {
  return new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "dark" }),
    loadModule: async () => ({ activate }),
  });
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

  it("carries catalog sourcePluginId onto the slash row badge without inventing one from runtime capabilities", async () => {
    const { store } = setupStore({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => ({
        models: [],
        efforts: {},
        commands: {
          items: [
            { name: "deploy", description: "Deploy the app", kind: "skill", hasInput: true },
          ],
        },
      }),
    });
    await store.loadThread(scope);
    store.data.commands["i1"] = [
      { name: "/acme-now", aliases: [], description: "Acme now", sourcePluginId: "acme" },
      { name: "/zeta-plan", aliases: [], description: "Zeta plan", sourcePluginId: "zeta" },
      { name: "/status", aliases: [], description: "Status", sourcePluginId: "status-plugin" },
    ];
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        scope,
        store,
        thread: store.pane(scope)?.thread,
        commands: store.commandsFor("i1"),
      },
    });
    await flushPromises();

    await wrapper.get('[data-test="thread-composer-text"]').setValue("/");
    await nextTick();
    await flushPromises();

    const badges = wrapper.findAll(".completion-badge").map((badge) => badge.text());
    expect(badges).toContain("acme");
    expect(badges).toContain("zeta");
    expect(badges).not.toContain("status-plugin");
    expect(wrapper.find('[data-test="status-executor-trigger"]').exists()).toBe(false);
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

  it("commits an exact command that expects input instead of sending it", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/skill", aliases: [], description: "Skill", hasInput: true }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/skill");
    await nextTick();
    await flushPromises();
    await textarea.trigger("keydown", { key: "Enter" });

    expect(wrapper.emitted("send")).toBeUndefined();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/skill ");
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

  // Hot catalog update with an unchanged query: the highlight must follow
  // the item the reader picked, not the numeric slot. A command inserted
  // before it shifts every later row down by one. (The command list comes
  // in through one provider, so ownerId/providerId/id is the identity.)
  it("keeps the highlighted command when a hot catalog update inserts before it", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [
          { name: "/help", aliases: [], description: "Help" },
          { name: "/hel", aliases: [], description: "Near miss" },
          { name: "/health", aliases: [], description: "Health" },
        ],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/he");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(true);

    // Highlight row 1 (/hel) with ArrowDown, then apply a catalog that
    // inserts /hello immediately ahead of it — same query, no typing.
    await textarea.trigger("keydown", { key: "ArrowDown" });
    await wrapper.setProps({
      commands: [
        { name: "/help", aliases: [], description: "Help" },
        { name: "/hello", aliases: [], description: "Hello" },
        { name: "/hel", aliases: [], description: "Near miss" },
        { name: "/health", aliases: [], description: "Health" },
      ],
    });
    await nextTick();
    await flushPromises();
    await nextTick();
    await flushPromises();

    await textarea.trigger("keydown", { key: "Enter" });
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/hel ");
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  // Same hot update, opposite direction: deleting an unrelated command
  // ahead of the highlight must not move it onto the next row either.
  it("keeps the highlighted command when a hot catalog update deletes before it", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [
          { name: "/hello", aliases: [], description: "Hello" },
          { name: "/help", aliases: [], description: "Help" },
          { name: "/health", aliases: [], description: "Health" },
        ],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/he");
    await nextTick();
    await flushPromises();

    // ArrowDown once highlights /help (index 1); dropping /hello shifts it
    // up to index 0 — the highlight must follow the command, not the slot.
    await textarea.trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.findAll('[data-test="thread-command-item"]').find((n) => n.classes().includes("is-active"))?.text()).toContain("/help");
    await wrapper.setProps({
      commands: [
        { name: "/help", aliases: [], description: "Help" },
        { name: "/health", aliases: [], description: "Health" },
      ],
    });
    await nextTick();
    await flushPromises();
    await nextTick();
    await flushPromises();

    await textarea.trigger("keydown", { key: "Enter" });
    expect((textarea.element as HTMLTextAreaElement).value).toBe("/help ");
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  it("waits for IME composition to end before opening or accepting the slash menu", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/help", aliases: [], description: "Help" }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.trigger("compositionstart");
    await textarea.setValue("/he");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(false);
    await textarea.trigger("keydown", { key: "Enter", isComposing: true });
    expect(wrapper.emitted("send")).toBeUndefined();

    await textarea.trigger("compositionend");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="thread-command-item"]')[0]?.text()).toContain("/help");
  });

  it("does not trigger on URL or file-path slashes, but triggers after whitespace", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/help", aliases: [], description: "Help" }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    for (const value of ["https://example.com/foo", "src/foo/bar", "./scripts/run"]) {
      await textarea.setValue(value);
      await nextTick();
      await flushPromises();
      expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(false);
    }
    await textarea.setValue("hello /he");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(true);
    expect(wrapper.findAll('[data-test="thread-command-item"]')[0]?.text()).toContain("/help");
  });

  it("allows Enter to submit an unmatched slash query instead of trapping it in the empty state", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/help", aliases: [], description: "Help" }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/unknown");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu-empty"]').exists()).toBe(true);
    await textarea.trigger("keydown", { key: "Enter" });
    expect(wrapper.emitted("send")?.[0]?.[0]).toMatchObject({ text: "/unknown" });
  });

  it("re-opening the slash menu for an already loaded catalog does not re-probe", async () => {
    let calls = 0;
    const { store } = setupStore({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return {
          models: [],
          efforts: {},
          commands: { items: [{ name: "deploy", description: "Deploy the app", kind: "skill" }] },
        };
      },
    });
    await store.loadThread(scope);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, thread: store.pane(scope)?.thread },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    for (let round = 0; round < 4; round += 1) {
      await textarea.setValue("/");
      await nextTick();
      await flushPromises();
      expect(wrapper.findAll('[data-test="thread-command-item"]').length).toBeGreaterThan(0);
      await textarea.setValue("");
      await nextTick();
      await flushPromises();
      expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(false);
    }
    expect(calls).toBe(1);
  });


  it("does not start a second probe while the first one is in flight", async () => {
    let calls = 0;
    const capabilities = deferred<unknown>();
    const { store } = setupStore({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => {
        calls += 1;
        return capabilities.promise;
      },
    });
    await store.loadThread(scope);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, thread: store.pane(scope)?.thread },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    // A first `/` starts the probe; clearing and re-typing while it is still
    // pending must not queue a second identical request.
    for (let round = 0; round < 3; round += 1) {
      await textarea.setValue("/");
      await nextTick();
      await flushPromises();
      await textarea.setValue("");
      await nextTick();
      await flushPromises();
    }
    expect(calls).toBe(1);
    capabilities.resolve({
      models: [],
      efforts: {},
      commands: { items: [{ name: "deploy", description: "Deploy the app" }] },
    });
    await flushPromises();
    await textarea.setValue("/");
    await nextTick();
    await flushPromises();
    expect(wrapper.findAll('[data-test="thread-command-item"]').length).toBeGreaterThan(0);
    expect(calls).toBe(1);
  });

  it("shows a loading state while agent commands are pending, then renders the real catalog", async () => {
    const capabilities = deferred<unknown>();
    const { store } = setupStore({
      "threads.get": () => ({
        thread: makeThread({ id: "t1", executionDriver: "codex", workspaceId: "w1" }),
      }),
      "runtime.capabilities.get": () => capabilities.promise,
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
    expect(wrapper.find('[data-test="completion-menu-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-completion-menu-empty"]').exists()).toBe(false);

    capabilities.resolve({
      models: [],
      efforts: {},
      commands: { items: [{ name: "deploy", description: "Deploy the app", kind: "skill", hasInput: true }] },
    });
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="completion-menu-loading"]').exists()).toBe(false);
    expect(wrapper.findAll('[data-test="thread-command-item"]').some((item) => item.text().includes("/deploy"))).toBe(true);
  });

  it("ignores a late async plugin completion after the query is cleared", async () => {
    const registry = new CompletionRegistry();
    const gate = deferred<Array<{ id: string; label: string; insert: string; kind: "command" }>>();
    let started = false;
    registry.register("plugin-delayed", {
      id: "delayed",
      trigger: "/",
      provide: () => {
        started = true;
        return gate.promise;
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), completionRegistry: registry },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("/he");
    for (let i = 0; i < 6 && !started; i += 1) {
      await nextTick();
      await Promise.resolve();
    }
    expect(started).toBe(true);
    await textarea.setValue("");
    await nextTick();
    gate.resolve([{ id: "late", label: "/help", insert: "/help", kind: "command" }]);
    await flushPromises();
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu"]').exists()).toBe(false);
  });

  it("lets arrow keys reach history when the open menu has no rows", async () => {
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        commands: [{ name: "/help", aliases: [], description: "Help" }],
      },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    await textarea.setValue("earlier message");
    await textarea.trigger("keydown", { key: "Enter" });
    await nextTick();
    await textarea.setValue("/unknown");
    await nextTick();
    await flushPromises();
    expect(wrapper.find('[data-test="thread-completion-menu-empty"]').exists()).toBe(true);
    await textarea.trigger("keydown", { key: "ArrowUp" });
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).value).toBe("earlier message");
  });
});

describe("ThreadComposer surface", () => {
  it("declares a visible native caret, an opaque card, and no manual expand or resize affordance", () => {
    const source = readFileSync(`${process.cwd()}/src/components/ThreadComposer.vue`, "utf8");
    expect(source).toMatch(/\.thread-composer-text\s*\{[\s\S]*?cursor:\s*text;/);
    expect(source).toMatch(/\.thread-composer-text\s*\{[\s\S]*?caret-color:\s*var\(--fg\);/);
    expect(source).toContain("class=\"thread-composer-surface border border-hairline bg-raised");
    expect(source).not.toContain("bg-bg/55");
    expect(source).not.toContain("dark:bg-white/[0.045]");
    expect(source).not.toContain("thread-composer-expand");
    expect(source).not.toContain("thread-composer-resize");
    expect(source).toContain("max-height: min(38vh, 260px)");
  });

  it("folds to a pill on mobile until focus or content expands it", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      expect(surface.classes()).toContain("rounded-3xl");
      expect(surface.classes()).toContain("is-mobile-resting");
      const textarea = wrapper.get('[data-test="thread-composer-text"]');
      textarea.element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await textarea.trigger("focus");
      await nextTick();
      expect(surface.classes()).toContain("rounded-2xl");
      expect(surface.classes()).not.toContain("is-mobile-resting");
      await textarea.trigger("blur");
      await nextTick();
      expect(surface.classes()).toContain("rounded-3xl");
      await textarea.setValue("a draft");
      await nextTick();
      expect(surface.classes()).toContain("rounded-2xl");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("keeps the mobile card open while a toolbar control takes the tap", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
      slots: { controls: '<button data-test="switch-probe">switch</button>' },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      const textarea = wrapper.get('[data-test="thread-composer-text"]');
      expect(surface.classes()).toContain("is-mobile-resting");

      // The resting send button must not reflow the pill under the pointer.
      await wrapper.get('[data-test="thread-composer-send"]').trigger("pointerdown");
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");

      await textarea.trigger("focus");
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");
      wrapper.get('[data-test="switch-probe"]').element.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await textarea.trigger("blur");
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      const outside = document.createElement("button");
      document.body.appendChild(outside);
      outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("ignores legacy desktop height preferences on the mobile resting pill", () => {
    const originalWidth = window.innerWidth;
    localStorage.setItem("xacpx.composer.expanded.v1", "1");
    localStorage.setItem("xacpx.composer.height.v1", "260");
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      expect(surface.classes()).toContain("is-mobile-resting");
      expect(wrapper.find('[data-test="thread-composer-expand"]').exists()).toBe(false);
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("keeps the mobile card open for keyboard focus in the tool row and across a teleported layer", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
      slots: { controls: '<button data-test="switch-probe">switch</button>' },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      const textarea = wrapper.get('[data-test="thread-composer-text"]');
      await textarea.trigger("focus");
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      await textarea.trigger("blur", { relatedTarget: wrapper.get('[data-test="switch-probe"]').element });
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      const overlay = document.createElement("button");
      overlay.className = "mobile-sheet-panel";
      document.body.appendChild(overlay);
      overlay.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      await surface.trigger("focusout", { relatedTarget: overlay });
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");
      overlay.remove();

      const outside = document.createElement("button");
      document.body.appendChild(outside);
      outside.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("folds an empty card when keyboard focus leaves a pinned tool row", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
      slots: { controls: '<button data-test="switch-probe">switch</button>' },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      await wrapper.get('[data-test="thread-composer-text"]').trigger("focus");
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      await wrapper.get('[data-test="switch-probe"]').trigger("pointerdown");
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");

      const outside = document.createElement("button");
      document.body.appendChild(outside);
      await surface.trigger("focusout", { relatedTarget: outside });
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("keeps the resting pill while the attach button opens the file picker", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    const { store } = setupStore();
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, draftKey: "i1:t1" },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      expect(surface.classes()).toContain("is-mobile-resting");
      const attach = wrapper.get('[data-test="thread-composer-attach"]');
      const fileInput = wrapper.get('[data-test="thread-composer-file-input"]').element as HTMLInputElement;
      const opened = vi.fn();
      fileInput.addEventListener("click", opened);

      const pointerDown = new Event("pointerdown", { bubbles: true, cancelable: true });
      attach.element.dispatchEvent(pointerDown);
      expect(pointerDown.defaultPrevented).toBe(true);
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");

      await attach.trigger("click");
      expect(opened).toHaveBeenCalledTimes(1);
      expect(surface.classes()).toContain("is-mobile-resting");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("keeps content height across the mobile breakpoint without a manual toggle", async () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    try {
      const surface = wrapper.get('[data-test="composer-surface"]');
      expect(wrapper.find('[data-test="thread-composer-expand"]').exists()).toBe(false);
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
      window.dispatchEvent(new Event("resize"));
      await nextTick();
      await nextTick();
      expect(surface.classes()).toContain("is-mobile-resting");
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
      window.dispatchEvent(new Event("resize"));
      await nextTick();
      await nextTick();
      expect(surface.classes()).not.toContain("is-mobile-resting");
    } finally {
      wrapper.unmount();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    }
  });

  it("keeps Send available while streaming once there is a draft", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("group"), streaming: true },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const send = wrapper.get('[data-test="thread-composer-send"]');
    expect(wrapper.find('[data-test="thread-composer-stop"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-composer-stop-all"]').exists()).toBe(true);
    expect(send.attributes("disabled")).toBeDefined();

    await textarea.setValue("follow up");
    await nextTick();
    expect(send.attributes("disabled")).toBeUndefined();
    await wrapper.get("form").trigger("submit");
    expect(wrapper.emitted("send")?.[0]?.[0]).toMatchObject({ text: "follow up" });
  });

  it("renders the registered working glow only on the streaming Stop button", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("group"), streaming: true },
    });
    const stop = wrapper.get('[data-test="thread-composer-stop"]');
    expect(stop.attributes("data-working-glow")).toBe("true");
    expect(stop.find(".thread-composer-stop-beam").exists()).toBe(true);
    expect(stop.find(".thread-composer-stop-beam-rim").exists()).toBe(true);
    expect(stop.find(".thread-composer-stop-icon").exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-composer-send"]').find(".thread-composer-stop-beam").exists()).toBe(false);
    expect(wrapper.get('[data-test="thread-composer-stop-all"]').find(".thread-composer-stop-beam").exists()).toBe(false);

    await wrapper.setProps({ streaming: false });
    expect(wrapper.find('[data-test="thread-composer-stop"]').exists()).toBe(false);
    expect(wrapper.find(".thread-composer-stop-beam").exists()).toBe(false);
  });

  it("mounts composer.above, toolbar, actions and below plugin slots", async () => {
    const { store } = setupStore();
    const host = setupHost(store, (ui) => {
      for (const name of ["composer.above", "composer.toolbar", "composer.actions", "composer.below"]) {
        ui.slot(name, (el) => {
          el.dataset.test = `plugin-${name}`;
          el.textContent = name;
        });
      }
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    for (const name of ["composer.above", "composer.toolbar", "composer.actions", "composer.below"]) {
      expect(wrapper.get(`[data-test="plugin-${name}"]`).text()).toBe(name);
    }
    const pluginActions = wrapper.get('[data-test="plugin-composer.actions"]').element;
    expect(pluginActions.closest(".thread-composer-plugin-actions")).not.toBeNull();
    const middle = wrapper.get(".thread-composer-middle").element;
    expect(middle.contains(pluginActions)).toBe(true);
    expect(middle.contains(wrapper.get('[data-test="plugin-composer.toolbar"]').element)).toBe(true);
    expect(middle.contains(wrapper.get(".thread-composer-controls").element)).toBe(true);
    expect(middle.contains(wrapper.get('[data-test="thread-composer-send"]').element)).toBe(false);
    host.dispose();
  });

  it("lets a plugin replace the whole composer", async () => {
    const { store } = setupStore();
    const host = setupHost(store, (ui) => {
      ui.override("composer", (el) => {
        el.dataset.test = "plugin-composer";
        el.textContent = "Plugin composer";
      });
    });
    await host.sync([manifest()]);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), store },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    expect(wrapper.get('[data-test="plugin-composer"]').text()).toBe("Plugin composer");
    expect(wrapper.find('[data-test="thread-composer"]').exists()).toBe(false);
    host.dispose();
  });

  it("exposes usage and switch target to a whole-composer override", async () => {
    const { store } = setupStore();
    let context: PluginRenderContext | undefined;
    const host = setupHost(store, (ui) => {
      ui.override("composer", (el, ctx) => {
        context = ctx;
        el.dataset.test = "plugin-composer-context";
        el.textContent = "Plugin composer";
      });
    });
    await host.sync([manifest()]);
    const usage = {
      contextTokens: 4_100,
      contextWindow: 10_000,
      percent: 41,
      inputTokens: 1_200,
      outputTokens: 340,
    };
    const switchTarget = { agent: "codex", model: "gpt-5" };
    const wrapper = mount(ThreadComposer, {
      props: {
        adapter: adapterFor("session"),
        store,
        usage,
        usageSource: "rpc",
        switchTarget,
      },
      global: { provide: { [PLUGIN_UI_HOST_KEY]: host } },
    });
    await flushPromises();

    expect(context?.usage).toMatchObject(usage);
    expect(context?.usageSource).toBe("rpc");
    expect(context?.switchTarget).toMatchObject(switchTarget);
    const actions = context?.actions as Record<string, (...args: unknown[]) => void>;
    actions.openUsage();
    expect(wrapper.emitted("openUsage")).toHaveLength(1);
    actions.switch(switchTarget);
    expect(wrapper.emitted("switch")?.at(-1)).toEqual([switchTarget]);

    await wrapper.setProps({ usage: { ...usage, percent: 63 } });
    await flushPromises();
    expect((context?.usage as { percent?: number } | undefined)?.percent).toBe(63);

    wrapper.unmount();
    host.dispose();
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

  it("does not read or write prompt storage while signed out", async () => {
    const { store } = setupStore();
    store.setRecentNamespace(null);
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, draftKey: "i1:t1" },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    expect((textarea.element as HTMLTextAreaElement).value).toBe("");
    await textarea.setValue("signed out draft");
    await nextTick();
    await wrapper.get("form").trigger("submit");

    const scopedKeys = Object.keys(localStorage).filter((key) =>
      key.startsWith("xacpx.thread.draft:") || key.startsWith("xacpx.composer.history.v1."));
    expect(scopedKeys).toEqual([]);
    expect(wrapper.find('[data-test="thread-composer-attach"]').exists()).toBe(false);
  });

  it("no longer renders a manual expand button", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    expect(wrapper.find('[data-test="thread-composer-expand"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="composer-resize"]').exists()).toBe(false);
  });

  it("auto-grows with multi-line content", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    Object.defineProperty(textarea.element, "scrollHeight", {
      configurable: true,
      get: () => 120,
    });
    await textarea.setValue("line one\nline two\nline three");
    await nextTick();
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).style.height).toBe("120px");
    expect((textarea.element as HTMLTextAreaElement).style.overflowY).toBe("hidden");
  });

  it("clamps very long content at the autogrow cap and scrolls internally", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const cap = composerAutogrowCap(false, window.innerHeight || undefined);
    Object.defineProperty(textarea.element, "scrollHeight", {
      configurable: true,
      get: () => 900,
    });
    await textarea.setValue(Array.from({ length: 40 }, (_, index) => `line ${index}`).join("\n"));
    await nextTick();
    await nextTick();
    expect((textarea.element as HTMLTextAreaElement).style.height).toBe(`${cap}px`);
    expect((textarea.element as HTMLTextAreaElement).style.overflowY).toBe("auto");
    expect(textarea.attributes("data-autogrow-cap")).toBe("true");
  });

  it("falls back to the resting height after sending clears the draft", async () => {
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session") },
    });
    const textarea = wrapper.get('[data-test="thread-composer-text"]');
    const element = textarea.element as HTMLTextAreaElement;
    let scrollHeight = 140;
    Object.defineProperty(element, "scrollHeight", {
      configurable: true,
      get: () => scrollHeight,
    });
    await textarea.setValue("a longer draft");
    await nextTick();
    await nextTick();
    expect(element.style.height).toBe("140px");
    scrollHeight = 24;
    await wrapper.get("form").trigger("submit");
    await nextTick();
    await nextTick();
    expect(element.value).toBe("");
    expect(Number.parseFloat(element.style.height)).toBeLessThan(140);
    expect(element.style.overflowY).toBe("hidden");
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
          memberId: "m1",
          state: "queued",
          dependsOn: [],
          attempt: 0,
          revision: 1,
        }],
        members: [{ id: "m1", name: "Reviewer" }],
        events: [makeEvent("t1", 1, { turnId: "turn-q", payload: { text: "Queued prompt", role: "user" } })],
      },
    });
    expect(wrapper.get('[data-test="queue-strip"]').text()).toContain("Queued prompt");
    expect(wrapper.get('[data-test="queue-strip"]').get('.queue-member').text()).toBe("Reviewer");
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

  it("keeps an unavailable upload target scoped to that machine", async () => {
    const { store } = setupStore({
      "plugin.attachments.upload": () => {
        throw new ThreadRpcError("METHOD_NOT_FOUND", 404);
      },
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, draftKey: "i1:t1" },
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

    await wrapper.setProps({
      scope: { instanceId: "i2", threadId: "t2" },
      draftKey: "i2:t2",
    });
    await nextTick();
    expect(wrapper.find('[data-test="thread-composer-attach"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="composer-attachments-unavailable"]').exists()).toBe(false);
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

  it("drops an upload that resolves after the composer moved to another thread", async () => {
    const pending = deferred<ManagedAttachment>();
    const { fake, store } = setupStore({
      "plugin.attachments.upload": () => pending.promise,
    });
    const wrapper = mount(ThreadComposer, {
      props: { adapter: adapterFor("session"), scope, store, draftKey: "i1:t1" },
    });
    const input = wrapper.get('[data-test="thread-composer-file-input"]');
    Object.defineProperty(input.element, "files", {
      configurable: true,
      value: [makeFile("old-thread.png", "image/png")],
    });
    await input.trigger("change");
    await vi.waitFor(() => {
      expect(fake.calls.some((call) => call.name === "plugin.attachments.upload")).toBe(true);
    });

    await wrapper.setProps({
      scope: { instanceId: "i1", threadId: "t2" },
      draftKey: "i1:t2",
    });
    await nextTick();
    pending.resolve(uploaded({ id: "stale-attachment", filename: "old-thread.png" }));
    await flushPromises();

    expect(wrapper.find('[data-test="composer-attachments"]').exists()).toBe(false);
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
  it("ignores a read response for the previous scope", async () => {
    const first = deferred<ReadManagedAttachment>();
    const second = deferred<ReadManagedAttachment>();
    const { fake, store } = setupStore({
      "plugin.attachments.read": (input) => (
        (input as { threadId: string }).threadId === "t1" ? first.promise : second.promise
      ),
    });
    const create = vi.fn(() => "blob:current");
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: create });
    const wrapper = mount(AttachmentViewer, {
      props: { open: true, scope, store, attachments: [uploaded()] },
      attachTo: document.body,
    });
    await vi.waitFor(() => {
      expect(fake.calls.some((call) => call.name === "plugin.attachments.read")).toBe(true);
    });

    await wrapper.setProps({ scope: { instanceId: "i1", threadId: "t2" } });
    await flushPromises();
    first.resolve({ ...uploaded(), contentBase64: btoa("old") });
    await flushPromises();
    expect(create).not.toHaveBeenCalled();

    second.resolve({ ...uploaded(), contentBase64: btoa("new") });
    await flushPromises();
    expect(create).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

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
