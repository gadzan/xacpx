/**
 * Team roster model: user-composed team members stored in
 * `thread.settings.teamRoster` and rendered to the Lead as data only.
 *
 * Shapes mirror the kernel contract (`TeamRosterEntry`,
 * `plugin.team.templates.list`). Built-in templates are kept here as a graceful
 * fallback for backends that predate `plugin.team.templates.list`.
 */

export const TEAM_ROSTER_LIMIT = 8;
export const TEAM_ROSTER_TITLE_MAX = 120;
export const TEAM_ROSTER_RESPONSIBILITY_MAX = 500;
export const TEAM_ROSTER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface TeamLocalizedText {
  zh: string;
  en: string;
}

export interface TeamRoleTemplateView {
  id: string;
  name: TeamLocalizedText;
  title: TeamLocalizedText;
  description: TeamLocalizedText;
  responsibility: TeamLocalizedText;
  readOnly: boolean;
}

export interface TeamPresetRoleView {
  id?: string;
  templateId: string;
  title: TeamLocalizedText;
  responsibility: TeamLocalizedText;
  readOnly?: boolean;
}

export interface TeamFormationView {
  id: string;
  name: TeamLocalizedText;
  description: TeamLocalizedText;
  roleIds: string[];
  roles: TeamPresetRoleView[];
}

export interface TeamTemplatesCatalog {
  templates: TeamRoleTemplateView[];
  formations: TeamFormationView[];
}

export interface TeamRosterEntry {
  id: string;
  title: string;
  responsibility: string;
  templateId?: string;
  memberId?: string;
}

const BUILTIN_TEMPLATES: readonly TeamRoleTemplateView[] = [
  {
    id: "developer",
    name: { zh: "研发", en: "Developer" },
    title: { zh: "研发", en: "Developer" },
    description: {
      zh: "负责在项目中实现功能、修复问题并完成自检。",
      en: "Implements features and fixes in the project with a basic self-check.",
    },
    responsibility: {
      zh: "负责实现与修改代码，说明关键改动、验证结果与未覆盖边界。",
      en: "Own implementation and code changes; explain key edits, verification, and unverified boundaries.",
    },
    readOnly: false,
  },
  {
    id: "reviewer",
    name: { zh: "评审", en: "Reviewer" },
    title: { zh: "评审", en: "Reviewer" },
    description: {
      zh: "严格只读的代码与方案评审，不修改任何文件。",
      en: "Strict read-only review of code and plans; never edits any file.",
    },
    responsibility: {
      zh: "只读审查改动、风险、测试覆盖与需求符合度，给出明确结论和问题清单，绝不修改代码或文件。",
      en: "Review changes, risks, test coverage, and requirement fit read-only; return a clear verdict and issue list without editing code or files.",
    },
    readOnly: true,
  },
  {
    id: "tester",
    name: { zh: "测试", en: "Tester" },
    title: { zh: "测试", en: "Tester" },
    description: {
      zh: "负责验收与验证，用测试和可复现检查确认结果。",
      en: "Owns acceptance and verification with tests and reproducible checks.",
    },
    responsibility: {
      zh: "负责列出并执行验收与验证步骤，记录可复现证据、失败现象与未覆盖边界。",
      en: "Own acceptance and verification steps; record reproducible evidence, failures, and unverified boundaries.",
    },
    readOnly: false,
  },
  {
    id: "researcher",
    name: { zh: "调研", en: "Researcher" },
    title: { zh: "调研", en: "Researcher" },
    description: {
      zh: "收集事实、比较可行方案并给出有依据的建议。",
      en: "Gathers facts, compares practical options, and gives evidence-based recommendations.",
    },
    responsibility: {
      zh: "负责调研现有实现与外部资料，区分已验证事实与假设，给出简洁且有依据的建议。",
      en: "Research the existing implementation and external references; separate verified facts from assumptions and give a concise, evidence-based recommendation.",
    },
    readOnly: false,
  },
  {
    id: "designer",
    name: { zh: "设计", en: "Designer" },
    title: { zh: "设计", en: "Designer" },
    description: {
      zh: "梳理体验与界面方案，定义清晰的状态、交互与视觉细节。",
      en: "Shapes experience and interface direction with clear states, interactions, and visual detail.",
    },
    responsibility: {
      zh: "负责梳理用户路径与界面状态，给出可落地的设计约束、交互细节与验收要点。",
      en: "Map user flows and interface states; provide actionable design constraints, interaction details, and acceptance points.",
    },
    readOnly: false,
  },
  {
    id: "release",
    name: { zh: "发布", en: "Release" },
    title: { zh: "发布", en: "Release" },
    description: {
      zh: "检查发布条件、版本一致性与回滚准备。",
      en: "Checks release readiness, version consistency, and rollback preparation.",
    },
    responsibility: {
      zh: "负责核对发布前检查、版本与元数据一致性、发布步骤和回滚预案，报告阻塞项。",
      en: "Verify pre-release checks, version and metadata consistency, release steps, and rollback readiness; report blockers.",
    },
    readOnly: false,
  },
];

