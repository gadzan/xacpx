import type { ThreadEngine } from "./store";
import {
  listTeamTemplates,
  type TeamMember,
  type TeamPreset,
  type TeamPresetSlot,
  type TeamRoleTemplate,
} from "./team-client";

export const BUILTIN_ROLE_TEMPLATE_IDS = ["developer", "reviewer", "tester", "designer", "researcher"] as const;
export type BuiltinRoleTemplateId = typeof BUILTIN_ROLE_TEMPLATE_IDS[number];

export const BUILTIN_DELIVERY_PRESET_ID = "delivery-team";
export const BUILTIN_REVIEW_PRESET_ID = "design-review";

export const TEAM_ROLE_TEMPLATE_LIMIT = 12;
export const TEAM_PRESET_LIMIT = 12;
export const TEAM_PRESET_SLOT_LIMIT = 20;

export const TEAM_ROLE_ERROR_CODES = [
  "team-role-builtin-immutable",
  "team-role-template-not-found",
  "team-role-invalid",
  "team-role-name-conflict",
  "team-role-limit",
  "team-preset-invalid",
  "team-preset-limit",
  "team-preset-not-found",
  "team-remote-unavailable",
  "team-remote-disabled",
  "team-remote-unsupported",
  "team-remote-no-workspace",
  "team-remote-workspace-required",
  "team-workspace-unavailable",
  "team-instance-mismatch",
] as const;

type Copy = { zh: string; en: string };

const BUILTIN_DEFS: Record<BuiltinRoleTemplateId, {
  readOnly: boolean;
  name: Copy;
  description: Copy;
  prompt: string;
}> = {
  developer: {
    readOnly: false,
    name: { zh: "开发者", en: "Developer" },
    description: {
      zh: "负责实现与修改代码，按任务交付可验证的改动。",
      en: "Implements and changes code, delivering verifiable work for the task.",
    },
    prompt: "You are the Developer on this team. Implement the requested changes carefully, keep scope tight, and report what changed and how it was verified.",
  },
  reviewer: {
    readOnly: true,
    name: { zh: "审查者", en: "Reviewer" },
    description: {
      zh: "只读审查代码与方案，指出风险、缺陷和遗漏。",
      en: "Reviews code and plans read-only, flagging risks, defects, and gaps.",
    },
    prompt: "You are the Reviewer on this team. Inspect work for bugs, regressions, and missing tests. Give concrete, prioritized findings; do not edit files unless explicitly asked.",
  },
  tester: {
    readOnly: false,
    name: { zh: "测试者", en: "Tester" },
    description: {
      zh: "设计并执行测试，验证行为与边界并回报证据。",
      en: "Designs and runs tests, validating behavior and edge cases with evidence.",
    },
    prompt: "You are the Tester on this team. Design and run focused tests for the requested work, report pass/fail evidence, and flag gaps.",
  },
  designer: {
    readOnly: false,
    name: { zh: "设计师", en: "Designer" },
    description: {
      zh: "打磨界面与交互，给出清晰克制的设计决策。",
      en: "Shapes the interface and interactions with clear, restrained decisions.",
    },
    prompt: "You are the Designer on this team. Shape the interface around clarity and restraint, and explain concrete design decisions and trade-offs.",
  },
  researcher: {
    readOnly: true,
    name: { zh: "研究员", en: "Researcher" },
    description: {
      zh: "只读调研问题，基于一手资料整理证据与结论。",
      en: "Researches questions read-only, grounding evidence and conclusions in primary sources.",
    },
    prompt: "You are the Researcher on this team. Investigate the question against primary sources, summarize evidence with references, and state uncertainties.",
  },
};

export function isZhLocale(locale: string | undefined): boolean {
  return String(locale ?? "en").toLowerCase().startsWith("zh");
}

export function localizedCopy(copy: Copy, locale: string | undefined): string {
  return isZhLocale(locale) ? copy.zh : copy.en;
}

