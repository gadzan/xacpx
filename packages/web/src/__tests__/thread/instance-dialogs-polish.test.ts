import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { api } from "../../api/client";
import { ThreadRpcError } from "../../thread/client";
import { createThreadEngine } from "../../thread/store";
import ManageInstanceDialog from "../../components/ManageInstanceDialog.vue";
import AddInstanceDialog from "../../components/AddInstanceDialog.vue";
import InstanceFeaturesPanel from "../../components/InstanceFeaturesPanel.vue";
import { deferred, fakeClient } from "./helpers";

vi.mock("../../api/client", () => ({
  api: {
    post: vi.fn(),
    patch: vi.fn(),
    del: vi.fn(),
    get: vi.fn(),
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

function onlineStore(online = true) {
  const fake = fakeClient({
    "remote.instances.list": () => ({
      instances: [
        { instanceId: "i1", online, capabilities: [], name: "Gadzan-LEGION", driver: "codex" },
        { instanceId: "i2", online: true, capabilities: [], name: "Gadzan-MAC" },
      ],
    }),
  });
  return createThreadEngine(fake.client);
}

function featuresSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    permissionMode: "approve-all",
    remote: { enabled: false, allowedAgents: [] },
    desktop: { enabled: false, available: true },
    terminal: { enabled: true, idleTimeoutSeconds: 900 },
    files: { writeEnabled: true },
    ...overrides,
  };
}

function diagnostics(detail = "not configured") {
  return {
    autoCollab: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail },
    jev: { available: true, configured: true, config: "configured", probe: "ok", status: "ready", detail: "probe ready" },
  };
}

describe("ManageInstanceDialog instance header", () => {
  it("keeps a healthy machine quiet instead of painting an online dot", async () => {
    const store = onlineStore(true);
    await store.loadRemoteInstances(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-test="manage-instance-status"]').exists()).toBe(false);
    expect(wrapper.find('.manage-status-dot').exists()).toBe(false);
    expect(wrapper.text()).toContain("Gadzan-LEGION");
    expect(wrapper.text()).toContain("i1");
    expect(wrapper.text()).toContain("codex");
  });

  it("shows an offline pill for a disconnected instance and no invented state for an unknown one", async () => {
    const store = onlineStore(false);
    await store.loadRemoteInstances(true);
    const offline = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();
    expect(offline.get('[data-test="manage-instance-status"]').attributes("data-state")).toBe("offline");
    expect(offline.get('[data-test="manage-instance-status"]').text()).toContain("Offline");

    const unknown = mount(ManageInstanceDialog, { props: { store, instanceId: "ghost" } });
    await flushPromises();
    expect(unknown.get('[data-test="manage-instance-status"]').attributes("data-state")).toBe("unknown");
    expect(unknown.get('[data-test="manage-instance-status"]').text()).toContain("Status unknown");
  });
});

describe("ManageInstanceDialog unpair safety", () => {
  it("requires a second click, disarms on Escape, and only fires one delete", async () => {
    vi.mocked(api.del).mockResolvedValue({ ok: true });
    const store = onlineStore(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="manage-instance-remove"]').trigger("click");
    expect(vi.mocked(api.del)).not.toHaveBeenCalled();
    expect(wrapper.get('[data-test="manage-instance-remove"]').text()).toContain("Confirm unpair");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();
    expect(wrapper.get('[data-test="manage-instance-remove"]').text()).toContain("Unpair");

    await wrapper.get('[data-test="manage-instance-remove"]').trigger("click");
    await wrapper.get('[data-test="manage-instance-remove"]').trigger("click");
    await flushPromises();
    expect(vi.mocked(api.del)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.del)).toHaveBeenCalledWith("/api/instances/i1");
    expect(wrapper.emitted("removed")?.at(-1)).toEqual(["i1"]);
  });

  it("keeps the failure in place with a retry that succeeds", async () => {
    vi.mocked(api.del)
      .mockRejectedValueOnce(new Error("relay offline"))
      .mockResolvedValueOnce({ ok: true });
    const store = onlineStore(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="manage-instance-remove"]').trigger("click");
    await wrapper.get('[data-test="manage-instance-remove"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="manage-instance-remove-error"]').text()).toContain("relay offline");
    expect(wrapper.emitted("removed")).toBeUndefined();

    await wrapper.get('[data-test="manage-instance-remove-retry"]').trigger("click");
    await flushPromises();
    expect(vi.mocked(api.del)).toHaveBeenCalledTimes(2);
    expect(wrapper.emitted("removed")?.at(-1)).toEqual(["i1"]);
  });

  it("locks rename and unpair while a mutation is in flight", async () => {
    const pending = deferred<unknown>();
    vi.mocked(api.patch).mockReturnValueOnce(pending.promise as Promise<unknown>);
    const store = onlineStore(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="manage-instance-name"]').setValue("Renamed");
    await wrapper.get('[data-test="manage-instance-rename"]').trigger("click");
    expect(wrapper.get('[data-test="manage-instance-rename"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="manage-instance-rename"]').trigger("click");
    expect(vi.mocked(api.patch)).toHaveBeenCalledTimes(1);

    pending.resolve({ ok: true });
    await flushPromises();
    expect(wrapper.get('[data-test="manage-instance-rename"]').attributes("disabled")).toBeUndefined();
  });

  it("drops a rename response that lands after the dialog switched instances", async () => {
    const pending = deferred<unknown>();
    vi.mocked(api.patch).mockReturnValueOnce(pending.promise as Promise<unknown>);
    const store = onlineStore(true);
    await store.loadRemoteInstances(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="manage-instance-name"]').setValue("Renamed");
    await wrapper.get('[data-test="manage-instance-rename"]').trigger("click");
    await wrapper.setProps({ instanceId: "i2" });
    pending.resolve({ ok: true });
    await flushPromises();

    expect(wrapper.emitted("changed")).toBeUndefined();
    expect(wrapper.find('[data-test="manage-instance-error"]').exists()).toBe(false);
    expect((wrapper.get('[data-test="manage-instance-name"]').element as HTMLInputElement).value).toBe("Gadzan-MAC");
  });
});

