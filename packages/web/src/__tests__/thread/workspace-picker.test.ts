import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ThreadDialog from "../../thread/ThreadDialog.vue";
import { createThreadEngine } from "../../thread/store";
import { ThreadRpcError } from "../../thread/transport";
import {
  cleanWorkspacePathInput,
  deriveWorkspaceName,
  filterWorkspacesByKeyword,
  findWorkspaceByPath,
  isAbsoluteWorkspacePath,
  normalizeWorkspacePath,
  workspacePathKey,
} from "../../lib/workspace-path";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./helpers";

const wrappers: VueWrapper[] = [];
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
});

interface DialogHandlers {
  [name: string]: (input: unknown, routing?: { instanceId?: string }) => unknown;
}

interface MountOptions {
  kind?: "session" | "direct" | "group" | "topic";
  instanceId?: string;
  locale?: string;
  handlers?: DialogHandlers;
  workspaces?: ReturnType<typeof makeWorkspace>[];
  attachToBody?: boolean;
}

function mountDialog(options: MountOptions = {}) {
  const workspaces = options.workspaces ?? [makeWorkspace("w1", { name: "repo", cwd: "/repo" })];
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1"), makeRuntimeStatus("i2")] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", workspaces: workspaces.map((entry) => entry.id) }] }),
    "workspaces.list": () => ({ workspaces }),
    "runtime.models.get": () => ({ models: [{ modelId: "m1", name: "One" }] }),
    "runtime.capabilities.get": () => ({
      models: [{ modelId: "m1", name: "One" }],
      efforts: { available: ["low", "high"], current: "low", known: true },
      commands: {},
    }),
    "threads.create": () => ({ thread: makeThread({ id: "t-new", kind: options.kind ?? "session" }) }),
    "threads.get": () => ({ thread: makeThread({ id: "t-new", kind: options.kind ?? "session", revision: 3 }) }),
    "threads.update": () => ({ thread: makeThread({ id: "t-new", kind: options.kind ?? "session", revision: 3 }) }),
    "threads.switch.set": () => ({ thread: makeThread({ id: "t-new", kind: options.kind ?? "session", revision: 2 }) }),
    "plugin.bots.allocateWorkspace": () => ({
      workspace: { id: "w-bot", name: "bot-t-new", cwd: "/plugins/bot/workspaces/t-new" },
      bot: { revision: 2, workspaceId: "w-bot" },
    }),
    "participants.mutate": () => ({
      member: { id: "member-1", threadId: "t-new", profileId: "profile-1", role: "member", enabled: true, revision: 1 },
    }),
    "policies.update": () => ({
      policy: { routing: "lead", collaboration: "dispatch", memory: "on", isolation: "shared" },
      revision: 1,
    }),
    "workspaces.mutate": (input) => {
      const create = input as { name: string; cwd: string };
      return { workspace: makeWorkspace(`w-${create.name}`, { name: create.name, cwd: create.cwd }) };
    },
    ...(options.handlers ?? {}),
  });
  const store = createThreadEngine(fake.client);
  const wrapper = mount(ThreadDialog, {
    props: {
      open: true,
      kind: options.kind ?? "session",
      instanceId: options.instanceId ?? "i1",
      locale: options.locale ?? "en",
      store,
    },
    ...(options.attachToBody ? { attachTo: document.body } : {}),
  });
  wrappers.push(wrapper);
  return { fake, store, wrapper };
}

async function settle(): Promise<void> {
  await flushPromises();
  await flushPromises();
  await nextTick();
  await flushPromises();
}

async function openPicker(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('[data-test="thread-dialog-workspace"]').trigger("click");
  await settle();
}

async function typeQuery(wrapper: VueWrapper, value: string): Promise<void> {
  await wrapper.get('[data-test="workspace-picker-input"]').setValue(value);
  await settle();
}

function trigger(wrapper: VueWrapper) {
  return wrapper.get('[data-test="thread-dialog-workspace"]');
}

function pickerInput(wrapper: VueWrapper) {
  return wrapper.get('[data-test="workspace-picker-input"]');
}

