export const labels = {
  en: {
    title: "Memory", enabled: "Use memory", about: "About me", aboutHint: "What should this Bot know about you?", search: "Search memories", add: "New memory", empty: "No memories yet", loading: "Loading…", failed: "Could not load memories", retry: "Retry", back: "Back", edit: "Edit", remove: "Delete", done: "Done", save: "Saving…", saved: "Saved", saveFailed: "Could not save", tooLong: "Text is too long", titleField: "Title", bodyField: "Memory", required: "Add a title and memory", conflict: "This memory changed elsewhere.", latest: "Use latest", mine: "Keep mine", deleteTitle: "Delete memory?", deleteMessage: "This memory will be removed permanently.", cancel: "Cancel", deleteConfirm: "Delete", changed: "Memory changed elsewhere. The latest version is shown; review it before deleting.",
    types: { user: "About you", feedback: "Preferences", project: "Projects", reference: "References" },
  },
  zh: {
    title: "记忆", enabled: "启用记忆", about: "关于我", aboutHint: "希望这个 Bot 了解你的什么？", search: "搜索记忆", add: "新建记忆", empty: "还没有记忆", loading: "加载中…", failed: "记忆加载失败", retry: "重试", back: "返回", edit: "编辑", remove: "删除", done: "完成", save: "保存中…", saved: "已保存", saveFailed: "保存失败", tooLong: "内容过长", titleField: "标题", bodyField: "记忆内容", required: "请填写标题和记忆内容", conflict: "这条记忆已在别处修改。", latest: "采用最新", mine: "保留我的", deleteTitle: "删除记忆？", deleteMessage: "这条记忆将被永久删除。", cancel: "取消", deleteConfirm: "删除", changed: "记忆已在别处修改。已显示最新版本，请确认后再删除。",
    types: { user: "关于你", feedback: "偏好反馈", project: "项目", reference: "参考资料" },
  },
} as const;

export function memoryLabels(locale?: string) {
  return locale?.toLowerCase().startsWith("zh") ? labels.zh : labels.en;
}
