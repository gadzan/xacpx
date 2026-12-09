import { afterEach, describe, expect, it } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { i18n } from "../../i18n";
import UiButton from "../../components/UiButton.vue";
import UiSwitch from "../../components/UiSwitch.vue";
import BotAvatar from "../../components/BotAvatar.vue";
import botAvatarSource from "../../components/BotAvatar.vue?raw";
import uiButtonSource from "../../components/UiButton.vue?raw";
import uiSwitchSource from "../../components/UiSwitch.vue?raw";
import sdkSource from "../../sdk/xacpx-elements.ts?raw";

const character = { version: 1 as const, kind: "character" as const, shape: "nuage" as const, color: "violet" as const, expression: "curieux" as const, motion: "off" as const };
const wrappers: VueWrapper[] = [];

function mountAvatar(props: Record<string, unknown> = {}) {
  const wrapper = mount(BotAvatar, { props: { avatar: character, static: true, ...props }, global: { plugins: [i18n] } });
  wrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  wrappers.splice(0).forEach((wrapper) => wrapper.unmount());
});

describe("core button and switch polish", () => {
  it("gives UiButton one offset focus ring and keeps busy inert with real progress feedback", async () => {
    const wrapper = mount(UiButton, { slots: { default: "Save" }, props: { busy: true } });
    wrappers.push(wrapper);
    expect(wrapper.get("button").attributes("disabled")).toBeDefined();
    expect(wrapper.get("button").attributes("aria-busy")).toBe("true");
    expect(wrapper.get("button").attributes("data-busy")).toBe("true");
    expect(wrapper.find(".ui-button-spinner").exists()).toBe(true);
    expect(wrapper.text()).toContain("Save");
    expect(uiButtonSource).toContain(".ui-button:focus-visible { outline: 2px solid rgb(var(--c-accent)); outline-offset: 2px; }");
    expect(uiButtonSource).toContain("motion-reduce:transition-none motion-reduce:active:scale-100");
    expect(uiButtonSource).toContain("ui-button[data-busy] { opacity: 0.72; }");

    await wrapper.setProps({ busy: false });
    expect(wrapper.get("button").attributes("disabled")).toBeUndefined();
    expect(wrapper.find(".ui-button-spinner").exists()).toBe(false);
  });

  it("keeps the compact switch row while extending the pointer target with a pseudo element", async () => {
    const wrapper = mount(UiSwitch, { props: { checked: false, label: "Notifications", testId: "notifications-switch" } });
    wrappers.push(wrapper);
    expect(wrapper.get("button").attributes("role")).toBe("switch");
    expect(wrapper.get("button").attributes("aria-checked")).toBe("false");
    expect(wrapper.get("button").attributes("aria-label")).toBe("Notifications");
    expect(wrapper.get("button").attributes("data-test")).toBe("notifications-switch");
    expect(wrapper.get("button").classes()).toContain("h-[26px]");

    await wrapper.get("button").trigger("click");
    expect(wrapper.emitted("toggle")).toHaveLength(1);

    await wrapper.setProps({ busy: true });
    await wrapper.get("button").trigger("click");
    expect(wrapper.emitted("toggle")).toHaveLength(1);
    expect(wrapper.get("button").attributes("aria-busy")).toBe("true");
    expect(wrapper.get("button").classes()).toContain("is-busy");
    expect(wrapper.find(".ui-switch-spinner").exists()).toBe(true);

    expect(uiSwitchSource).toContain("inset: -9px 0");
    expect(uiSwitchSource).toContain("@media (pointer: coarse)");
    expect(uiSwitchSource).toContain("inset: -9px -6px");
    expect(uiSwitchSource).toContain(".ui-switch:focus-visible {\n  outline: 2px solid rgb(var(--c-accent));\n  outline-offset: 2px;\n}");
    expect(uiSwitchSource).toContain("motion-reduce:transition-none");
    expect(uiSwitchSource).toContain(".ui-switch-spinner");
    expect(uiSwitchSource).toContain("animation: ui-switch-spin 0.7s linear infinite;");
  });

  it("never renders a browser broken-image glyph and restores the configured avatar", async () => {
    const wrapper = mountAvatar({ src: "https://example.invalid/missing.png" });
    const image = wrapper.get("img");
    expect(image.attributes("src")).toBe("https://example.invalid/missing.png");
    expect(image.classes()).not.toContain("is-ready");
    expect(wrapper.attributes("data-avatar-kind")).toBe("image");
    expect(wrapper.find(".bot-avatar-body").exists()).toBe(true);

    await image.trigger("error");
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.find(".bot-avatar-body").exists()).toBe(true);

    await wrapper.setProps({ src: "https://example.invalid/next.png" });
    expect(wrapper.find("img").attributes("src")).toBe("https://example.invalid/next.png");
    expect(wrapper.get("img").classes()).not.toContain("is-ready");
  });

  it("reveals a loaded custom image over its fallback and drops the fallback once it is visible", async () => {
    const wrapper = mountAvatar({ src: "https://example.invalid/avatar.png" });
    await wrapper.get("img").trigger("load");
    expect(wrapper.get("img").classes()).toContain("is-ready");
    expect(wrapper.find(".bot-avatar-body").exists()).toBe(false);
    expect(wrapper.attributes("data-avatar-kind")).toBe("image");

    expect(botAvatarSource).toContain("opacity: 0;");
    expect(botAvatarSource).toContain(".bot-avatar-image.is-ready { opacity: 1; }");
    expect(botAvatarSource).toContain('@error="imageError"');
    expect(botAvatarSource).toContain("watch(imageSrc, () => { imageFailed.value = false; imageReady.value = false; });");
    expect(botAvatarSource).toContain("!imageReady.value");
  });

  it("keeps legacy text avatars free of network image nodes when no src is supplied", () => {
    const wrapper = mountAvatar({ avatar: { version: 1, kind: "text", value: "A" } });
    expect(wrapper.find("img").exists()).toBe(false);
    expect(wrapper.find(".bot-avatar-text").text()).toBe("A");
    expect(wrapper.attributes("data-avatar-kind")).toBe("text");
  });
});