describe("ManageInstanceDialog keyboard", () => {
  it("closes on Escape when it owns the top layer but not when a nested layer is above it", async () => {
    const store = onlineStore(true);
    const wrapper = mount(ManageInstanceDialog, { props: { store, instanceId: "i1" } });
    await flushPromises();

    const { pushModal } = await import("../../lib/mobile-back");
    const removeNested = pushModal({ id: "dp-dialog", close: () => {}, mobileOnly: false });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toBeUndefined();

    removeNested();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await flushPromises();
    expect(wrapper.emitted("close")).toHaveLength(1);
  });
});

describe("AddInstanceDialog pairing flow", () => {
  function stubClipboard(writeText: (value: string) => Promise<void>) {
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  }

  it("ignores Enter while an IME composition is open and submits on a plain Enter", async () => {
    stubClipboard(vi.fn(async () => {}));
    vi.mocked(api.post).mockResolvedValue({ token: "pair-token" });
    const wrapper = mount(AddInstanceDialog);
    const input = wrapper.get('[data-test="add-instance-name"]');

    await input.setValue("LEGION");
    const composing = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true });
    input.element.dispatchEvent(composing);
    await flushPromises();
    expect(vi.mocked(api.post)).not.toHaveBeenCalled();

    await input.trigger("keydown.enter");
    await flushPromises();
    expect(vi.mocked(api.post)).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[data-test="add-instance-command"]').text()).toContain("--token pair-token");
  });

  it("guards against a second submit while the token request is in flight", async () => {
    stubClipboard(vi.fn(async () => {}));
    const pending = deferred<{ token: string }>();
    vi.mocked(api.post).mockReturnValueOnce(pending.promise as unknown as Promise<{ token: string }>);
    const wrapper = mount(AddInstanceDialog);
    await wrapper.get('[data-test="add-instance-name"]').setValue("LEGION");

    await wrapper.get('[data-test="add-instance-generate"]').trigger("click");
    await wrapper.get('[data-test="add-instance-generate"]').trigger("click");
    expect(vi.mocked(api.post)).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[data-test="add-instance-generate"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="add-instance-generate"]').text()).toContain("Generating");

    pending.resolve({ token: "pair-token" });
    await flushPromises();
    expect(wrapper.find('[data-test="add-instance-command"]').exists()).toBe(true);
  });

  it("refuses to build a command when the relay returns no token", async () => {
    stubClipboard(vi.fn(async () => {}));
    vi.mocked(api.post).mockResolvedValue({ token: "  " });
    const wrapper = mount(AddInstanceDialog);
    await wrapper.get('[data-test="add-instance-name"]').setValue("LEGION");
    await wrapper.get('[data-test="add-instance-generate"]').trigger("click");
    await flushPromises();

    expect(wrapper.get('[data-test="add-instance-error"]').text()).toContain("no pairing token");
    expect(wrapper.find('[data-test="add-instance-command"]').exists()).toBe(false);
    // The name is still editable so the user can retry without retyping it.
    expect((wrapper.get('[data-test="add-instance-name"]').element as HTMLInputElement).value).toBe("LEGION");
  });

  it("reports clipboard failure while keeping the command selectable", async () => {
    stubClipboard(async () => { throw new Error("denied"); });
    const wrapper = mount(AddInstanceDialog);
    await wrapper.get('[data-test="add-instance-name"]').setValue("LEGION");
    const originalExec = document.execCommand;
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
    vi.mocked(api.post).mockResolvedValue({ token: "pair-token" });
    await wrapper.get('[data-test="add-instance-generate"]').trigger("click");
    await flushPromises();

    expect(wrapper.find('[data-test="add-instance-copy-error"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="add-instance-copy"]').attributes("data-state")).toBe("failed");
    expect(wrapper.get('[data-test="add-instance-command"]').text()).toContain("xacpx channel add relay");
    Object.defineProperty(document, "execCommand", { value: originalExec, configurable: true });
  });

  it("shows copied feedback after a successful auto-copy", async () => {
    const writeText = vi.fn(async () => {});
    stubClipboard(writeText);
    vi.mocked(api.post).mockResolvedValue({ token: "pair-token" });
    const wrapper = mount(AddInstanceDialog);
    await wrapper.get('[data-test="add-instance-name"]').setValue("LEGION");
    await wrapper.get('[data-test="add-instance-generate"]').trigger("click");
    await flushPromises();

    expect(writeText).toHaveBeenCalledWith(expect.stringContaining("--token pair-token"));
    expect(wrapper.get('[data-test="add-instance-copy"]').attributes("data-state")).toBe("copied");
    expect(wrapper.get('[data-test="add-instance-copy"]').text()).toContain("Copied");
  });
});

