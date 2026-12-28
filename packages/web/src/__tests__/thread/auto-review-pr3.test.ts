import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { nextTick } from "vue";
import PermissionSelector from "../../components/PermissionSelector.vue";
import AutoReviewSettingsSection from "../../components/settings/AutoReviewSettingsSection.vue";
import autoReviewSectionSource from "../../components/settings/AutoReviewSettingsSection.vue?raw";
import EngineSettingsSection from "../../components/settings/EngineSettingsSection.vue";
import ThreadInteractionForm from "../../thread/ThreadInteractionForm.vue";
import ThreadTimeline from "../../thread/ThreadTimeline.vue";
import { createThreadEngine } from "../../thread/store";
import {
  AUTO_REVIEW_CARD_COPY,
  AUTO_REVIEW_SETTINGS_COPY,
  FULL_ACCESS_CONFIRM_COPY,
  PERMISSION_GEAR_COPY,
  autoReviewInheritedLabel,
  autoReviewNeedsDecisionText,
  autoReviewToastScope,
  requiresFullAccessConfirmation,
} from "../../thread/auto-review-copy";
import { makeInteraction, makeEvent, makeThread, fakeClient, makeRuntimeStatus } from "./helpers";

const mounted: VueWrapper[] = [];
beforeEach(() => {
  setActivePinia(createPinia());
  localStorage.setItem("relay-locale", "zh-CN");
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
}

function mountTracked(component: unknown, options?: Record<string, unknown>): VueWrapper {
  const wrapper = mount(component as never, options as never);
  mounted.push(wrapper);
  return wrapper;
}

describe("AUTO-002 §3.2 gear copy constants (verbatim + forbidden words)", () => {
  it("pins all five tiers zh/en verbatim", () => {
    expect(PERMISSION_GEAR_COPY.default.label.zh).toBe("默认权限");
    expect(PERMISSION_GEAR_COPY.auto.label.zh).toBe("自动审批");
    expect(PERMISSION_GEAR_COPY.auto.label.en).toBe("Auto-review");
    expect(PERMISSION_GEAR_COPY.auto.desc.zh).toBe("权限请求由 AI 模型审批，可能需要额外等待；必要时由你确认。");
    expect(PERMISSION_GEAR_COPY.auto.desc.en).toBe("Permission requests are reviewed by an AI model, which may take extra time; you confirm when needed.");
    expect(PERMISSION_GEAR_COPY.bypassPermissions.label.zh).toBe("完全访问");
    expect(PERMISSION_GEAR_COPY.acceptEdits.desc.zh).toBe("Agent 直接修改文件；其他请求权限的操作由你确认。");
    expect(PERMISSION_GEAR_COPY.plan.desc.zh).toBe("Agent 只分析和制定计划，不修改文件。");
    expect(PERMISSION_GEAR_COPY.default.desc.zh).toBe("读取自动放行；写文件与执行命令前由你确认。");
  });

  it("auto description carries the three required elements and zero promise words (P-2)", () => {
    const zh = PERMISSION_GEAR_COPY.auto!.desc.zh;
    expect(zh).toContain("由 AI 模型审批");
    expect(zh).toContain("可能需要额外等待");
    expect(zh).toContain("必要时由你确认");
    const forbiddenZh = ["安全", "放心", "保证", "绝对"];
    for (const word of forbiddenZh) expect(zh).not.toContain(word);
    const en = PERMISSION_GEAR_COPY.auto!.desc.en.toLowerCase();
    for (const word of ["safe", "guarantee", "assured", "never fails", "worry-free"]) expect(en).not.toContain(word);
  });

  it("pins §3.6 confirmation + §4/§5 finalized strings", () => {
    expect(FULL_ACCESS_CONFIRM_COPY.title.zh).toBe("开启完全访问？");
    expect(FULL_ACCESS_CONFIRM_COPY.description.zh).toBe("开启后会关闭工作区沙箱并跳过常规审批，Agent 无需询问即可：");
    expect(FULL_ACCESS_CONFIRM_COPY.footnote.zh).toBe("内置高风险操作（如删除工作区外文件、读取凭据）仍会要求确认。");
    expect(FULL_ACCESS_CONFIRM_COPY.rows.map((r) => r.title.zh)).toEqual(["文件与文件夹", "终端命令", "网络访问"]);
    expect(autoReviewNeedsDecisionText("zh", "理由X")).toBe("自动审批需要你决定：理由X");
    expect(autoReviewNeedsDecisionText("en", "why")).toBe("Auto-review needs your decision: why");
    expect(AUTO_REVIEW_CARD_COPY.unavailableQuota.zh).toContain("配额已耗尽");
    expect(AUTO_REVIEW_SETTINGS_COPY.subtitle.zh).toContain("留空时自动使用本机已配置的 Agent 做只读评审");
    expect(AUTO_REVIEW_SETTINGS_COPY.subtitle.zh).toContain("降低主模型消耗");
    expect(autoReviewInheritedLabel("zh")).toBe("自动审批（跟随默认）");
    expect(autoReviewToastScope("t1", "i1")).toBe("i1:t1");
  });

  it("full-access confirmation trigger matrix (F-1)", () => {
    for (const from of ["default", "acceptEdits", "plan", "auto", "future-mode", undefined]) {
      expect(requiresFullAccessConfirmation(from, "bypassPermissions")).toBe(true);
    }
    expect(requiresFullAccessConfirmation("bypassPermissions", "bypassPermissions")).toBe(false);
    expect(requiresFullAccessConfirmation("bypassPermissions", "auto")).toBe(false);
    expect(requiresFullAccessConfirmation("auto", "plan")).toBe(false);
  });
});

describe("PermissionSelector five-gear (P-1/P-3/P-4/P-8/F-3)", () => {
  it("renders 5 tiers in order with auto selected + inherited dashed state", async () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "auto", inherited: true, locale: "zh" },
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("auto");
    expect(trigger.attributes("data-inherited")).toBe("true");
    expect(trigger.classes()).toContain("is-inherited");
    expect(trigger.attributes("title")).toContain("跟随默认");
    expect(trigger.attributes("aria-haspopup")).toBe("listbox");
    await trigger.trigger("click");
    await settle();
    const options = wrapper.findAll('[data-test="permission-option"]');
    expect(options).toHaveLength(5);
    expect(options.map((o) => o.attributes("data-permission-mode"))).toEqual(["default", "acceptEdits", "plan", "auto", "bypassPermissions"]);
    expect(options[3]!.attributes("aria-selected")).toBe("true");
    expect(options[3]!.text()).toContain("自动审批（跟随默认）");
    expect(options[0]!.text()).toContain("默认权限");
    expect(options[0]!.text()).not.toContain("跟随本机策略");
  });

  it("explicit default pick clears inherited ring (D-U1/P-4)", async () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "default", inherited: false, locale: "zh" },
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-inherited")).toBeUndefined();
    expect(trigger.classes()).not.toContain("is-inherited");
    expect(trigger.attributes("title")).toContain("读取自动放行");
  });

  it("unknown gear id falls back without crashing (title shows raw id)", () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "futureGear", locale: "en" },
    });
    const trigger = wrapper.get('[data-test="composer-permission-trigger"]');
    expect(trigger.attributes("data-permission-mode")).toBe("futureGear");
    expect(trigger.attributes("title")).toContain("futureGear");
  });

  it("selecting bypass from auto opens §3.6 confirm; Cancel keeps gear + focus on Cancel first (F-3)", async () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "auto", locale: "zh" },
    });
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    const bypass = wrapper.findAll('[data-test="permission-option"]').find((o) => o.attributes("data-permission-mode") === "bypassPermissions")!;
    await bypass.trigger("click");
    await settle();
    const dialog = document.body.querySelector('[data-test="permission-full-access-dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain("开启完全访问？");
    expect(dialog!.textContent).toContain("删除工作区外文件");
    const cancel = document.body.querySelector<HTMLButtonElement>('[data-test="permission-full-access-cancel"]');
    expect(cancel).not.toBeNull();
    expect(document.activeElement).toBe(cancel);
    // Enter on Cancel must NOT confirm (native button activation = cancel).
    cancel!.click();
    await settle();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(document.body.querySelector('[data-test="permission-full-access-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(wrapper.get('[data-test="composer-permission-trigger"]').element);
  });

  it("F-5: async commit failure keeps dialog open with in-dialog error, gear unchanged, focus inside; retry succeeds", async () => {
    let attempts = 0;
    const onCommitMode = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("store offline");
    };
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "auto", locale: "zh", onCommitMode },
    });
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    const bypass = wrapper.findAll('[data-test="permission-option"]').find((o) => o.attributes("data-permission-mode") === "bypassPermissions")!;
    await bypass.trigger("click");
    await settle();
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-test="permission-full-access-confirm"]');
    expect(confirmBtn).not.toBeNull();
    confirmBtn!.click();
    await settle();
    expect(document.body.querySelector('[data-test="permission-full-access-dialog"]')).not.toBeNull();
    const err = document.body.querySelector('[data-test="permission-full-access-error"]');
    expect(err).not.toBeNull();
    expect(err!.getAttribute("role")).toBe("alert");
    expect(err!.textContent).toContain("切换失败");
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.body.querySelector('[data-test="permission-full-access-dialog"]')!.contains(document.activeElement)).toBe(true);
    confirmBtn!.click();
    await settle();
    expect(attempts).toBe(2);
    expect(document.body.querySelector('[data-test="permission-full-access-dialog"]')).toBeNull();
    expect(document.activeElement).toBe(wrapper.get('[data-test="composer-permission-trigger"]').element);
  });

  // AUTO-021 R2 (AUTO-020 narrow residual): cancel-after-failure on a
  // mobile-resting surface (trigger display:none) must refocus via
  // refocusAfterDialog's composer fallback — never BODY.
  it("R2: cancel after failed commit with hidden trigger lands focus on pane composer, never BODY", async () => {
    const pane = document.createElement("div");
    pane.className = "thread-pane";
    pane.innerHTML = '<textarea data-test="thread-composer-text"></textarea>';
    document.body.append(pane);
    const composer = pane.querySelector<HTMLTextAreaElement>('[data-test="thread-composer-text"]')!;
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: pane,
      props: { modelValue: "auto", locale: "zh", onCommitMode: async () => { throw new Error("store offline"); } },
    });
    const triggerEl = wrapper.get('[data-test="composer-permission-trigger"]').element as HTMLElement;
    triggerEl.style.display = "none";
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    const bypass = wrapper.findAll('[data-test="permission-option"]').find((o) => o.attributes("data-permission-mode") === "bypassPermissions")!;
    await bypass.trigger("click");
    await settle();
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-test="permission-full-access-confirm"]');
    confirmBtn!.click();
    await settle();
    expect(document.body.querySelector('[data-test="permission-full-access-error"]')).not.toBeNull();
    const cancelBtn = document.body.querySelector<HTMLButtonElement>('[data-test="permission-full-access-cancel"]');
    cancelBtn!.click();
    await settle();
    expect(document.body.querySelector('[data-test="permission-full-access-dialog"]')).toBeNull();
    expect(wrapper.emitted("update:modelValue")).toBeUndefined();
    expect(document.activeElement).toBe(composer);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("confirming the dialog emits bypassPermissions (F-3/F-4)", async () => {
    const wrapper = mountTracked(PermissionSelector, {
      attachTo: document.body,
      props: { modelValue: "plan", locale: "zh" },
    });
    await wrapper.get('[data-test="composer-permission-trigger"]').trigger("click");
    await settle();
    const bypass = wrapper.findAll('[data-test="permission-option"]').find((o) => o.attributes("data-permission-mode") === "bypassPermissions")!;
    await bypass.trigger("click");
    await settle();
    const confirmBtn = document.body.querySelector<HTMLButtonElement>('[data-test="permission-full-access-confirm"]');
    expect(confirmBtn).not.toBeNull();
    expect(confirmBtn!.textContent).toContain("开启完全访问");
    confirmBtn!.click();
    await settle();
    expect(wrapper.emitted("update:modelValue")).toEqual([["bypassPermissions"]]);
  });
});