function presetRoles(templateIds: readonly string[]): TeamPresetRoleView[] {
  return templateIds.flatMap((templateId) => {
    const template = BUILTIN_TEMPLATES.find((entry) => entry.id === templateId);
    if (!template) return [];
    return [{
      id: template.id,
      templateId: template.id,
      title: template.title,
      responsibility: template.responsibility,
      readOnly: template.readOnly,
    }];
  });
}

const BUILTIN_FORMATIONS: readonly TeamFormationView[] = [
  {
    id: "standard-dev",
    name: { zh: "研发标准队", en: "Standard Dev Team" },
    description: {
      zh: "研发、严格只读评审与测试验收的标准组合，适合完整功能交付。",
      en: "Developer, strict read-only reviewer, and tester for complete feature delivery.",
    },
    roleIds: ["developer", "reviewer", "tester"],
    roles: presetRoles(["developer", "reviewer", "tester"]),
  },
  {
    id: "fast-pair",
    name: { zh: "双人快跑", en: "Fast Pair" },
    description: {
      zh: "研发 + 严格只读评审的轻量组合，适合小改动和快速迭代。",
      en: "Lightweight developer + strict read-only reviewer pair for small changes and quick iteration.",
    },
    roleIds: ["developer", "reviewer"],
    roles: presetRoles(["developer", "reviewer"]),
  },
  {
    id: "dev-test",
    name: { zh: "研发 + 测试", en: "Developer + Tester" },
    description: {
      zh: "研发实现 + 测试验收的组合，适合需要独立验证的小步交付。",
      en: "Developer implementation plus independent tester verification for small deliveries.",
    },
    roleIds: ["developer", "tester"],
    roles: presetRoles(["developer", "tester"]),
  },
];

