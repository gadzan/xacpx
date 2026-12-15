export interface TeamLocalizedText {
  zh: string;
  en: string;
}

export interface TeamRoleTemplate {
  id: string;
  name: TeamLocalizedText;
  title: TeamLocalizedText;
  description: TeamLocalizedText;
  responsibility: TeamLocalizedText;
  readOnly: boolean;
}

export interface TeamPresetRole {
  id: string;
  templateId: string;
  title: TeamLocalizedText;
  responsibility: TeamLocalizedText;
  readOnly: boolean;
}

export interface TeamFormationPreset {
  id: string;
  name: TeamLocalizedText;
  description: TeamLocalizedText;
  roleIds: string[];
  roles: TeamPresetRole[];
}

const ROLE_TEMPLATES: readonly TeamRoleTemplate[] = [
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

function presetRoles(roleIds: readonly string[]): TeamPresetRole[] {
  return roleIds.map((templateId) => {
    const template = ROLE_TEMPLATES.find((entry) => entry.id === templateId);
    if (!template) throw new Error(`unknown built-in role template: ${templateId}`);
    return {
      id: template.id,
      templateId: template.id,
      title: template.title,
      responsibility: template.responsibility,
      readOnly: template.readOnly,
    };
  });
}

const STANDARD_DEV_ROLE_IDS = ["developer", "reviewer", "tester"] as const;
const FAST_PAIR_ROLE_IDS = ["developer", "reviewer"] as const;

const FORMATION_PRESETS: readonly TeamFormationPreset[] = [
  {
    id: "standard-dev",
    name: { zh: "研发标准队", en: "Standard Dev Team" },
    description: {
      zh: "研发、严格只读评审与测试验收的标准组合，适合完整功能交付。",
      en: "Developer, strict read-only reviewer, and tester for complete feature delivery.",
    },
    roleIds: [...STANDARD_DEV_ROLE_IDS],
    roles: presetRoles(STANDARD_DEV_ROLE_IDS),
  },
  {
    id: "fast-pair",
    name: { zh: "双人快跑", en: "Fast Pair" },
    description: {
      zh: "研发 + 严格只读评审的轻量组合，适合小改动和快速迭代。",
      en: "Lightweight developer + strict read-only reviewer pair for small changes and quick iteration.",
    },
    roleIds: [...FAST_PAIR_ROLE_IDS],
    roles: presetRoles(FAST_PAIR_ROLE_IDS),
  },
];

export const TEAM_ROLE_TEMPLATES: readonly TeamRoleTemplate[] = ROLE_TEMPLATES;
export const TEAM_FORMATION_PRESETS: readonly TeamFormationPreset[] = FORMATION_PRESETS;
