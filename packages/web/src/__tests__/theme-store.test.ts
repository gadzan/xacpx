import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { THEME_COLOR, useThemeStore, type ThemePreference } from "../stores/theme";

type ChangeListener = (event: { matches: boolean }) => void;

interface MediaHarness {
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  addListener: ReturnType<typeof vi.fn>;
  emit(matches: boolean): void;
  restore(): void;
}

let restores: Array<() => void> = [];

function installMatchMedia(initialMatches: boolean, options: { legacy?: boolean } = {}): MediaHarness {
  const original = window.matchMedia;
  let matches = initialMatches;
  const listeners = new Set<ChangeListener>();
  const addEventListener = vi.fn((type: string, listener: ChangeListener) => {
    if (type === "change") listeners.add(listener);
  });
  const removeEventListener = vi.fn((type: string, listener: ChangeListener) => {
    if (type === "change") listeners.delete(listener);
  });
  const addListener = vi.fn((listener: ChangeListener) => listeners.add(listener));
  const removeListener = vi.fn((listener: ChangeListener) => listeners.delete(listener));
  const mql = options.legacy
    ? {
        get matches() { return matches; },
        media: "(prefers-color-scheme: light)",
        addListener,
        removeListener,
      }
    : {
        get matches() { return matches; },
        media: "(prefers-color-scheme: light)",
        addEventListener,
        removeEventListener,
        addListener,
        removeListener,
      };
  window.matchMedia = vi.fn(() => mql as unknown as MediaQueryList) as unknown as typeof window.matchMedia;
  const restore = () => { window.matchMedia = original; };
  restores.push(restore);
  return {
    addEventListener,
    removeEventListener,
    addListener,
    emit(next) {
      matches = next;
      for (const listener of [...listeners]) listener({ matches: next });
    },
    restore,
  };
}

function themeColorContents(): string[] {
  return Array.from(document.querySelectorAll('meta[name="theme-color"]')).map((meta) => meta.getAttribute("content") ?? "");
}

beforeEach(() => {
  localStorage.removeItem("relay-theme");
  document.documentElement.className = "";
  document.documentElement.style.colorScheme = "";
  document.head.innerHTML = [
    '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#FAFAFB" />',
    '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0E0F12" />',
  ].join("");
});

afterEach(() => {
  for (const restore of restores.reverse()) restore();
  restores = [];
  localStorage.removeItem("relay-theme");
  vi.restoreAllMocks();
});

describe("theme store", () => {
  it("defaults to system and resolves the mode from matchMedia", () => {
    installMatchMedia(true);
    setActivePinia(createPinia());
    const theme = useThemeStore();
    expect(theme.preference).toBe("system");
    expect(theme.systemMode).toBe("light");
    expect(theme.mode).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(themeColorContents()).toEqual(["#FAFAFB", "#FAFAFB"]);
    expect(THEME_COLOR).toEqual({ light: "#FAFAFB", dark: "#0E0F12" });

    installMatchMedia(false);
    setActivePinia(createPinia());
    const dark = useThemeStore();
    expect(dark.preference).toBe("system");
    expect(dark.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(themeColorContents()).toEqual(["#0E0F12", "#0E0F12"]);
  });

  it("treats 'system' as system and illegal/missing values as system, while honoring explicit modes", () => {
    installMatchMedia(false);
    localStorage.setItem("relay-theme", "system");
    setActivePinia(createPinia());
    expect(useThemeStore().preference).toBe("system");

    installMatchMedia(false);
    localStorage.setItem("relay-theme", "blue");
    setActivePinia(createPinia());
    expect(useThemeStore().preference).toBe("system");

    installMatchMedia(true);
    localStorage.setItem("relay-theme", "dark");
    setActivePinia(createPinia());
    const explicitDark = useThemeStore();
    expect(explicitDark.preference).toBe("dark");
    expect(explicitDark.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    installMatchMedia(false);
    localStorage.setItem("relay-theme", "light");
    setActivePinia(createPinia());
    const explicitLight = useThemeStore();
    expect(explicitLight.preference).toBe("light");
    expect(explicitLight.mode).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("reacts to system color-scheme changes live while following the system", () => {
    const media = installMatchMedia(false);
    setActivePinia(createPinia());
    const theme = useThemeStore();
    expect(theme.preference).toBe("system");
    expect(theme.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(themeColorContents()).toEqual(["#0E0F12", "#0E0F12"]);

    media.emit(true);
    expect(theme.systemMode).toBe("light");
    expect(theme.mode).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(themeColorContents()).toEqual(["#FAFAFB", "#FAFAFB"]);

    media.emit(false);
    expect(theme.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(themeColorContents()).toEqual(["#0E0F12", "#0E0F12"]);
  });

  it("does not let system changes override an explicit dark or light choice", () => {
    const media = installMatchMedia(false);
    setActivePinia(createPinia());
    const theme = useThemeStore();

    theme.set("dark");
    expect(theme.preference).toBe("dark");
    expect(localStorage.getItem("relay-theme")).toBe("dark");
    media.emit(true);
    expect(theme.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    theme.set("light");
    expect(theme.preference).toBe("light");
    expect(localStorage.getItem("relay-theme")).toBe("light");
    media.emit(false);
    expect(theme.mode).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
  });

  it("switching back to system aligns immediately and resumes live following", () => {
    const media = installMatchMedia(true);
    localStorage.setItem("relay-theme", "dark");
    setActivePinia(createPinia());
    const theme = useThemeStore();
    expect(theme.mode).toBe("dark");

    theme.set("system");
    expect(theme.preference).toBe("system");
    expect(localStorage.getItem("relay-theme")).toBe("system");
    expect(theme.mode).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(themeColorContents()).toEqual(["#FAFAFB", "#FAFAFB"]);

    media.emit(false);
    expect(theme.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("toggle flips the resolved mode into an explicit persisted preference", () => {
    installMatchMedia(true);
    setActivePinia(createPinia());
    const theme = useThemeStore();
    expect(theme.mode).toBe("light");
    theme.toggle();
    expect(theme.preference).toBe("dark");
    expect(theme.mode).toBe("dark");
    expect(localStorage.getItem("relay-theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    theme.toggle();
    expect(theme.preference).toBe("light");
    expect(localStorage.getItem("relay-theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("falls back to the legacy addListener API and registers only one listener", () => {
    const media = installMatchMedia(true, { legacy: true });
    setActivePinia(createPinia());
    const first = useThemeStore();
    const second = useThemeStore();
    expect(first).toBe(second);
    expect(media.addListener).toHaveBeenCalledTimes(1);
    expect(media.addEventListener).not.toHaveBeenCalled();

    media.emit(false);
    expect(first.mode).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("accepts every ThemePreference value through set()", () => {
    installMatchMedia(true);
    setActivePinia(createPinia());
    const theme = useThemeStore();
    const values: ThemePreference[] = ["dark", "light", "system"];
    for (const value of values) {
      theme.set(value);
      expect(theme.preference).toBe(value);
      expect(localStorage.getItem("relay-theme")).toBe(value);
    }
  });
});