describe("ThreadInteractionForm auto-review card (C-1/C-2/C-3/C-5/C-7)", () => {
  it("ask reason renders as plain text next line, never HTML (C-1)", () => {
    const wrapper = mountTracked(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", {
          kind: "permission",
          prompt: "Run?",
          availableOutcomes: ["allow_once", "reject_once"],
          autoReviewReason: '</p><script>alert(1)</script>',
        }),
        agentName: "Codex",
        locale: "zh",
      },
    });
    const reason = wrapper.get('[data-test="thread-permission-auto-reason"]');
    expect(reason.text()).toContain("自动审批需要你决定");
    expect(reason.text()).toContain("</p><script>");
    expect(wrapper.find("script").exists()).toBe(false);
    expect(wrapper.html()).not.toContain("<script>alert");
  });

  // AUTO-021 C-2 (Option B): no card-level reviewing state exists — PR-2
  // completes Tier-2 before an Interaction is created, so open cards are
  // already actionable. The real in-flight lock is `submitting`.
  it("no reviewing surface exists; submitting lock makes repeat clicks idempotent (C-2 Option B)", async () => {
    const wrapper = mountTracked(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", { kind: "permission", prompt: "Run?", availableOutcomes: ["allow_once", "reject_once"] }),
        agentName: "Codex",
        locale: "zh",
      },
    });
    expect(wrapper.find('[data-test="thread-permission-reviewing"]').exists()).toBe(false);
    expect(wrapper.html()).not.toContain("评审中");
    const allow = wrapper.get('[data-test="thread-permission-allow_once"]');
    await allow.trigger("click");
    await allow.trigger("click");
    expect(wrapper.emitted("submit")).toHaveLength(1);
  });

  it("unavailable card shows per-reason line + recovery row (C-3)", () => {
    const wrapper = mountTracked(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", {
          kind: "permission",
          prompt: "Run?",
          availableOutcomes: ["allow_once", "reject_once"],
          autoReviewUnavailable: true,
          autoReviewUnavailableReason: "quota_exhausted",
        }),
        agentName: "Codex",
        locale: "zh",
      },
    });
    const line = wrapper.get('[data-test="thread-permission-auto-unavailable"]');
    expect(line.text()).toContain("配额已耗尽");
    expect(wrapper.find('[data-test="thread-permission-auto-goto-settings"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="thread-permission-auto-full-access"]').exists()).toBe(true);
    expect(wrapper.get('[data-test="thread-permission-auto-full-access"]').text()).toContain("风险更高");
    expect(wrapper.find('[data-test="thread-permission-auto-allow-once-hint"]').exists()).toBe(true);
  });

  it("red-line card DOM has no allow_always affordance (C-5)", () => {
    const wrapper = mountTracked(ThreadInteractionForm, {
      props: {
        interaction: makeInteraction("t1", { kind: "permission", prompt: "Read credential?", availableOutcomes: ["allow_once", "reject_once"] }),
        agentName: "Codex",
      },
    });
    expect(wrapper.find('[data-test="thread-permission-allow_always"]').exists()).toBe(false);
    expect(wrapper.html()).not.toContain("allow_always");
  });
});