export function builtinRoleTemplates(locale: string | undefined): TeamRoleTemplate[] {
  return BUILTIN_ROLE_TEMPLATE_IDS.map((id) => {
    const def = BUILTIN_DEFS[id];
    return {
      id,
      name: localizedCopy(def.name, locale),
      description: localizedCopy(def.description, locale),
      prompt: def.prompt,
      readOnly: def.readOnly,
      builtin: true,
    };
  });
}

export function isBuiltinRoleTemplateId(id: string): id is BuiltinRoleTemplateId {
  return (BUILTIN_ROLE_TEMPLATE_IDS as readonly string[]).includes(id);
}

/** Merge authoritative server templates over the locally-known builtins. Builtins
 * keep their fixed order, localized name/description, and immutability; server
 * prompts/readOnly win when supplied. Unknown/builtin-looking rows stay custom only
 * when the server says they are not builtin. */
export function mergeRoleTemplates(
  locale: string | undefined,
  serverTemplates: readonly TeamRoleTemplate[],
): { builtins: TeamRoleTemplate[]; customs: TeamRoleTemplate[]; all: TeamRoleTemplate[] } {
  const byId = new Map<string, TeamRoleTemplate>();
  for (const template of serverTemplates) {
    if (!template || typeof template.id !== "string" || !template.id.trim()) continue;
    byId.set(template.id, template);
  }
  const builtins = builtinRoleTemplates(locale).map((base) => {
    const server = byId.get(base.id);
    if (!server) return base;
    return {
      ...base,
      prompt: typeof server.prompt === "string" && server.prompt.trim() ? server.prompt : base.prompt,
      readOnly: base.readOnly,
      builtin: true,
    };
  });
  const customs = serverTemplates.filter((template) => (
    template
    && typeof template.id === "string"
    && template.id.trim()
    && !isBuiltinRoleTemplateId(template.id)
    && template.builtin !== true
  )).map((template) => ({
    ...template,
    description: typeof template.description === "string" ? template.description : "",
    prompt: typeof template.prompt === "string" ? template.prompt : "",
    readOnly: template.readOnly === true,
    builtin: false,
  }));
  return { builtins, customs, all: [...builtins, ...customs] };
}

export function buildBuiltinPresets(
  locale: string | undefined,
  templates: readonly TeamRoleTemplate[],
): TeamPreset[] {
  const byId = new Map(templates.map((template) => [template.id, template]));
  const slot = (roleTemplateId: BuiltinRoleTemplateId): TeamPresetSlot => {
    const template = byId.get(roleTemplateId);
    const fallback = builtinRoleTemplates(locale).find((entry) => entry.id === roleTemplateId)!;
    const resolved = template ?? fallback;
    return {
      roleTemplateId,
      roleName: resolved.name,
      rolePrompt: resolved.prompt,
      readOnly: resolved.readOnly,
    };
  };
  return [
    {
      id: BUILTIN_DELIVERY_PRESET_ID,
      name: isZhLocale(locale) ? "交付小组" : "Delivery team",
      description: isZhLocale(locale)
        ? "开发、审查与测试协作，把一项改动做完并验证。"
        : "Developer, reviewer, and tester collaborate to finish and verify a change.",
      slots: [slot("developer"), slot("reviewer"), slot("tester")],
      builtin: true,
      readOnly: true,
    },
    {
      id: BUILTIN_REVIEW_PRESET_ID,
      name: isZhLocale(locale) ? "方案评审" : "Design review",
      description: isZhLocale(locale)
        ? "设计、调研与审查一起审视方案，给出可执行的意见。"
        : "Designer, researcher, and reviewer examine a proposal and return actionable feedback.",
      slots: [slot("designer"), slot("researcher"), slot("reviewer")],
      builtin: true,
      readOnly: true,
    },
  ];
}

function looksLikeBuiltinPreset(preset: TeamPreset): boolean {
  return preset.builtin === true || preset.readOnly === true
    || preset.id === BUILTIN_DELIVERY_PRESET_ID
    || preset.id === BUILTIN_REVIEW_PRESET_ID
    || preset.id === "builtin-delivery"
    || preset.id === "builtin-review"
    || preset.id.startsWith("builtin-");
}

