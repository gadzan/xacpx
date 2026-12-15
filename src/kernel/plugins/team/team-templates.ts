import { en } from "../../../i18n/messages/en";
import { zh } from "../../../i18n/messages/zh";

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

type RoleTemplateId = keyof typeof en.team.templates;

function localized<T extends keyof typeof en.team.templates[RoleTemplateId]>(templateId: RoleTemplateId, field: T): TeamLocalizedText {
  return { zh: zh.team.templates[templateId][field], en: en.team.templates[templateId][field] };
}

function roleTemplate(id: RoleTemplateId, readOnly: boolean): TeamRoleTemplate {
  return {
    id,
    name: localized(id, "name"),
    title: localized(id, "title"),
    description: localized(id, "description"),
    responsibility: localized(id, "responsibility"),
    readOnly,
  };
}

const ROLE_TEMPLATES: readonly TeamRoleTemplate[] = [
  roleTemplate("developer", false),
  roleTemplate("reviewer", true),
  roleTemplate("tester", false),
  roleTemplate("researcher", false),
  roleTemplate("designer", false),
  roleTemplate("release", false),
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
    name: { zh: zh.team.presets.standardDev.name, en: en.team.presets.standardDev.name },
    description: { zh: zh.team.presets.standardDev.description, en: en.team.presets.standardDev.description },
    roleIds: [...STANDARD_DEV_ROLE_IDS],
    roles: presetRoles(STANDARD_DEV_ROLE_IDS),
  },
  {
    id: "fast-pair",
    name: { zh: zh.team.presets.fastPair.name, en: en.team.presets.fastPair.name },
    description: { zh: zh.team.presets.fastPair.description, en: en.team.presets.fastPair.description },
    roleIds: [...FAST_PAIR_ROLE_IDS],
    roles: presetRoles(FAST_PAIR_ROLE_IDS),
  },
];

export const TEAM_ROLE_TEMPLATES: readonly TeamRoleTemplate[] = ROLE_TEMPLATES;
export const TEAM_FORMATION_PRESETS: readonly TeamFormationPreset[] = FORMATION_PRESETS;
