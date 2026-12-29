import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick, ref } from "vue";
import { createI18n } from "vue-i18n";
import ThreadComposer from "../../components/ThreadComposer.vue";
import PromptPredictionSettingsSection from "../../components/settings/PromptPredictionSettingsSection.vue";
import { adapterFor } from "../../thread/kind-adapters";
import { createThreadEngine } from "../../thread/store";
import { PLUGIN_UI_HOST_KEY, PluginUIHost } from "../../thread/plugin-ui";
import { fakeClient, makeRuntimeStatus, makeThread } from "./helpers";

const scope = { instanceId: "i1", threadId: "t1" };
const PREDICTION = "Reply with the release checklist";
const mounted: VueWrapper[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.setItem("relay-locale", "en");
  window.innerWidth = 1280;
});
afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
  document.body.replaceChildren();
  window.innerWidth = 1280;
});

async function settle(): Promise<void> {
  await flushPromises();
  await nextTick();
  await flushPromises();
  await nextTick();
}

function mountComposerWithGhost(provider: { text?: string | null; onDismiss?: ReturnType<typeof vi.fn> } = {}) {
  const suggest = vi.fn(async () => provider.text === undefined ? PREDICTION : provider.text);
  const fake = fakeClient({});
  const store = createThreadEngine(fake.client);
  const host = new PluginUIHost({
    store,
    safeMode: false,
    getState: () => ({ safeMode: false, activeScope: null, activeView: null, locale: "en", theme: "light" }),
  });
  const off = host.composerGhostRegistry.register("plugin-prompt-prediction", {
    id: "prompt-prediction",
    suggest,
    onDismiss: provider.onDismiss,
  });
  const pane = store.ensurePane(scope);
  pane.thread = makeThread({ id: "t1", title: "Ship the release", kind: "session", workspaceId: "w1", executionInstanceId: "i1", executionDriver: "codex", switchTarget: { agent: "codex" } });
  pane.revision = 3;
  const wrapper = mount(ThreadComposer, {
    props: { adapter: adapterFor("session"), scope, store },
    global: {
      plugins: [createI18n({ legacy: false, locale: "en", messages: { en: {} } })],
      provide: { [PLUGIN_UI_HOST_KEY]: host },
    },
  });
  mounted.push(wrapper);
  return { wrapper, suggest, off, store };
}

function keydown(wrapper: VueWrapper, init: KeyboardEventInit): void {
  const el = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
  el.focus();
  el.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
}

function boxValue(wrapper: VueWrapper): string {
  return (wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement).value;
}