describe("InstanceFeaturesPanel switch rows", () => {
  it("persists a switch flip immediately and reflects the server value", async () => {
    let snapshot = featuresSnapshot();
    const fake = fakeClient({
      "plugin.admin.features.get": () => ({ features: snapshot, diagnostics: diagnostics() }),
      "plugin.admin.features.update": (input) => {
        const patch = (input as { features: Record<string, unknown> }).features;
        snapshot = featuresSnapshot(patch);
        return { features: snapshot, diagnostics: diagnostics() };
      },
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.get('[data-test="features-row-remote"] .feature-badge').text()).toBe("Off");
    await wrapper.get('[data-test="features-remote-switch"]').trigger("click");
    await flushPromises();

    const call = fake.calls.find((entry) => entry.name === "plugin.admin.features.update");
    expect(call?.input).toMatchObject({ instanceId: "i1", features: { remote: { enabled: true } } });
    expect(wrapper.get('[data-test="features-row-remote"] .feature-badge').text()).toBe("On");
    expect(wrapper.get('[data-test="features-remote-switch"]').attributes("aria-checked")).toBe("true");
  });

  it("rolls a failed flip back and shows an inline retry that recovers", async () => {
    let snapshot = featuresSnapshot();
    const fake = fakeClient({
      "plugin.admin.features.get": () => ({ features: snapshot, diagnostics: diagnostics() }),
      "plugin.admin.features.update": vi.fn()
        .mockRejectedValueOnce(new ThreadRpcError("plugin-crashed", 500))
        .mockImplementationOnce((input) => {
          snapshot = featuresSnapshot((input as { features: Record<string, unknown> }).features);
          return { features: snapshot, diagnostics: diagnostics() };
        }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="features-terminal-switch"]').trigger("click");
    await flushPromises();
    expect(wrapper.get('[data-test="features-row-error-terminal"]').text()).toContain("plugin-crashed");
    expect(wrapper.get('[data-test="features-terminal-switch"]').attributes("aria-checked")).toBe("true");

    await wrapper.get('[data-test="features-row-error-terminal"] button').trigger("click");
    await flushPromises();
    expect(wrapper.find('[data-test="features-row-error-terminal"]').exists()).toBe(false);
    expect(fake.calls.filter((entry) => entry.name === "plugin.admin.features.update")).toHaveLength(2);
  });

  it("locks the other switches and Save while one row flip is in flight", async () => {
    const pending = deferred<unknown>();
    const fake = fakeClient({
      "plugin.admin.features.get": () => ({ features: featuresSnapshot(), diagnostics: diagnostics() }),
      "plugin.admin.features.update": () => pending.promise,
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    await wrapper.get('[data-test="features-desktop-switch"]').trigger("click");
    expect(wrapper.get('[data-test="features-remote-switch"]').attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="features-save"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-test="features-remote-switch"]').trigger("click");
    expect(fake.calls.filter((entry) => entry.name === "plugin.admin.features.update")).toHaveLength(1);

    pending.resolve({ features: featuresSnapshot({ desktop: { enabled: true, available: true } }), diagnostics: diagnostics() });
    await flushPromises();
    expect(wrapper.get('[data-test="features-remote-switch"]').attributes("disabled")).toBeUndefined();
  });

  it("drops a whole-panel load that resolves after the instance switched", async () => {
    const oldLoad = deferred<unknown>();
    const fake = fakeClient({
      "plugin.admin.features.get": (input) => (input as { instanceId: string }).instanceId === "i1"
        ? oldLoad.promise
        : { features: featuresSnapshot({ permissionMode: "deny-all" }), diagnostics: diagnostics("mac ready") },
      "plugin.admin.features.update": () => ({ features: featuresSnapshot(), diagnostics: diagnostics() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await wrapper.setProps({ instanceId: "i2" });
    await flushPromises();
    oldLoad.resolve({ features: featuresSnapshot({ permissionMode: "approve-reads" }), diagnostics: diagnostics("old instance") });
    await flushPromises();

    expect((wrapper.get('[data-test="features-permission-mode"]').element as HTMLSelectElement).value).toBe("deny-all");
    expect(wrapper.get('[data-test="features-diag-autoCollab"]').text()).toContain("mac ready");
  });

  it("keeps the legacy anchors and the admin plugin slot", async () => {
    const fake = fakeClient({
      "plugin.admin.features.get": () => ({ features: featuresSnapshot(), diagnostics: diagnostics() }),
      "plugin.admin.features.update": () => ({ features: featuresSnapshot(), diagnostics: diagnostics() }),
    });
    const store = createThreadEngine(fake.client);
    const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
    await flushPromises();

    expect(wrapper.find('[data-plugin-slot="admin.features"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="instance-features-panel"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-remote-enabled"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-desktop-enabled"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-terminal-enabled"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-permission-mode"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-allowed-agents"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-idle-timeout"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-shell"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-save"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-diag-autoCollab"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="features-diag-jev"]').exists()).toBe(true);
  });
});