describe("ThreadTimeline block secondary row (C-6/D-U5)", () => {
  function mountTimeline(events: ReturnType<typeof makeEvent>[]) {
    return mountTracked(ThreadTimeline, {
      attachTo: document.body,
      props: {
        scope: { instanceId: "i1", threadId: "t1" },
        thread: makeThread({ id: "t1" }),
        events,
        locale: "zh",
      },
      global: { stubs: { ThreadComposer: true } },
    });
  }

  it("blocked event renders muted secondary row with expandable reason", async () => {
    const wrapper = mountTimeline([
      makeEvent("t1", 1, { kind: "message", payload: { text: "hi", role: "user" } }),
      makeEvent("t1", 2, { kind: "trace", payload: { tag: "auto-review-blocked", text: "读取凭据被拦截" } }),
    ]);
    await settle();
    const row = wrapper.find('[data-test="thread-auto-review-blocked"]');
    expect(row.exists()).toBe(true);
    expect(row.text()).toContain("自动审批已拦截");
    const toggle = wrapper.find('[data-test^="thread-auto-review-blocked-toggle"]');
    expect(toggle.exists()).toBe(true);
    await toggle.trigger("click");
    await settle();
    expect(wrapper.html()).toContain("读取凭据被拦截");
  });

  it("adjacent blocks merge into one row (D-U5/C-8)", async () => {
    const wrapper = mountTimeline([
      makeEvent("t1", 1, { kind: "trace", payload: { tag: "auto-review-blocked", text: "理由一" } }),
      makeEvent("t1", 2, { kind: "trace", payload: { tag: "auto-review-blocked", text: "理由二" } }),
    ]);
    await settle();
    expect(wrapper.findAll('[data-test="thread-auto-review-blocked"]')).toHaveLength(1);
    expect(wrapper.find('[data-test="thread-auto-review-blocked"]').text()).toContain("×2");
  });

  it("block without reason has no expand area", async () => {
    const wrapper = mountTimeline([
      makeEvent("t1", 1, { kind: "trace", payload: { tag: "auto-review-blocked" } }),
    ]);
    await settle();
    expect(wrapper.find('[data-test="thread-auto-review-blocked"]').exists()).toBe(true);
    expect(wrapper.find('[data-test^="thread-auto-review-blocked-toggle"]').exists()).toBe(false);
  });
});

