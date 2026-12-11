import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { api } from "../../api/client";
import { createThreadEngine } from "../../thread/store";
import InstanceFeaturesPanel from "../../components/InstanceFeaturesPanel.vue";
import { fakeClient } from "./helpers";

vi.mock("../../api/client", () => ({
  api: { post: vi.fn(), patch: vi.fn(), del: vi.fn(), get: vi.fn() },
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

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

function diagnostics() {
  return {
    autoCollab: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "n/a" },
    jev: { available: false, configured: false, config: "unavailable", probe: "unavailable", status: "unavailable", detail: "n/a" },
  };
}

function autoUpdateSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    enabled: false,
    window: { startHour: 2, durationHours: 4 },
    quietPeriodSeconds: 300,
    runtime: "supported",
    blockReason: "disabled",
    currentVersion: "1.2.3",
    latestVersion: "1.2.4",
    ...overrides,
  };
}

function mountPanel(autoUpdate: Record<string, unknown> | null) {
  let snapshot = featuresSnapshot();
  const handlers: Record<string, (input: unknown) => unknown> = {
    "plugin.admin.features.get": () => ({ features: snapshot, diagnostics: diagnostics() }),
    "plugin.admin.features.update": (input) => {
      const patch = (input as { features: Record<string, unknown> }).features;
      snapshot = featuresSnapshot(patch);
      return { features: snapshot, diagnostics: diagnostics() };
    },
  };
  if (autoUpdate) {
    let current = autoUpdate;
    handlers["plugin.admin.autoUpdate.get"] = () => ({ autoUpdate: current });
    handlers["plugin.admin.autoUpdate.update"] = (input) => {
      const patch = (input as { autoUpdate: Record<string, unknown> }).autoUpdate;
      current = { ...current, ...patch, blockReason: patch.enabled === true ? "not-available" : "disabled" };
      return { autoUpdate: current, updated: true };
    };
  }
  const fake = fakeClient(handlers);
  const store = createThreadEngine(fake.client);
  const wrapper = mount(InstanceFeaturesPanel, { props: { store, instanceId: "i1" } });
  return { fake, wrapper };
}

describe("InstanceFeaturesPanel idle auto-update", () => {
  it("defaults off and shows the supported switch enabled", async () => {
    const { fake, wrapper } = mountPanel(autoUpdateSnapshot());
    await flushPromises();

    expect(fake.calls.some((c) => c.name === "plugin.admin.autoUpdate.get")).toBe(true);
    const card = wrapper.find('[data-test="features-card-auto-update"]');
    expect(card.exists()).toBe(true);
    const sw = wrapper.get('[data-test="features-auto-update-switch"]');
    expect(sw.attributes("aria-checked")).toBe("false");
    expect(sw.attributes("disabled")).toBeUndefined();
    expect(wrapper.get('[data-test="features-auto-update-reason"]').text()).toContain("off");
  });

  it("disables the switch and explains dev when runtime is dev", async () => {
    const { wrapper } = mountPanel(autoUpdateSnapshot({ runtime: "dev", blockReason: "dev" }));
    await flushPromises();

    const sw = wrapper.get('[data-test="features-auto-update-switch"]');
    expect(sw.attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="features-auto-update-unsupported-reason"]').text()).toContain("dev");
  });

  it("disables the switch and explains unsupported when runtime is unsupported", async () => {
    const { wrapper } = mountPanel(autoUpdateSnapshot({ runtime: "unsupported", blockReason: "unsupported" }));
    await flushPromises();

    const sw = wrapper.get('[data-test="features-auto-update-switch"]');
    expect(sw.attributes("disabled")).toBeDefined();
    expect(wrapper.get('[data-test="features-auto-update-unsupported-reason"]').text()).toContain("Unavailable");
  });

  it("saves enabled + window through plugin.admin.autoUpdate.update", async () => {
    const { fake, wrapper } = mountPanel(autoUpdateSnapshot());
    await flushPromises();

    await wrapper.get('[data-test="features-auto-update-switch"]').trigger("click");
    await wrapper.get('[data-test="features-auto-update-save"]').trigger("click");
    await flushPromises();

    const call = fake.calls.find((c) => c.name === "plugin.admin.autoUpdate.update");
    expect(call).toBeDefined();
    expect(call?.input).toMatchObject({
      instanceId: "i1",
      autoUpdate: { enabled: true, window: { startHour: 2, durationHours: 4 }, quietPeriodSeconds: 300 },
    });
    expect(wrapper.get('[data-test="features-auto-update-notice"]').text()).toContain("saved");
  });

  it("hides the card entirely when the auto-update RPC is unavailable", async () => {
    const { wrapper } = mountPanel(null);
    await flushPromises();

    expect(wrapper.find('[data-test="features-card-auto-update"]').exists()).toBe(false);
  });
});