describe("ThreadComposer ghost suggestions (F3)", () => {
  it("shows ghost + [Tab] badge after the mount cacheOnly fetch and arms send", async () => {
    const { wrapper, suggest } = mountComposerWithGhost();
    await settle();
    expect(wrapper.get('[data-test="composer-ghost"]').text()).toContain(PREDICTION);
    expect(wrapper.get('[data-test="composer-ghost"]').attributes("aria-hidden")).toBe("true");
    const badge = wrapper.get('[data-test="composer-ghost-tab"]');
    expect(badge.attributes("aria-label")).toContain(PREDICTION);
    expect(suggest).toHaveBeenCalledTimes(1);
    expect((suggest.mock.calls[0] as unknown as [{ cacheOnly?: boolean }])[0]!.cacheOnly).toBe(true);
    const send = wrapper.get('[data-test="thread-composer-send"]').element as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    expect(send.classList.contains("can-send")).toBe(true);
  });

  it("Tab fills the draft for editing and never sends (F3.2)", async () => {
    const { wrapper } = mountComposerWithGhost();
    await settle();
    keydown(wrapper, { key: "Tab" });
    await settle();
    expect(boxValue(wrapper)).toBe(PREDICTION);
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  it("Enter on the empty box atomically sends the suggestion exactly once (F3.3)", async () => {
    const { wrapper } = mountComposerWithGhost();
    await settle();
    keydown(wrapper, { key: "Enter" });
    await settle();
    const sent = wrapper.emitted("send") as Array<[{ text: string }]> | undefined;
    expect(sent).toHaveLength(1);
    expect(sent![0]![0].text).toBe(PREDICTION);
    expect(boxValue(wrapper)).toBe("");
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
  });

  it("Escape dismisses via the provider callback and restores the disabled send button (F3.5/F3.8)", async () => {
    const onDismiss = vi.fn();
    const { wrapper } = mountComposerWithGhost({ onDismiss });
    await settle();
    keydown(wrapper, { key: "Escape" });
    await settle();
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    const send = wrapper.get('[data-test="thread-composer-send"]').element as HTMLButtonElement;
    expect(send.disabled).toBe(true);
  });

  it("IME-composing Enter is ignored entirely (F3.5)", async () => {
    const { wrapper } = mountComposerWithGhost();
    await settle();
    keydown(wrapper, { key: "Enter", isComposing: true });
    await settle();
    expect(wrapper.emitted("send")).toBeUndefined();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(true);
  });

  it("typing hides the ghost; clearing the draft restores the same candidate without a refetch (F3.4/F2.6)", async () => {
    const { wrapper, suggest } = mountComposerWithGhost();
    await settle();
    const box = wrapper.get('[data-test="thread-composer-text"]');
    await box.setValue("draft");
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    await box.setValue("");
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(true);
    expect(suggest).toHaveBeenCalledTimes(1);
  });

  it("without a provider the baseline is untouched: no ghost DOM, send disabled (F3.1)", async () => {
    const { wrapper } = mountComposerWithGhost({ text: null });
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="composer-ghost-tab"]').exists()).toBe(false);
    const send = wrapper.get('[data-test="thread-composer-send"]').element as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    keydown(wrapper, { key: "Enter" });
    await settle();
    expect(wrapper.emitted("send")).toBeUndefined();
  });

  it("native placeholder is suppressed while the ghost shows and restored after (D1)", async () => {
    const { wrapper } = mountComposerWithGhost();
    await settle();
    const box = wrapper.get('[data-test="thread-composer-text"]').element as HTMLTextAreaElement;
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(true);
    expect(box.placeholder).toBe("");
    keydown(wrapper, { key: "Escape" });
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    expect(box.placeholder).not.toBe("");
  });

  it("unregistering the provider (hot-disable) clears the ghost in the same tick (F1.2)", async () => {
    const { wrapper, off } = mountComposerWithGhost();
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(true);
    off();
    await settle();
    expect(wrapper.find('[data-test="composer-ghost"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="composer-ghost-tab"]').exists()).toBe(false);
  });
});

describe("PromptPredictionSettingsSection", () => {
  function settingsStore(view: Record<string, unknown>, probeOutcome = "ok") {
    const saved: Array<{ input: never }> = [];
    const probed: Array<{ input: never }> = [];
    const fake = fakeClient({
      "settings.get": (input: unknown) => {
        const key = (input as { key?: string }).key;
        return { value: key === "promptPrediction.general" ? { enabled: true, fallbackToAcp: false, allowLoopbackHttp: false } : view, revision: 1 };
      },
      "settings.update": (input: unknown) => { saved.push({ input: input as never }); return { revision: 2 }; },
      "plugin.prompt_prediction.probe": (input: unknown) => { probed.push({ input: input as never }); return { outcome: probeOutcome }; },
    });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    return { store, saved, probed };
  }

  it("card follows auto-review by default and never echoes a key (write-only)", async () => {
    const { store } = settingsStore({ enabled: false, transport: "openai-chat", hasApiKey: true });
    const wrapper = mount(PromptPredictionSettingsSection, { props: { store, instanceId: "i1" } });
    mounted.push(wrapper);
    await settle();
    expect(wrapper.find('[data-test="prompt-prediction-settings"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="prompt-prediction-route"]').text()).toContain("follows auto-review");
    await wrapper.get('[data-test="prompt-prediction-source-direct"]').trigger("click");
    const keyInput = wrapper.get('[data-test="prompt-prediction-api-key"]').element as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");
    expect(wrapper.find('[data-test="prompt-prediction-key-configured"]').exists()).toBe(true);
  });

  it("probe uses current form values and renders the auth_failed outcome inline", async () => {
    const { store, probed } = settingsStore({ enabled: true, transport: "openai-chat", hasApiKey: false }, "auth_failed");
    const wrapper = mount(PromptPredictionSettingsSection, { props: { store, instanceId: "i1" } });
    mounted.push(wrapper);
    await settle();
    await wrapper.get('[data-test="prompt-prediction-model"]').setValue("gpt-4o-mini");
    await wrapper.get('[data-test="prompt-prediction-api-key"]').setValue("sk-draft");
    await wrapper.get('[data-test="prompt-prediction-test-connection"]').trigger("click");
    await settle();
    expect(probed).toHaveLength(1);
    expect((probed[0]!.input as { apiKey?: string }).apiKey).toBe("sk-draft");
    expect(wrapper.get('[data-test="prompt-prediction-probe-result"]').text()).toContain("Authentication failed");
  });

  it("save writes general + direct with the source as the direct enabled flag", async () => {
    const { store, saved } = settingsStore({ enabled: false, transport: "anthropic", hasApiKey: true });
    const wrapper = mount(PromptPredictionSettingsSection, { props: { store, instanceId: "i1" } });
    mounted.push(wrapper);
    await settle();
    await wrapper.get('[data-test="prompt-prediction-source-direct"]').trigger("click");
    await wrapper.get('[data-test="prompt-prediction-model"]').setValue("claude-haiku-4-5");
    await wrapper.get('[data-test="prompt-prediction-save"]').trigger("click");
    await settle();
    expect(saved.map((s) => (s.input as { key: string }).key)).toEqual(["promptPrediction.general", "promptPrediction.direct"]);
    const direct = (saved[1]!.input as { value: { enabled: boolean; transport: string } }).value;
    expect(direct.enabled).toBe(true);
    expect(direct.transport).toBe("anthropic");
    expect(wrapper.find('[data-test="prompt-prediction-saved"]').exists()).toBe(true);
  });
});