/** Same structure as `plugin.team.templates.list`; used when the backend predates it. */
export function builtinTeamTemplates(): TeamTemplatesCatalog {
  return {
    templates: BUILTIN_TEMPLATES.map((template) => ({
      ...template,
      name: { ...template.name },
      title: { ...template.title },
      description: { ...template.description },
      responsibility: { ...template.responsibility },
    })),
    formations: BUILTIN_FORMATIONS.map((formation) => ({
      ...formation,
      name: { ...formation.name },
      description: { ...formation.description },
      roleIds: [...formation.roleIds],
      roles: formation.roles.map((role) => ({
        ...role,
        title: { ...role.title },
        responsibility: { ...role.responsibility },
      })),
    })),
  };
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function localizedOf(value: unknown): TeamLocalizedText | null {
  if (typeof value === "string") {
    const text = value.trim();
    return text ? { zh: text, en: text } : null;
  }
  const record = recordOf(value);
  const zh = textOf(record.zh);
  const en = textOf(record.en);
  if (!zh && !en) return null;
  return { zh: zh || en, en: en || zh };
}

function normalizeTemplate(raw: unknown): TeamRoleTemplateView | null {
  const record = recordOf(raw);
  const id = textOf(record.id);
  if (!id || !TEAM_ROSTER_ID_PATTERN.test(id)) return null;
  const title = localizedOf(record.title) ?? localizedOf(record.name);
  if (!title) return null;
  const name = localizedOf(record.name) ?? title;
  return {
    id,
    name,
    title,
    description: localizedOf(record.description) ?? { zh: "", en: "" },
    responsibility: localizedOf(record.responsibility) ?? { zh: title.zh, en: title.en },
    readOnly: record.readOnly === true,
  };
}

function normalizePresetRole(raw: unknown): TeamPresetRoleView | null {
  const record = recordOf(raw);
  const templateId = textOf(record.templateId) || textOf(record.id);
  if (!templateId || !TEAM_ROSTER_ID_PATTERN.test(templateId)) return null;
  const title = localizedOf(record.title);
  if (!title) return null;
  return {
    ...(textOf(record.id) ? { id: textOf(record.id) } : {}),
    templateId,
    title,
    responsibility: localizedOf(record.responsibility) ?? { zh: title.zh, en: title.en },
    readOnly: record.readOnly === true,
  };
}

function normalizeFormation(raw: unknown): TeamFormationView | null {
  const record = recordOf(raw);
  const id = textOf(record.id);
  if (!id) return null;
  const roles = Array.isArray(record.roles)
    ? record.roles.flatMap((entry) => {
      const role = normalizePresetRole(entry);
      return role ? [role] : [];
    })
    : [];
  const roleIds = Array.isArray(record.roleIds)
    ? record.roleIds.filter((entry): entry is string => typeof entry === "string")
    : roles.map((role) => role.templateId);
  if (!roles.length) return null;
  return {
    id,
    name: localizedOf(record.name) ?? { zh: id, en: id },
    description: localizedOf(record.description) ?? { zh: "", en: "" },
    roleIds,
    roles,
  };
}

/**
 * Accepts the backend catalog (`templates`/`presets` with `roles`/`formations`
 * synonyms). Returns null when nothing valid came back so the caller can fall
 * back to the built-in catalog quietly.
 */
export function normalizeTeamTemplates(raw: unknown): TeamTemplatesCatalog | null {
  const record = recordOf(raw);
  const templateSource = Array.isArray(record.templates) && record.templates.length
    ? record.templates
    : Array.isArray(record.roles) ? record.roles : [];
  const formationSource = Array.isArray(record.presets) && record.presets.length
    ? record.presets
    : Array.isArray(record.formations) ? record.formations : [];
  const templates = templateSource.flatMap((entry) => {
    const template = normalizeTemplate(entry);
    return template ? [template] : [];
  });
  const formations = formationSource.flatMap((entry) => {
    const formation = normalizeFormation(entry);
    return formation ? [formation] : [];
  });
  if (!templates.length && !formations.length) return null;
  return { templates, formations };
}

/** Reads `thread.settings.teamRoster`; invalid or unknown fields are dropped. */
export function normalizeRoster(raw: unknown): TeamRosterEntry[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const roster: TeamRosterEntry[] = [];
  for (const rawEntry of raw) {
    if (roster.length >= TEAM_ROSTER_LIMIT) break;
    const entry = recordOf(rawEntry);
    const id = textOf(entry.id);
    const title = textOf(entry.title);
    const responsibility = textOf(entry.responsibility);
    if (!id || !TEAM_ROSTER_ID_PATTERN.test(id) || seen.has(id)) continue;
    if (!title || title.length > TEAM_ROSTER_TITLE_MAX) continue;
    if (!responsibility || responsibility.length > TEAM_ROSTER_RESPONSIBILITY_MAX) continue;
    const templateId = textOf(entry.templateId);
    const memberId = textOf(entry.memberId);
    seen.add(id);
    roster.push({
      id,
      title,
      responsibility,
      ...(templateId && TEAM_ROSTER_ID_PATTERN.test(templateId) ? { templateId } : {}),
      ...(memberId && TEAM_ROSTER_ID_PATTERN.test(memberId) ? { memberId } : {}),
    });
  }
  return roster;
}

export function pickLocalized(text: TeamLocalizedText | undefined, locale: string | undefined): string {
  if (!text) return "";
  return locale && locale.toLowerCase().startsWith("zh") ? text.zh : text.en;
}

export function rosterEntryFromTemplate(template: TeamRoleTemplateView, locale: string | undefined): TeamRosterEntry {
  return {
    id: template.id,
    templateId: template.id,
    title: pickLocalized(template.title, locale).slice(0, TEAM_ROSTER_TITLE_MAX),
    responsibility: pickLocalized(template.responsibility, locale).slice(0, TEAM_ROSTER_RESPONSIBILITY_MAX),
  };
}

export function rosterEntriesFromFormation(formation: TeamFormationView, locale: string | undefined): TeamRosterEntry[] {
  const entries: TeamRosterEntry[] = [];
  for (const role of formation.roles) {
    if (entries.length >= TEAM_ROSTER_LIMIT) break;
    const id = (role.id || role.templateId).trim();
    if (!id || !TEAM_ROSTER_ID_PATTERN.test(id) || entries.some((entry) => entry.id === id)) continue;
    entries.push({
      id,
      templateId: role.templateId.trim() || id,
      title: pickLocalized(role.title, locale).slice(0, TEAM_ROSTER_TITLE_MAX),
      responsibility: pickLocalized(role.responsibility, locale).slice(0, TEAM_ROSTER_RESPONSIBILITY_MAX),
    });
  }
  return entries;
}

/** Unique roster id for an existing local Bot; keeps the kernel id charset. */
export function botRosterId(threadId: string, taken: ReadonlySet<string>): string {
  const base = `bot-${threadId}`.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 56) || "bot-partner";
  if (!taken.has(base)) return base;
  for (let index = 2; index < 100; index += 1) {
    const candidate = `${base}-${index}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 52)}-${Date.now().toString(36)}`;
}

export type RosterValidation =
  | { ok: true; roster: TeamRosterEntry[] }
  | { ok: false; reason: "limit" | "title" | "responsibility" | "id" };

/** Boundary validation before writing `settings.teamRoster`. */
export function validateRoster(entries: readonly TeamRosterEntry[]): RosterValidation {
  if (entries.length > TEAM_ROSTER_LIMIT) return { ok: false, reason: "limit" };
  const seen = new Set<string>();
  const roster: TeamRosterEntry[] = [];
  for (const raw of entries) {
    const id = raw.id.trim();
    if (!id || !TEAM_ROSTER_ID_PATTERN.test(id) || seen.has(id)) return { ok: false, reason: "id" };
    const title = raw.title.trim();
    if (!title || title.length > TEAM_ROSTER_TITLE_MAX) return { ok: false, reason: "title" };
    const responsibility = raw.responsibility.trim();
    if (!responsibility || responsibility.length > TEAM_ROSTER_RESPONSIBILITY_MAX) {
      return { ok: false, reason: "responsibility" };
    }
    seen.add(id);
    roster.push({
      id,
      title,
      responsibility,
      ...(raw.templateId && TEAM_ROSTER_ID_PATTERN.test(raw.templateId) ? { templateId: raw.templateId } : {}),
      ...(raw.memberId && TEAM_ROSTER_ID_PATTERN.test(raw.memberId) ? { memberId: raw.memberId } : {}),
    });
  }
  return { ok: true, roster };
}