describe("workspace path helpers", () => {
  it("cleans quotes, normalizes separators and trailing slashes, and folds Windows case only for comparison", () => {
    expect(cleanWorkspacePathInput("  ' /work/project/ '  ")).toBe("/work/project/");
    expect(normalizeWorkspacePath('"D:\\\\Work\\\\App\\\\"')).toBe("D:/Work/App");
    expect(normalizeWorkspacePath("/repo/src//")).toBe("/repo/src");
    expect(normalizeWorkspacePath("/")).toBe("/");
    expect(normalizeWorkspacePath("D:\\")).toBe("D:/");
    expect(normalizeWorkspacePath("\\\\server\\share\\dir\\")).toBe("//server/share/dir");
    expect(workspacePathKey("D:\\Work\\App\\")).toBe(workspacePathKey("d:/work/app"));
    expect(workspacePathKey("/Repo/App")).not.toBe(workspacePathKey("/repo/app"));
    expect(isAbsoluteWorkspacePath("D:\\work")).toBe(true);
    expect(isAbsoluteWorkspacePath("\\\\server\\share")).toBe(true);
    expect(isAbsoluteWorkspacePath("/work")).toBe(true);
    expect(isAbsoluteWorkspacePath("./work")).toBe(false);
    expect(isAbsoluteWorkspacePath("work/project")).toBe(false);
  });

  it("derives unique workspace names including drive roots, root, and incrementing suffixes", () => {
    expect(deriveWorkspaceName("/", [])).toBe("root");
    expect(deriveWorkspaceName("D:\\", [])).toBe("d-drive");
    expect(deriveWorkspaceName("/work/alpha/", [])).toBe("alpha");
    expect(deriveWorkspaceName("/work/alpha/", ["alpha", "alpha-2"])).toBe("alpha-3");
    expect(deriveWorkspaceName("/work/Alpha/", ["alpha"])).toBe("Alpha-2");
  });

  it("filters by name and slash-normalized cwd and matches workspace paths", () => {
    const workspaces = [
      makeWorkspace("w1", { name: "repo", cwd: "/repo" }),
      makeWorkspace("w2", { name: "api", cwd: "D:\\Work\\Api" }),
    ];
    expect(filterWorkspacesByKeyword(workspaces, "work/api").map((entry) => entry.id)).toEqual(["w2"]);
    expect(filterWorkspacesByKeyword(workspaces, "repo").map((entry) => entry.id)).toEqual(["w1"]);
    expect(findWorkspaceByPath(workspaces, ' "d:/work/api/" ')?.id).toBe("w2");
    expect(findWorkspaceByPath(workspaces, "/other")).toBeUndefined();
  });
});

