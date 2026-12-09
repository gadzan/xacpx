import { resolveThreadLocale, type ThreadLocale } from "../../thread/text";

const MESSAGES = {
  en: {
    members: "Members",
    membersSummary: "{total} members",
    runningSummary: "{count} running",
    disabledSummary: "{count} disabled",
    searchMembers: "Search members",
    searchMembersPlaceholder: "Search by name, role or agent",
    clearSearch: "Clear search",
    membersNoMatch: "No members match “{query}”.",
    membersEmpty: "No members yet. Add a Bot to start collaborating.",
    running: "Running",
    ready: "Ready",
    disabled: "Disabled",
    roleLead: "Lead",
    roleMember: "Member",
    roleObserver: "Observer",
    profile: "Group profile",
    collaboration: "Routing & collaboration",
    discussion: "Roundtable discussion",
    autoSave: "Changes save automatically",
    saving: "Saving…",
    saved: "Saved",
    saveFailed: "Save failed",
    retry: "Retry",
    saveNow: "Save now",
  },
  zh: {
    members: "成员",
    membersSummary: "{total} 位成员",
    runningSummary: "{count} 位运行中",
    disabledSummary: "{count} 位已停用",
    searchMembers: "搜索成员",
    searchMembersPlaceholder: "按名称、角色或驱动搜索",
    clearSearch: "清除搜索",
    membersNoMatch: "没有匹配“{query}”的成员。",
    membersEmpty: "还没有成员，添加一个伙伴开始协作。",
    running: "运行中",
    ready: "就绪",
    disabled: "已停用",
    roleLead: "负责人",
    roleMember: "成员",
    roleObserver: "观察者",
    profile: "群简介",
    collaboration: "路由与协作策略",
    discussion: "圆桌讨论",
    autoSave: "修改会自动保存",
    saving: "正在保存…",
    saved: "已保存",
    saveFailed: "保存失败",
    retry: "重试",
    saveNow: "立即保存",
  },
} as const;

export type GroupSettingsKey = keyof (typeof MESSAGES)["en"];

export function groupSettingsText(locale: string | undefined, key: GroupSettingsKey): string {
  const resolved: ThreadLocale = resolveThreadLocale(locale);
  return MESSAGES[resolved][key];
}