export function mergeTeamPresets(
  locale: string | undefined,
  serverPresets: readonly TeamPreset[],
  templates: readonly TeamRoleTemplate[],
): { builtins: TeamPreset[]; customs: TeamPreset[]; all: TeamPreset[] } {
  const builtins = buildBuiltinPresets(locale, templates);
  const customMap = new Map<string, TeamPreset>();
  for (const preset of serverPresets) {
    if (!preset || typeof preset.id !== "string" || !preset.id.trim()) continue;
    if (looksLikeBuiltinPreset(preset)) continue;
    const slots = Array.isArray(preset.slots) ? preset.slots.filter((slot): slot is TeamPresetSlot => (
      Boolean(slot) && typeof slot.roleName === "string"
    )).map((slot) => ({
      ...slot,
      roleName: slot.roleName,
      rolePrompt: typeof slot.rolePrompt === "string" ? slot.rolePrompt : "",
      readOnly: slot.readOnly === true,
    })) : [];
    customMap.set(preset.id, {
      ...preset,
      description: typeof preset.description === "string" ? preset.description : "",
      slots,
      builtin: false,
      readOnly: false,
    });
  }
  const customs = [...customMap.values()];
  return { builtins, customs, all: [...builtins, ...customs] };
}

export function errorCodeOf(error: unknown): string {
  if (error && typeof error === "object") {
    const record = error as { code?: unknown; message?: unknown; data?: { code?: unknown } };
    for (const candidate of [record.code, record.data?.code]) {
      if (typeof candidate === "string" && candidate) return candidate;
    }
    if (typeof record.message === "string") {
      for (const code of TEAM_ROLE_ERROR_CODES) {
        if (record.message.includes(code)) return code;
      }
    }
  }
  return "";
}

export function teamRoleErrorText(error: unknown, locale: string | undefined, fallback = ""): string {
  const code = errorCodeOf(error);
  const zh = isZhLocale(locale);
  const messages: Record<string, string> = {
    "team-role-builtin-immutable": zh ? "内置模板不可修改或删除。" : "Built-in templates cannot be edited or deleted.",
    "team-role-template-not-found": zh ? "角色模板已不存在，请刷新后重试。" : "This role template no longer exists. Refresh and try again.",
    "team-role-invalid": zh ? "角色模板内容无效，请检查名称、说明和提示词。" : "The role template is invalid. Check its name, description, and prompt.",
    "team-role-name-conflict": zh ? "已有同名的角色模板。" : "A role template with this name already exists.",
    "team-role-limit": zh ? "自定义角色模板已达上限（12 个）。" : "The custom role template limit (12) has been reached.",
    "team-preset-invalid": zh ? "团队预设无效，请检查名称和成员角色。" : "The team preset is invalid. Check its name and member roles.",
    "team-preset-limit": zh ? "自定义团队预设已达上限（12 个）。" : "The custom team preset limit (12) has been reached.",
    "team-preset-not-found": zh ? "团队预设已不存在。" : "This team preset no longer exists.",
    "team-remote-unavailable": zh ? "目标机器离线或暂时不可用，请稍后重试。" : "The target machine is offline or unavailable. Try again later.",
    "team-remote-disabled": zh ? "目标机器未启用跨设备团队。" : "Cross-device teams are disabled on the target machine.",
    "team-remote-unsupported": zh ? "目标机器未启用跨设备团队或版本不支持。" : "Cross-device team disabled or update required on the target machine.",
    "team-remote-no-workspace": zh ? "目标机器没有可用工作区，无法创建成员。" : "The target machine has no available workspace, so the member cannot be created.",
    "team-remote-workspace-required": zh ? "请先为目标机器选择工作区。" : "Choose a workspace for the target machine first.",
    "team-workspace-unavailable": zh ? "目标工作区不可用或已不存在。" : "The target workspace is unavailable or no longer exists.",
    "team-instance-mismatch": zh ? "团队请求与当前实例不匹配，请刷新后重试。" : "The team request does not match this instance. Refresh and try again.",
  };
  if (code && messages[code]) return messages[code]!;
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return raw || fallback || (zh ? "操作失败，请稍后重试。" : "Something went wrong. Try again.");
}