describe("WorkspacePicker", () => {
  it("filters workspaces, moves the keyboard highlight, and selects with Enter", async () => {
    const { fake, wrapper } = mountDialog({
      attachToBody: true,
      workspaces: [
        makeWorkspace("w1", { name: "repo", cwd: "/repo" }),
        makeWorkspace("w2", { name: "api", cwd: "D:\\Work\\Api" }),
      ],
    });
    await settle();
    await openPicker(wrapper);

    expect(wrapper.findAll('[data-test="workspace-option"]').map((option) => option.attributes("data-value"))).toEqual(["w1", "w2"]);
    expect(wrapper.get('[data-test="workspace-option"][data-value="w1"]').attributes("data-highlighted")).toBe("true");
    await pickerInput(wrapper).trigger("keydown", { key: "ArrowDown" });
    expect(wrapper.get('[data-test="workspace-option"][data-value="w2"]').attributes("data-highlighted")).toBe("true");
    await pickerInput(wrapper).trigger("keydown", { key: "ArrowUp" });
    expect(wrapper.get('[data-test="workspace-option"][data-value="w1"]').attributes("data-highlighted")).toBe("true");

    await typeQuery(wrapper, "work/api");
    expect(wrapper.findAll('[data-test="workspace-option"]').map((option) => option.attributes("data-value"))).toEqual(["w2"]);
    await pickerInput(wrapper).trigger("keydown", { key: "Enter", isComposing: true });
    await settle();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(true);
    expect(trigger(wrapper).attributes("data-selected")).toBe("w1");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();

    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(false);
    expect(trigger(wrapper).attributes("data-selected")).toBe("w2");
    expect(document.activeElement).toBe(trigger(wrapper).element);
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
  });

  it("recognizes an existing workspace path regardless of quotes, trailing slash, and Windows case", async () => {
    const { fake, wrapper } = mountDialog({
      workspaces: [
        makeWorkspace("w1", { name: "App", cwd: "D:\\Work\\App" }),
        makeWorkspace("w2", { name: "repo", cwd: "/repo" }),
      ],
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, '  "d:/work/app/"  ');
    expect(wrapper.get('[data-test="workspace-picker-status"]').text()).toContain('Will reuse existing workspace "App"');
    expect(wrapper.find('[data-test="workspace-picker-use-path"]').exists()).toBe(false);
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(trigger(wrapper).attributes("data-selected")).toBe("w1");
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);

    await openPicker(wrapper);
    await typeQuery(wrapper, "/repo//");
    expect(wrapper.get('[data-test="workspace-picker-status"]').text()).toContain('Will reuse existing workspace "repo"');
    await wrapper.get('[data-test="workspace-picker-use-existing"]').trigger("click");
    await settle();
    expect(trigger(wrapper).attributes("data-selected")).toBe("w2");
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
  });

  it("derives a unique name for a new absolute path, stages it, and clears it without writes on cancel", async () => {
    const { fake, wrapper } = mountDialog({
      workspaces: [
        makeWorkspace("w1", { name: "repo", cwd: "/repo" }),
        makeWorkspace("w2", { name: "project", cwd: "/srv/project" }),
        makeWorkspace("w3", { name: "project-2", cwd: "/srv/project-2" }),
      ],
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/new/project/");
    expect(wrapper.get('[data-test="workspace-picker-create-hint"]').text()).toBe('Will create workspace "project-3" on submit');
    await wrapper.get('[data-test="workspace-picker-use-path"]').trigger("click");
    await settle();

    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(false);
    expect(trigger(wrapper).attributes("data-selected")).toBe("");
    expect(trigger(wrapper).attributes("data-custom")).toBe("1");
    expect(trigger(wrapper).text()).toContain("+ project-3");
    expect(trigger(wrapper).text()).toContain("/new/project");
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
    expect(fake.calls.some((call) => call.name === "threads.create")).toBe(false);

    await wrapper.get('[data-test="thread-dialog-close"]').trigger("click");
    await settle();
    expect(wrapper.emitted("close")).toHaveLength(1);
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
    expect(fake.calls.some((call) => call.name === "threads.create")).toBe(false);

    await wrapper.setProps({ open: false });
    await settle();
    await wrapper.setProps({ open: true });
    await settle();
    expect(trigger(wrapper).attributes("data-custom")).toBeUndefined();
    expect(trigger(wrapper).attributes("data-selected")).toBe("w1");
  });

  it("blocks relative paths with a warning, strips wrapping quotes, and stages a new path on Enter", async () => {
    const { fake, wrapper } = mountDialog();
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "./foo");
    expect(wrapper.get('[data-test="workspace-picker-warn"]').text()).toBe("Enter an absolute path, or browse folders below");
    expect(wrapper.find('[data-test="workspace-picker-use-path"]').exists()).toBe(false);
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(true);
    expect(trigger(wrapper).attributes("data-custom")).toBeUndefined();

    await typeQuery(wrapper, "~");
    expect(wrapper.get('[data-test="workspace-picker-warn"]').text()).toBe("Enter an absolute path, or browse folders below");

    await typeQuery(wrapper, '"D:\\\\New\\\\Folder\\\\"');
    expect(wrapper.get('[data-test="workspace-picker-create-hint"]').text()).toBe('Will create workspace "Folder" on submit');
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(false);
    expect(trigger(wrapper).attributes("data-custom")).toBe("1");
    expect(trigger(wrapper).text()).toContain("+ Folder");
    expect(trigger(wrapper).text()).toContain("D:/New/Folder");
    expect(fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
  });
});

describe("ThreadDialog automatic workspace creation", () => {
  it("creates the workspace before the session, updates the store, and never probes models with the unregistered path", async () => {
    const { fake, store, wrapper } = mountDialog();
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/new/");
    const modelCallsBefore = fake.calls.filter((call) => call.name === "runtime.models.get").length;
    const capabilityCallsBefore = fake.calls.filter((call) => call.name === "runtime.capabilities.get").length;
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(trigger(wrapper).attributes("data-custom")).toBe("1");
    expect(fake.calls.filter((call) => call.name === "runtime.models.get")).toHaveLength(modelCallsBefore);
    expect(fake.calls.filter((call) => call.name === "runtime.capabilities.get")).toHaveLength(capabilityCallsBefore);

    await wrapper.get("form").trigger("submit");
    await settle();

    const mutateIndex = fake.calls.findIndex((call) => call.name === "workspaces.mutate");
    const createIndex = fake.calls.findIndex((call) => call.name === "threads.create");
    expect(mutateIndex).toBeGreaterThan(-1);
    expect(createIndex).toBeGreaterThan(mutateIndex);
    expect(fake.calls[mutateIndex]?.input).toEqual({
      instanceId: "i1",
      action: "create",
      name: "new",
      cwd: "/work/new",
    });
    expect((fake.calls[createIndex]?.input as { workspace?: string }).workspace).toBe("w-new");
    expect(store.data.workspaces.i1?.some((workspace) => workspace.id === "w-new" && workspace.cwd === "/work/new")).toBe(true);
    for (const call of fake.calls) {
      if (call.name === "runtime.models.get" || call.name === "runtime.capabilities.get") {
        expect((call.input as { workspace?: string }).workspace).not.toBe("/work/new");
      }
    }
    expect(trigger(wrapper).attributes("data-selected")).toBe("w-new");
    expect(trigger(wrapper).attributes("data-custom")).toBeUndefined();
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("accepts an existing workspace returned for the same directory and does not create another", async () => {
    const { fake, wrapper } = mountDialog({
      handlers: {
        "workspaces.mutate": () => ({
          workspace: makeWorkspace("w-existing", { name: "existing", cwd: "/work/late" }),
        }),
      },
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/late/");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(1);
    expect((fake.calls.find((call) => call.name === "threads.create")?.input as { workspace?: string }).workspace).toBe("w-existing");
    expect(trigger(wrapper).attributes("data-selected")).toBe("w-existing");
  });

  it("on conflict refresh reuses a matching directory instead of inventing another name", async () => {
    let listCalls = 0;
    const existing = makeWorkspace("w-existing", { name: "late", cwd: "/work/late" });
    const { fake, wrapper } = mountDialog({
      handlers: {
        "workspaces.list": () => {
          listCalls += 1;
          return { workspaces: listCalls === 1 ? [makeWorkspace("w1", { name: "repo", cwd: "/repo" })] : [makeWorkspace("w1", { name: "repo", cwd: "/repo" }), existing] };
        },
        "workspaces.mutate": () => {
          throw new ThreadRpcError("workspace-conflict", 409, "workspace already exists: late");
        },
      },
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/late/");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(1);
    expect(listCalls).toBeGreaterThanOrEqual(2);
    expect((fake.calls.find((call) => call.name === "threads.create")?.input as { workspace?: string }).workspace).toBe("w-existing");
  });

  it("increments the derived name on workspace-conflict and retries at most twice", async () => {
    const attempted: string[] = [];
    let mutateCalls = 0;
    const { fake, wrapper } = mountDialog({
      handlers: {
        "workspaces.mutate": (input) => {
          mutateCalls += 1;
          const create = input as { name: string; cwd: string };
          attempted.push(create.name);
          if (mutateCalls < 3) throw new ThreadRpcError("workspace-conflict", 409, `workspace already exists: ${create.name}`);
          return { workspace: makeWorkspace("w-third", { name: create.name, cwd: create.cwd }) };
        },
      },
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/late/");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(attempted).toEqual(["late", "late-2", "late-3"]);
    expect((fake.calls.find((call) => call.name === "threads.create")?.input as { workspace?: string }).workspace).toBe("w-third");

    const failed = mountDialog({
      handlers: {
        "workspaces.mutate": () => {
          throw new ThreadRpcError("workspace-conflict", 409, "workspace already exists: late");
        },
      },
    });
    await settle();
    await openPicker(failed.wrapper);
    await typeQuery(failed.wrapper, "/work/late/");
    await pickerInput(failed.wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    await failed.wrapper.get("form").trigger("submit");
    await settle();
    expect(failed.fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(3);
    expect(failed.fake.calls.some((call) => call.name === "threads.create")).toBe(false);
    expect(failed.wrapper.get('[data-test="thread-dialog-error"]').text()).toContain("already exists");
    expect(trigger(failed.wrapper).attributes("data-custom")).toBe("1");
  });

  it("does not create a duplicate workspace when the session create fails and is retried", async () => {
    let createCalls = 0;
    const { fake, wrapper } = mountDialog({
      handlers: {
        "threads.create": (input) => {
          createCalls += 1;
          if (createCalls === 1) throw new Error("session create failed");
          return { thread: makeThread({ id: "t-retry", kind: "session", workspaceId: (input as { workspace?: string }).workspace }) };
        },
      },
    });
    await settle();
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/new/");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    await wrapper.get("form").trigger("submit");
    await settle();

    expect(wrapper.get('[data-test="thread-dialog-error"]').text()).toContain("session create failed");
    expect(fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(1);
    expect(trigger(wrapper).attributes("data-selected")).toBe("w-new");
    expect(trigger(wrapper).attributes("data-custom")).toBeUndefined();

    await wrapper.get("form").trigger("submit");
    await settle();
    expect(fake.calls.filter((call) => call.name === "workspaces.mutate")).toHaveLength(1);
    const createInputs = fake.calls.filter((call) => call.name === "threads.create").map((call) => call.input as { workspace?: string });
    expect(createInputs).toHaveLength(2);
    expect(createInputs[0]?.workspace).toBe("w-new");
    expect(createInputs[1]?.workspace).toBe("w-new");
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("shows clear errors for reserved, missing, and invalid folders while keeping the draft path", async () => {
    const cases: Array<{ code: string; detail: string; message: string }> = [
      { code: "dedicated-workspace-restricted", detail: "Bot-private workspaces are allocated by Bot lifecycle only", message: "reserved for Bot-private workspaces" },
      { code: "workspace-directory-not-found", detail: "folder does not exist", message: "doesn't exist or isn't a directory" },
      { code: "invalid-workspace-path", detail: "path must be absolute", message: "must be absolute" },
    ];
    for (const entry of cases) {
      const { fake, wrapper } = mountDialog({
        handlers: {
          "workspaces.mutate": () => { throw new ThreadRpcError(entry.code, 400, entry.detail); },
        },
      });
      await settle();
      await openPicker(wrapper);
      await typeQuery(wrapper, "/work/bad/");
      await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
      await settle();
      await wrapper.get("form").trigger("submit");
      await settle();
      expect(wrapper.get('[data-test="thread-dialog-error"]').text()).toContain(entry.message);
      expect(fake.calls.some((call) => call.name === "threads.create")).toBe(false);
      expect(trigger(wrapper).attributes("data-custom")).toBe("1");
      expect(trigger(wrapper).attributes("data-selected")).toBe("");
    }
  });

  it("creates a public Bot workspace from a staged path while a private Bot still makes none", async () => {
    const direct = mountDialog({ kind: "direct" });
    await settle();
    await direct.wrapper.get('[data-test="bot-workspace-public"]').trigger("click");
    await settle();
    await openPicker(direct.wrapper);
    await typeQuery(direct.wrapper, "/work/bot-public/");
    await pickerInput(direct.wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(trigger(direct.wrapper).attributes("data-custom")).toBe("1");
    await direct.wrapper.get("form").trigger("submit");
    await settle();
    expect(direct.fake.calls.find((call) => call.name === "workspaces.mutate")?.input).toEqual({
      instanceId: "i1",
      action: "create",
      name: "bot-public",
      cwd: "/work/bot-public",
    });
    expect((direct.fake.calls.find((call) => call.name === "threads.create")?.input as { workspace?: string }).workspace).toBe("w-bot-public");
    expect(direct.fake.calls.some((call) => call.name === "plugin.bots.allocateWorkspace")).toBe(false);

    const privateBot = mountDialog({ kind: "direct" });
    await settle();
    await privateBot.wrapper.get("form").trigger("submit");
    await settle();
    expect(privateBot.fake.calls.some((call) => call.name === "workspaces.mutate")).toBe(false);
    expect(privateBot.fake.calls.some((call) => call.name === "plugin.bots.allocateWorkspace")).toBe(true);
  });

  it("creates the workspace before attaching a native session when a custom path is staged", async () => {
    const { fake, wrapper } = mountDialog({
      handlers: {
        "plugin.native_sessions.list": () => ({
          supported: true,
          cwd: "/repo",
          sessions: [{ sessionId: "s1", title: "Alpha" }],
        }),
        "plugin.native_sessions.attach": () => ({
          thread: makeThread({ id: "attached-thread" }),
          created: true,
          agentSessionId: "s1",
        }),
      },
    });
    await settle();
    await wrapper.get('[data-test="thread-dialog-mode-attach"]').trigger("click");
    await settle();
    await wrapper.get('[data-test="thread-native-session-s1"]').trigger("click");
    await openPicker(wrapper);
    await typeQuery(wrapper, "/work/attach/");
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(trigger(wrapper).attributes("data-custom")).toBe("1");
    expect((wrapper.get('[data-test="thread-dialog-submit"]').element as HTMLButtonElement).disabled).toBe(false);
    await wrapper.get("form").trigger("submit");
    await settle();

    const mutateIndex = fake.calls.findIndex((call) => call.name === "workspaces.mutate");
    const attachIndex = fake.calls.findIndex((call) => call.name === "plugin.native_sessions.attach");
    expect(mutateIndex).toBeGreaterThan(-1);
    expect(attachIndex).toBeGreaterThan(mutateIndex);
    expect((fake.calls[attachIndex]?.input as { workspace?: string }).workspace).toBe("w-attach");
    expect(wrapper.emitted("created")?.[0]?.[0]).toMatchObject({ thread: { id: "attached-thread" } });
  });
});

describe("WorkspacePicker DirectoryPicker flow and Escape layers", () => {
  function browseResult(path: string) {
    return {
      currentPath: path,
      home: "/home",
      roots: ["/"],
      entries: [],
      truncated: false,
    };
  }

  it("browses for a folder, fills the normalized path with live status, and confirms with Enter", async () => {
    const { wrapper } = mountDialog({
      handlers: {
        "plugin.admin.browseDir": () => browseResult("/new/selected/"),
      },
    });
    await settle();
    await openPicker(wrapper);
    await wrapper.get('[data-test="workspace-browse-folder"]').trigger("click");
    await settle();
    const dialog = document.querySelector('[data-test="dp-dialog"]');
    expect(dialog).toBeTruthy();
    const confirm = document.querySelector('[data-test="dp-confirm"]');
    expect(confirm).toBeTruthy();
    confirm!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await settle();

    expect(document.querySelector('[data-test="dp-dialog"]')).toBeFalsy();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(true);
    expect((pickerInput(wrapper).element as HTMLInputElement).value).toBe("/new/selected");
    expect(wrapper.get('[data-test="workspace-picker-create-hint"]').text()).toBe('Will create workspace "selected" on submit');
    expect(wrapper.find('[data-test="workspace-picker-use-path"]').exists()).toBe(true);
    await pickerInput(wrapper).trigger("keydown", { key: "Enter" });
    await settle();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(false);
    expect(trigger(wrapper).attributes("data-custom")).toBe("1");
    expect(trigger(wrapper).text()).toContain("/new/selected");
  });

  it("uses one Escape per layer: directory picker, dropdown, then the dialog", async () => {
    const { wrapper } = mountDialog({
      attachToBody: true,
      handlers: {
        "plugin.admin.browseDir": () => browseResult("/repo"),
      },
    });
    await settle();
    await openPicker(wrapper);
    await wrapper.get('[data-test="workspace-browse-folder"]').trigger("click");
    await settle();
    const directory = document.querySelector('[data-test="dp-dialog"]');
    expect(directory).toBeTruthy();

    directory!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('[data-test="dp-dialog"]')).toBeFalsy();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(wrapper.get('[data-test="workspace-browse-folder"]').element);

    await wrapper.get('[data-test="workspace-browse-folder"]').trigger("keydown", { key: "Escape" });
    await settle();
    expect(wrapper.find('[data-test="workspace-picker-panel"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="thread-dialog"]').exists()).toBe(true);
    expect(document.activeElement).toBe(trigger(wrapper).element);
    expect(wrapper.emitted("close")).toBeUndefined();

    await trigger(wrapper).trigger("keydown", { key: "Escape" });
    await settle();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});

describe("WorkspacePicker viewport panel (R2/D1)", () => {
  it("pins the fixed viewport placement without teleporting the panel out of the subtree", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "..", "..", "components", "WorkspacePicker.vue"), "utf8");
    // The panel escapes the dialog body's overflow clip via viewport-fixed
    // positioning + the shared placement primitive (SelectMenu's recipe) —
    // deliberately NOT Teleport, so wrapper.findAll still finds the options
    // in the component subtree (dialog-ux / bot-create-wizard contracts).
    expect(source).not.toContain("Teleport");
    expect(source).toContain("measureDropdownPlacement");
    expect(source).toContain("position: fixed");
    expect(source).toContain("z-index: 60");
    expect(source).toContain('addEventListener("scroll", onScroll, true)');
    expect(source).toContain('addEventListener("resize", onResizePlace)');
    // The dialog entrance animation fills forwards with an identity transform,
    // which would trap the fixed panel inside the dialog's clipping box.
    expect(source).toContain("releaseDialogContainingBlock");
    expect(source).toContain('dialog.style.animation = "none"');
  });
});
