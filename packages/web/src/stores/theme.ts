import { defineStore } from "pinia";
import { computed, ref } from "vue";

export type ThemeMode = "dark" | "light";
export type ThemePreference = "system" | "dark" | "light";
const KEY = "relay-theme";
/** Browser-chrome colour per theme; mirrors --c-bg and the theme-color metas in index.html. */
export const THEME_COLOR: Record<ThemeMode, string> = { light: "#FAFAFB", dark: "#0E0F12" };

function detectSystemMode(): ThemeMode {
  return window.matchMedia?.("(prefers-color-scheme: light)")?.matches ? "light" : "dark";
}

function initialPreference(): ThemePreference {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "dark" || saved === "light" || saved === "system") return saved;
  } catch { /* blocked storage */ }
  return "system";
}

export const useThemeStore = defineStore("theme", () => {
  const preference = ref<ThemePreference>(initialPreference());
  const systemMode = ref<ThemeMode>(detectSystemMode());
  const mode = computed<ThemeMode>(() => (preference.value === "system" ? systemMode.value : preference.value));

  function apply() {
    document.documentElement.classList.toggle("dark", mode.value === "dark");
    document.documentElement.style.colorScheme = mode.value;
    // index.html ships one theme-color per prefers-color-scheme; the resolved
    // preference must win over the OS, so point every tag at the resolved theme.
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", THEME_COLOR[mode.value]));
  }

  function set(next: ThemePreference) {
    preference.value = next;
    try { localStorage.setItem(KEY, next); } catch { /* blocked storage */ }
    if (next === "system") systemMode.value = detectSystemMode();
    apply();
  }

  function toggle() { set(mode.value === "dark" ? "light" : "dark"); }

  const query = window.matchMedia?.("(prefers-color-scheme: light)") ?? null;
  const onSystemChange = (event?: { matches?: boolean }) => {
    systemMode.value = typeof event?.matches === "boolean" ? (event.matches ? "light" : "dark") : detectSystemMode();
    if (preference.value === "system") apply();
  };
  if (query) {
    if (typeof query.addEventListener === "function") query.addEventListener("change", onSystemChange);
    else if (typeof query.addListener === "function") query.addListener(onSystemChange);
  }

  apply();
  return { preference, systemMode, mode, set, toggle, apply };
});