export function roleNameExists(
  name: string,
  templates: readonly TeamRoleTemplate[],
  exceptId?: string,
): boolean {
  const needle = name.trim().toLocaleLowerCase();
  if (!needle) return false;
  return templates.some((template) => template.id !== exceptId && template.name.trim().toLocaleLowerCase() === needle);
}

export function presetNameExists(name: string, presets: readonly TeamPreset[], exceptId?: string): boolean {
  const needle = name.trim().toLocaleLowerCase();
  if (!needle) return false;
  return presets.some((preset) => preset.id !== exceptId && preset.name.trim().toLocaleLowerCase() === needle);
}

export function defaultTaskForRole(roleId: string | null | undefined, locale: string | undefined): string {
  const zh = isZhLocale(locale);
  if (roleId === "reviewer") {
    return zh ? "请审查当前改动，指出风险、缺陷和需要修改的地方。" : "Review the current changes and flag risks, defects, and fixes needed.";
  }
  if (roleId === "tester") {
    return zh ? "请为当前改动设计并运行测试，并回报结果。" : "Design and run tests for the current changes, and report the results.";
  }
  return "";
}

/** Rebuild the role snapshot an attach call needs to restore a detached member.
 * Built-ins resolve through the authoritative server table and omit the prompt
 * override so the kernel resolves its own built-in template; custom roles keep
 * the current server prompt. A deleted custom template is an explicit error so
 * undo never silently downgrades to an unconstrained role. */
export async function attachRoleSnapshotForMember(
  store: ThreadEngine,
  member: Pick<TeamMember, "instanceId" | "roleTemplateId" | "roleName" | "readOnly">,
  locale: string | undefined,
): Promise<{ roleTemplateId?: string; roleName?: string; rolePrompt?: string; readOnly?: boolean }> {
  const roleTemplateId = member.roleTemplateId?.trim() ?? "";
  const roleName = member.roleName?.trim() ?? "";
  if (!roleTemplateId && !roleName) return {};
  let serverTemplates: TeamRoleTemplate[] = [];
  try {
    const result = await listTeamTemplates(store, { instanceId: member.instanceId });
    serverTemplates = result.roles;
  } catch {
    // Built-ins can still be restored by id; a missing custom template falls through to the explicit error below.
  }
  const merged = mergeRoleTemplates(locale, serverTemplates);
  const template = (roleTemplateId
    ? merged.all.find((entry) => entry.id === roleTemplateId)
    : undefined)
    ?? (roleName
      ? merged.all.find((entry) => entry.name.trim().toLowerCase() === roleName.toLowerCase())
      : undefined);
  const resolvedName = roleName || template?.name || "";
  const builtin = (roleTemplateId && isBuiltinRoleTemplateId(roleTemplateId)) || template?.builtin === true;
  if (builtin && roleTemplateId) {
    return {
      roleTemplateId,
      ...(resolvedName ? { roleName: resolvedName } : {}),
      readOnly: member.readOnly === true,
    };
  }
  const prompt = template?.prompt?.trim() ?? "";
  if (!prompt) {
    const error = new Error(isZhLocale(locale)
      ? "原角色模板已删除，无法还原该成员的角色约束。"
      : "The original role template was deleted, so this member's role constraint cannot be restored.");
    (error as Error & { code?: string }).code = "team-role-template-not-found";
    throw error;
  }
  return {
    ...(roleTemplateId ? { roleTemplateId } : {}),
    ...(resolvedName ? { roleName: resolvedName } : {}),
    rolePrompt: prompt,
    readOnly: member.readOnly === true,
  };
}
