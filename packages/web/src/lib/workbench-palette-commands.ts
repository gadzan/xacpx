/**
 * Pure factory for the workbench command palette's builtin commands.
 *
 * The shell owns the live state (open panels, theme, locale, sidebar) and
 * passes one snapshot per render; this module only decides which commands
 * genuinely apply right now and what they read (dynamic labels describe the
 * *next* state, e.g. "Switch to dark theme" while light is active). Every
 * command closes the palette after it runs (the palette emits `close` on
 * choose). Commands that open a new surface also set `yieldFocus` and run
 * through `openSurface`, so the palette's close does not steal the new
 * surface's focus back to its opener; in-place toggles (theme, locale,
 * sidebar, closing the plugins panel) leave `yieldFocus` unset so focus
 * reliably returns to the opener.
 */
import type { ThreadLocale } from "../thread/text";

export interface WorkbenchPaletteCommand {
  id: string;
  label: string;
  description?: string;
  shortcut?: string;
  keywords?: string[];
  /** True when this command opens a new surface (dialog/drawer) that
   *  should own the focus after the palette closes. */
  yieldFocus?: boolean;
  run: () => void;
}

export interface WorkbenchPaletteState {
  locale: ThreadLocale;
  /** A thread can be created only when a create-kind plugin offers one
   *  (`defaultCreateKind`) or an instance exists to create on. */
  canCreateThread: boolean;
  /** Pending "needs you" items; 0 still lists the command (it opens the
   *  empty inbox) but its description says so. */
  inboxCount: number;
  pluginsOpen: boolean;
  /** Desktop: the sidebar is collapsed when true. Mobile: the drawer is
   *  open when true. The label is resolved per surface by the caller. */
  sidebarCollapsed: boolean;
  mobileSidebarOpen: boolean;
  isMobile: boolean;
  dark: boolean;
  isApplePlatform: boolean;
}

export interface WorkbenchPaletteActions {
  closePalette: () => void;
  /** Run an action that opens a surface after the palette closes, giving
   *  the new surface the focus (the palette must not steal it back). */
  openSurface: (action: () => void) => void;
  openCreateThread: () => void;
  openScheduledTasks: () => void;
  openInbox: () => void;
  togglePlugins: () => void;
  toggleSidebar: () => void;
  toggleTheme: () => void;
  toggleLocale: () => void;
  openShortcuts: () => void;
}

export function buildWorkbenchPaletteCommands(
  state: WorkbenchPaletteState,
  actions: WorkbenchPaletteActions,
): WorkbenchPaletteCommand[] {
  const zh = state.locale === "zh";
  const commands: WorkbenchPaletteCommand[] = [];
  if (state.canCreateThread) {
    commands.push({
      id: "new-thread",
      label: zh ? "新建会话" : "New thread",
      description: zh ? "创建新的会话、伙伴、群聊或话题" : "Create a new session, bot, group or topic",
      keywords: ["new", "create", "thread", "session", "bot", "group", "topic", "新建", "创建", "会话", "伙伴", "群聊", "话题"],
      shortcut: state.isApplePlatform ? "⌘⇧O" : "Ctrl+Shift+O",
      yieldFocus: true,
      run: () => actions.openSurface(actions.openCreateThread),
    });
  }
  commands.push(
    {
      id: "scheduled-tasks",
      label: zh ? "定时任务" : "Scheduled tasks",
      description: zh ? "查看和管理定时任务" : "View and manage scheduled tasks",
      keywords: ["scheduled", "tasks", "schedule", "cron", "timer", "automation", "定时", "任务", "计划"],
      yieldFocus: true,
      run: () => actions.openSurface(actions.openScheduledTasks),
    },
    {
      id: "needs-you-inbox",
      label: zh ? "待你处理" : "Needs you",
      description: state.inboxCount > 0
        ? (zh ? `${state.inboxCount} 项待处理` : `${state.inboxCount} pending`)
        : (zh ? "当前没有待处理事项" : "Nothing waiting on you"),
      keywords: ["needs", "you", "inbox", "pending", "待处理", "待你", "收件箱", "处理"],
      yieldFocus: true,
      run: () => actions.openSurface(actions.openInbox),
    },
    {
      id: "plugins-panel",
      label: zh ? (state.pluginsOpen ? "关闭插件面板" : "插件与能力") : (state.pluginsOpen ? "Close plugins panel" : "Plugins"),
      description: zh ? "查看已安装插件与能力" : "View installed plugins and capabilities",
      keywords: ["plugins", "plugin", "capabilities", "extensions", "插件", "能力", "关闭插件"],
      // Opening the panel yields focus to it; closing it is an in-place
      // toggle from the user's perspective, so focus returns to the opener.
      ...(state.pluginsOpen ? {} : { yieldFocus: true }),
      run: () => state.pluginsOpen ? actions.togglePlugins() : actions.openSurface(actions.togglePlugins),
    },
    {
      id: "toggle-sidebar",
      label: state.isMobile
        ? (state.mobileSidebarOpen ? (zh ? "关闭侧边栏" : "Close sidebar") : (zh ? "打开侧边栏" : "Open sidebar"))
        : (state.sidebarCollapsed ? (zh ? "展开侧边栏" : "Show sidebar") : (zh ? "收起侧边栏" : "Hide sidebar")),
      description: zh ? "切换工作台侧边栏" : "Toggle the workbench sidebar",
      keywords: ["sidebar", "side", "panel", "toggle", "collapse", "expand", "侧边栏", "收起", "展开", "关闭", "打开"],
      shortcut: state.isApplePlatform ? "⌘B" : "Ctrl+B",
      run: () => actions.toggleSidebar(),
    },
    {
      id: "toggle-theme",
      label: state.dark ? (zh ? "切换为浅色主题" : "Switch to light theme") : (zh ? "切换为深色主题" : "Switch to dark theme"),
      description: zh ? "切换明暗外观" : "Toggle light or dark appearance",
      keywords: ["theme", "dark", "light", "appearance", "mode", "主题", "深色", "浅色", "外观"],
      run: () => actions.toggleTheme(),
    },
    {
      id: "toggle-locale",
      label: zh ? "Switch to English" : "切换为中文",
      description: zh ? "切换界面语言" : "Switch the interface language",
      keywords: ["language", "locale", "english", "chinese", "语言", "中文", "英文", "切换语言"],
      run: () => actions.toggleLocale(),
    },
    {
      id: "keyboard-shortcuts",
      label: zh ? "快捷键速查" : "Keyboard shortcuts",
      description: zh ? "查看全部键盘快捷键" : "See all keyboard shortcuts",
      shortcut: state.isApplePlatform ? "⌘/" : "Ctrl+/",
      keywords: ["keyboard", "shortcuts", "help", "快捷键", "帮助"],
      yieldFocus: true,
      run: () => actions.openSurface(actions.openShortcuts),
    },
  );
  return commands;
}