describe("SDK markdown code and diff surface", () => {
  it("styles the complete code-block header, language and copy affordances", () => {
    expect(sdkSource).toContain(".md-code-block { width: 100%; max-width: 100%; min-width: 0;");
    expect(sdkSource).toContain("contain: inline-size;");
    expect(sdkSource).toContain(".md-code-head { display: flex; align-items: center; gap: 0.5rem; min-height: 1.75rem;");
    expect(sdkSource).toContain("border-bottom: 1px solid var(--xacpx-markdown-border);");
    expect(sdkSource).toContain(".md-code-lang { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;");
    expect(sdkSource).toContain("font-family: \"JetBrains Mono\", ui-monospace, SFMono-Regular, Menlo, monospace;");
    expect(sdkSource).toContain(".md-code-copy[hidden] { display: none; }");
    expect(sdkSource).toContain(".md-code-copy { display: inline-flex;");
    expect(sdkSource).toContain("min-height: 1.5rem;");
    expect(sdkSource).toContain("@media (pointer: coarse) { .md-code-copy { min-height: 40px; min-width: 44px;");
    expect(sdkSource).toContain("@media (prefers-reduced-motion: reduce) { .md-code-copy { transition: none; } }");
    expect(sdkSource).toContain(".md-code-copy:focus-visible { outline: 2px solid var(--xacpx-markdown-accent);");
  });

  it("gives diff rows semantic light and dark colors through documented custom properties", () => {
    expect(sdkSource).toContain("--xacpx-markdown-diff-add-bg: rgba(34, 155, 76, 0.12);");
    expect(sdkSource).toContain("--xacpx-markdown-diff-add-fg: #1b6e37;");
    expect(sdkSource).toContain("--xacpx-markdown-diff-del-bg: rgba(217, 56, 56, 0.12);");
    expect(sdkSource).toContain("--xacpx-markdown-diff-del-fg: #a62626;");
    expect(sdkSource).toContain("--xacpx-markdown-diff-add-fg: #7ee2a8;");
    expect(sdkSource).toContain("--xacpx-markdown-diff-del-fg: #ff9c9c;");
    expect(sdkSource).toContain(".md-diff-add { background: var(--xacpx-markdown-diff-add-bg); color: var(--xacpx-markdown-diff-add-fg); }");
    expect(sdkSource).toContain(".md-diff-del { background: var(--xacpx-markdown-diff-del-bg); color: var(--xacpx-markdown-diff-del-fg); }");
    expect(sdkSource).toContain(".md-diff-hunk { background: var(--xacpx-markdown-diff-hunk-bg);");
    expect(sdkSource).toContain(".md-code-block pre.md-diff { padding: 0.45em 0; }");
    expect(sdkSource).toContain(".md-diff-line { display: inline-block; min-width: 100%; padding: 0 0.85em; }");
  });

  it("keeps code blocks inside the host width and uses the same inset body padding as the workbench", () => {
    expect(sdkSource).toContain("min-width: 0;\n    max-width: 100%;");
    expect(sdkSource).toContain("pre { max-width: 100%; min-width: 0; padding: 14px;");
    expect(sdkSource).toContain(".md-code-block pre { margin: 0; padding: 0.65em 0.85em;");
    expect(sdkSource).toContain(".md-code-block pre::-webkit-scrollbar { height: 8px; }");
    expect(sdkSource).toContain(".md-code-block pre::-webkit-scrollbar-thumb { background: var(--xacpx-markdown-border);");
    expect(sdkSource).toContain("--xacpx-markdown-code-block-bg: rgba(29, 33, 28, 0.06);");
    expect(sdkSource).toContain("--xacpx-markdown-code-block-bg: rgba(237, 241, 233, 0.035);");
  });
});
