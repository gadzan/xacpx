import { afterEach, describe, expect, it } from "vitest";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import type { BotAvatarConfig, CharacterAvatarConfig } from "../lib/bot-avatar/types";
import { i18n } from "../i18n";
import BotAvatarEditor from "../components/BotAvatarEditor.vue";
import ThreadDialog from "../thread/ThreadDialog.vue";
import { createThreadEngine } from "../thread/store";
import { fakeClient, makeRuntimeStatus, makeThread, makeWorkspace } from "./thread/helpers";

const DEFAULT_AVATAR: CharacterAvatarConfig = {
  version: 1, kind: "character", shape: "cercle", color: "bleu", expression: "neutre", motion: "auto",
};
const wrappers: VueWrapper[] = [];
function track<T extends VueWrapper>(wrapper: T): T {
  wrappers.push(wrapper);
  return wrapper;
}
afterEach(() => {
  for (const wrapper of wrappers.splice(0)) wrapper.unmount();
});

function editor(avatar?: BotAvatarConfig) {
  return track(mount(BotAvatarEditor, {
    props: { modelValue: avatar, driver: "codex", name: "Reviewer" },
    global: { plugins: [i18n], stubs: { BotAvatar: true } },
  }));
}

function dialog() {
  const fake = fakeClient({
    "remote.instances.list": () => ({ instances: [makeRuntimeStatus("i1")] }),
    "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex" }] }),
    "workspaces.list": () => ({ workspaces: [makeWorkspace("w1")] }),
    "runtime.models.get": () => ({ models: [] }),
    "runtime.capabilities.get": () => ({ models: [], efforts: {}, commands: {} }),
    "threads.create": () => ({ thread: makeThread({ id: "t1", kind: "direct", title: "Reviewer", profileId: "codex", workspaceId: "w1" }) }),
    "plugin.bots.allocateWorkspace": () => ({
      workspace: { id: "w2", name: "bot-t1", cwd: "/plugins/plugin-bot-lifecycle/workspaces/t1" },
      bot: { revision: 2, workspaceId: "w2" },
    }),
    "threads.get": () => ({ thread: makeThread({ id: "t1", kind: "direct", title: "Reviewer", profileId: "codex", workspaceId: "w2", revision: 3 }) }),
    "threads.update": () => ({ thread: makeThread({ id: "t1", kind: "direct", title: "Reviewer", profileId: "codex", workspaceId: "w2", revision: 3 }) }),
  });
  const store = createThreadEngine(fake.client);
  const wrapper = track(mount(ThreadDialog, {
    props: { open: true, kind: "direct", instanceId: "i1", store, locale: "en" },
    global: { plugins: [i18n], stubs: { teleport: true, BotAvatar: true } },
  }));
  return { fake, store, wrapper };
}

describe("Bot avatar appearance editor", () => {
  it("preserves legacy text safely in full without loading or executing it", () => {
    const value = 'https://example.invalid/<svg onload="alert(1)">🤖';
    const wrapper = editor({ version: 1, kind: "text", value });
    expect(wrapper.get('[data-test="avatar-retained-text"]').text()).toBe(value);
    expect(wrapper.find("svg[onload]").exists()).toBe(false);
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
  });

  it("marks the chosen colour with an offset ring and a bare, contrast-aware check", async () => {
    const wrapper = editor({ ...DEFAULT_AVATAR, color: "rouge" });
    const rouge = wrapper.get('[data-test="avatar-color-rouge"]');
    const swatch = rouge.get("span");
    expect(swatch.classes()).toEqual(expect.arrayContaining(["ring-2", "ring-accent", "ring-offset-2", "ring-offset-surface", "scale-110"]));
    const check = swatch.get("svg");
    // No plate behind the tick; UI-029 rides the on-accent token for the
    // tick colour (no arbitrary drop-shadow utility any more).
    expect(check.classes()).toContain("avatar-check");
    expect(check.classes()).not.toContain("avatar-check-on-creme");
    expect(check.classes().join(" ")).not.toContain("drop-shadow");
    expect(check.classes()).not.toContain("bg-surface");
    expect(check.classes()).not.toContain("rounded-full");

    const cremeEditor = editor({ ...DEFAULT_AVATAR, color: "creme" });
    const creme = cremeEditor.get('[data-test="avatar-color-creme"]').get("span").get("svg");
    expect(creme.classes()).toContain("avatar-check-on-creme");
    expect(creme.classes().join(" ")).not.toContain("drop-shadow");
  });

  it("leaves every unselected swatch as a plain dot with a hairline", () => {
    const wrapper = editor({ ...DEFAULT_AVATAR, color: "rouge" });
    const bleu = wrapper.get('[data-test="avatar-color-bleu"]').get("span");
    expect(bleu.classes()).toContain("ring-1");
    expect(bleu.classes()).not.toContain("scale-110");
    expect(bleu.find("svg").exists()).toBe(false);
  });
});

describe("Thread Bot avatar draft", () => {
  async function openAvatarEditor(wrapper: VueWrapper): Promise<void> {
    await flushPromises();
    await wrapper.get('[data-test="thread-dialog-avatar-edit"]').trigger("click");
    await flushPromises();
  }

  it("writes the chosen character config to settings.avatar on create", async () => {
    const { fake, wrapper } = dialog();
    await openAvatarEditor(wrapper);
    await wrapper.get('[data-test="avatar-preset-classic"]').trigger("click");
    await wrapper.get('[data-test="avatar-color-rouge"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-avatar-done"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-title"]').setValue("Reviewer");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    const update = fake.calls.find((call) => call.name === "threads.update");
    expect(update?.input).toMatchObject({
      settings: { avatar: { ...DEFAULT_AVATAR, color: "rouge" } },
    });
    expect(wrapper.emitted("created")).toBeTruthy();
  });

  it("saves the random default avatar a new Bot opens with", async () => {
    const { fake, wrapper } = dialog();
    await flushPromises();
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    const update = fake.calls.find((call) => call.name === "threads.update");
    expect(update?.input).toMatchObject({
      settings: { avatar: { version: 1, kind: "character", motion: "auto" } },
    });
  });

  it("keeps avatar edits local until save and sends null when the avatar is cleared", async () => {
    const { fake, wrapper } = dialog();
    await openAvatarEditor(wrapper);
    await wrapper.get('[data-test="avatar-color-vert"]').trigger("click");
    expect(fake.calls.some((call) => call.name === "threads.update")).toBe(false);
    await wrapper.get('[data-test="avatar-reset"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-avatar-back"]').trigger("click");
    await wrapper.get('[data-test="thread-dialog-persona"]').setValue("Careful reviewer");
    await wrapper.get("form").trigger("submit.prevent");
    await flushPromises();

    const update = fake.calls.find((call) => call.name === "threads.update");
    expect(update?.input).toMatchObject({
      settings: { persona: "Careful reviewer", avatar: null },
    });
  });
});