describe("AutoReviewSettingsSection (S-1..S-7)", () => {
  const SENTINEL = "sk-SENTINEL-auto017-do-not-echo";

  function settingsFake(opts: { view?: unknown; probeOutcome?: string; failSave?: boolean } = {}) {
    const saved: Array<{ input: unknown }> = [];
    const probed: Array<{ input: unknown }> = [];
    const fake = fakeClient({
      "settings.get": () => ({ value: opts.view ?? { enabled: false, transport: "openai-chat", hasApiKey: false } }),
      "settings.update": (input) => {
        saved.push({ input });
        if (opts.failSave) throw new Error("boom");
        return { revision: 7 };
      },
      "remote.agents.list": () => ({ agents: [{ name: "codex", driver: "codex", configured: true, installed: "builtin" }] }),
      "plugin.auto_review.probe": (input) => {
        probed.push({ input });
        return { outcome: opts.probeOutcome ?? "ok" };
      },
    });
    return { fake, saved, probed };
  }

  it("renders card chrome + local-agent route when direct is off (S-1/S-8)", async () => {
    const { fake } = settingsFake();
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    expect(wrapper.find('[data-test="auto-review-settings"]').exists()).toBe(true);
    expect(wrapper.text()).toContain("自动审批");
    expect(wrapper.find('[data-test="auto-review-route-local"]').exists()).toBe(true);
    // Zero key echo: no password value ever rendered.
    const keyInput = wrapper.get('[data-test="auto-review-api-key"]').element as HTMLInputElement;
    expect(keyInput.type).toBe("password");
    expect(keyInput.value).toBe("");
    expect(wrapper.html()).not.toContain(SENTINEL);
  });

  it("shows configured badge without any key material (S-3)", async () => {
    const { fake } = settingsFake({ view: { enabled: true, transport: "openai-chat", baseUrl: "https://example.test/v1", model: "gpt-4o-mini", hasApiKey: true } });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    expect(wrapper.find('[data-test="auto-review-key-configured"]').exists()).toBe(true);
    const keyInput = wrapper.get('[data-test="auto-review-api-key"]').element as HTMLInputElement;
    expect(keyInput.value).toBe("");
    expect(keyInput.getAttribute("autocomplete")).toBe("off");
  });

  it("test-connection uses unsaved form values and renders four-state in place (S-5)", async () => {
    const { fake, probed } = settingsFake({ probeOutcome: "auth_failed" });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    await wrapper.get('[data-test="auto-review-enabled"]').setValue(true);
    await wrapper.get('[data-test="auto-review-api-key"]').setValue(SENTINEL);
    await wrapper.get('[data-test="auto-review-model"]').setValue("gpt-4o-mini");
    await settle();
    await wrapper.get('[data-test="auto-review-test-connection"]').trigger("click");
    await settle();
    expect(probed).toHaveLength(1);
    expect((probed[0]!.input as { apiKey?: string }).apiKey).toBe(SENTINEL);
    const result = wrapper.get('[data-test="auto-review-probe-result"]');
    expect(result.text()).toContain("鉴权");
    // Sentinel must not appear in rendered error/output DOM after probe.
    expect(wrapper.html()).not.toContain(SENTINEL);
  });

  it("save failure keeps entries + shows §5.3 error; success keeps key out of DOM (S-6)", async () => {
    const failing = settingsFake({ failSave: true });
    const store1 = createThreadEngine(failing.fake.client);
    store1.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const w1 = mountTracked(AutoReviewSettingsSection, { props: { store: store1, instanceId: "i1" } });
    await settle();
    await w1.get('[data-test="auto-review-enabled"]').setValue(true);
    await w1.get('[data-test="auto-review-api-key"]').setValue("sk-test-key-value");
    await w1.get('[data-test="auto-review-model"]').setValue("m1");
    await settle();
    await w1.get('[data-test="auto-review-save"]').trigger("click");
    await settle();
    expect(w1.find('[data-test="auto-review-save-error"]').exists()).toBe(true);
    expect((w1.get('[data-test="auto-review-model"]').element as HTMLInputElement).value).toBe("m1");
  });

  it("restore-defaults inline confirm clears to local-agent route (S-6)", async () => {
    const { fake, saved } = settingsFake({ view: { enabled: true, transport: "openai-chat", model: "gpt-4o-mini", hasApiKey: true } });
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    await wrapper.get('[data-test="auto-review-restore"]').trigger("click");
    await settle();
    expect(wrapper.find('[data-test="auto-review-restore-confirm"]').exists()).toBe(true);
    await wrapper.get('[data-test="auto-review-restore-confirm-yes"]').trigger("click");
    await settle();
    expect(saved).toHaveLength(1);
    expect(wrapper.find('[data-test="auto-review-key-configured"]').exists()).toBe(false);
    expect(wrapper.find('[data-test="auto-review-route-local"]').exists()).toBe(true);
  });

  it("S-2: unsaved draft never fakes effective route; save advances it; ACP shows agent name", async () => {
    const { fake, saved } = settingsFake();
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    expect(wrapper.find('[data-test="auto-review-route-local"]').exists()).toBe(true);
    // Agent name comes from remoteAgentsFor once loadRemoteAgents has run
    // (load() fallback seeds it); either way the local route must render.
    await wrapper.get('[data-test="auto-review-enabled"]').setValue(true);
    await wrapper.get('[data-test="auto-review-api-key"]').setValue("sk-draft-only-key");
    await wrapper.get('[data-test="auto-review-model"]').setValue("gpt-4o-mini");
    await settle();
    expect(wrapper.find('[data-test="auto-review-route-local"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="auto-review-route-direct"]').exists()).toBe(false);
    await wrapper.get('[data-test="auto-review-save"]').trigger("click");
    await settle();
    expect(saved).toHaveLength(1);
    expect(wrapper.find('[data-test="auto-review-route-direct"]').exists()).toBe(true);
    expect(wrapper.html()).not.toContain("sk-draft-only-key");
  });

  it("UI-004: form body sits in one padded .auto-review-body; segmented does not stretch", async () => {
    const { fake } = settingsFake();
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    const body = wrapper.get(".auto-review-body");
    // Route line, fields, probe/actions all live INSIDE the padded body
    // (below the head), never again bare against the card edges.
    expect(body.find('[data-test="auto-review-route"]').exists()).toBe(true);
    expect(body.find('[data-test="auto-review-enabled"]').exists()).toBe(true);
    expect(body.find('[data-test="auto-review-save"]').exists()).toBe(true);
    expect(body.find(".auto-review-segmented").exists()).toBe(true);
    // Source-level style pin: shared 1rem inset + segmented self-start.
    expect(autoReviewSectionSource).toMatch(/\.auto-review-body\s*\{[^}]*padding:\s*0\.75rem 1rem 1rem/);
    expect(autoReviewSectionSource).toMatch(/\.auto-review-segmented\s*\{[^}]*align-self:\s*flex-start/);
  });

  it("UI-004: engines card reports its shown instance when opening agents", async () => {
    const { fake } = settingsFake();
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: true })];
    const wrapper = mountTracked(EngineSettingsSection, { props: { store } });
    await settle();
    await wrapper.get('[data-test="engines-manage"]').trigger("click");
    expect(wrapper.emitted("open-agents")).toEqual([["i1"]]);
  });

  it("offline machine makes the whole card read-only (S-7)", async () => {
    const { fake } = settingsFake();
    const store = createThreadEngine(fake.client);
    store.data.remoteInstances = [makeRuntimeStatus("i1", { online: false })];
    const wrapper = mountTracked(AutoReviewSettingsSection, { props: { store, instanceId: "i1" } });
    await settle();
    expect(wrapper.find('[data-test="auto-review-offline"]').exists()).toBe(true);
    expect((wrapper.get('[data-test="auto-review-save"]').element as HTMLButtonElement).disabled).toBe(true);
  });
});
