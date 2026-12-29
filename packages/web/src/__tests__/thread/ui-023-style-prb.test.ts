import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * UI-023 PR-B (UI-017 §3 B1–B5, UI-018 B-01..B-12): components de-blued onto
 * the PR-A ink tokens. Computed colours/geometry are re-pinned in the
 * dual-project E2E; here we pin the source contracts that keep the blue
 * fills, washes and gradients from coming back.
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const src = (rel: string) => readFileSync(join(HERE, "../..", rel), "utf8");

describe("UI-023 B1: tab strips on the shallow track", () => {
  it("CenterTabStrip: surface-2 track, raised/selected capsule, zero shadow, ink focus", () => {
    const s = src("components/CenterTabStrip.vue");
    const scroller = s.match(/\.center-tab-scroller \{([^}]*)\}/)?.[1] ?? "";
    expect(scroller).toContain("background: var(--seg-track-bg);");
    expect(scroller).toContain("border-radius: 8px;");
    const active = s.match(/\.center-tab\.active \{([^}]*)\}/)?.[1] ?? "";
    expect(active).toContain("background: var(--seg-pill-bg);");
    expect(active).toContain("border-color: rgb(var(--c-border));");
    expect(active).toContain("box-shadow: none;");
    // UI-039: the dark capsule resolves through the same seg token (no bevel).
    expect(active).not.toContain("var(--bevel-pill)");
    expect(s).toContain("outline: 2px solid var(--focus);");
    expect(s).not.toContain("var(--shadow-select)");
    expect(s).not.toContain("color-mix(in srgb, var(--accent)");
  });

  it("right-sidebar TabBar/AddTab/Shell: ink focus rings, no accent fills", () => {
    const tabBar = src("thread/right-sidebar/TabBar.vue");
    const active = tabBar.match(/\.rsb-tab\.is-active \{([^}]*)\}/)?.[1] ?? "";
    expect(active).toContain("background: var(--raised);");
    expect(active).toContain("box-shadow: none;");
    expect(tabBar).toMatch(/\.dark \.rsb-tab\.is-active \{[^}]*background: var\(--selected\);/);
    for (const file of ["thread/right-sidebar/TabBar.vue", "thread/right-sidebar/AddTabDropdown.vue", "thread/right-sidebar/RightSidebarShell.vue"]) {
      const s = src(file);
      expect(s, file).not.toContain("var(--accent)");
      expect(s, file).not.toContain("--c-accent-text");
    }
    expect(tabBar).toMatch(/\.rsb-tabbar \{[^}]*height: 36px;/);
  });
});

describe("UI-023 B2/B4: composer and primitives", () => {
  it("composer desktop: 12px warm border, soft 1px focus (UI-029), no glass shadow; mobile pill untouched", () => {
    const s = src("components/ThreadComposer.vue");
    expect(s).not.toContain("shadow-glass-composer");
    expect(s).not.toContain("focus-within:ring-1");
    const desktop = s.match(/@media \(min-width: 1024px\) \{\s*\.thread-composer-surface \{[^}]*min-height: 5\.375rem;([^}]*)\}/)?.[1] ?? "";
    expect(desktop).toContain("border-radius: 12px;");
    expect(desktop).toContain("border-color: rgb(var(--c-border));");
    expect(s).toMatch(/\.thread-composer-surface:focus-within \{[^}]*border-color: rgb\(24 24 27 \/ 0\.28\);[^}]*box-shadow: none;/);
    expect(s).toMatch(/\.dark \.thread-composer-surface:focus-within \{[^}]*border-color: rgb\(255 255 255 \/ 0\.26\);/);
    expect(s).not.toContain("box-shadow: 0 0 0 2px var(--focus)");
    // C-3: the mobile resting pill rules stay byte-identical in intent.
    expect(s).toContain(".thread-composer-surface {\n    border-radius: 30px;");
    expect(s).toContain(".thread-composer-surface.is-mobile-resting {");
    expect(s).toContain("min-height: 3.375rem;");
    const send = s.match(/\.thread-composer-send\.can-send \{([^}]*)\}/)?.[1] ?? "";
    expect(send).toContain("background: var(--accent);");
    expect(send).toContain("color: var(--on-accent);");
    const idle = s.match(/\.thread-composer-send \{([^}]*)opacity: 0\.4;([^}]*)\}/)?.[2] ?? "";
    expect(idle).toContain("background: var(--surface-2);");
  });

  it("UiButton/UiSwitch/Login/Invite: flat ink primary, no sheen gradient, --focus ring", () => {
    for (const file of ["components/UiButton.vue", "views/LoginView.vue", "views/InviteView.vue"]) {
      const s = src(file);
      expect(s, file).not.toContain("linear-gradient(180deg,rgba(255,255,255,0.16)");
      expect(s, file).not.toMatch(/shadow-btn(?!-raised)/);
    }
    expect(src("components/UiButton.vue")).toContain("rgb(var(--c-focus))");
    expect(src("components/UiSwitch.vue")).toContain("rgb(var(--c-focus))");
  });

  it("SelectMenu: ink focus ring and check, placement logic untouched", () => {
    const s = src("components/SelectMenu.vue");
    expect(s).toContain("ring-[rgb(var(--c-focus))]/40");
    expect(s).not.toContain("text-accent-text");
    expect(s).toContain("computeDropdownHorizontalPlacement");
    expect(s).toContain("max-h-80");
  });
});

describe("UI-023 B3/B4: settings and dialogs", () => {
  it("SettingsView: stone nav capsule, on-accent badge text, warm zero-shadow cards", () => {
    const s = src("views/SettingsView.vue");
    expect(s).toContain(".settings-nav-item.is-active { background: var(--selected); color: var(--fg);");
    expect(s).toContain("color: rgb(var(--c-on-accent))");
    expect(s).not.toContain("color: #fff");
    const card = s.match(/\.settings-card \{([^}]*)\}/)?.[1] ?? "";
    expect(card).toContain("border: 1px solid rgb(var(--c-border));");
    expect(card).toContain("box-shadow: none;");
    // UI-004 pins live in their own component and stay structured as before.
    const auto = src("components/settings/AutoReviewSettingsSection.vue");
    expect(auto).toContain("align-self: flex-start");
    expect(auto).toContain("var(--focus)");
  });

  it("Manage/ThreadDialog/FAB: selected states on stone+ink, focus rings on --focus, panel shadow kept", () => {
    const manage = src("components/ManageInstanceDialog.vue");
    expect(manage).toContain("box-shadow: var(--shadow-dialog);");
    expect(manage).toContain("var(--focus)");
    // The flat primary fill legitimately uses the ink accent token; what must
    // stay gone is the blue wash on the avatar and accent focus rings.
    expect(manage).toContain("background: var(--accent);");
    expect(manage).not.toContain("color-mix(in srgb, var(--accent)");
    const dialog = src("thread/ThreadDialog.vue");
    expect(dialog).toContain("background: var(--selected);");
    expect(dialog).not.toContain("var(--accent-soft)");
    expect(dialog).toContain("color: var(--on-accent);");
    expect(dialog).not.toContain("var(--on-accent, white)");
    const shell = src("thread/WorkbenchShell.vue");
    const fab = shell.match(/\.mobile-new-fab \{([^}]*)\}/)?.[1] ?? "";
    expect(fab).toContain("background: var(--accent);");
    expect(fab).toContain("color: var(--on-accent);");
    expect(shell).toContain(".mobile-new-fab:focus-visible { outline: 2px solid var(--focus);");
  });
});

describe("UI-023 B5: charts follow the ink accent, series hues kept", () => {
  it("keeps the low-saturation series colours and the accent-driven heat scale", () => {
    const usage = src("settings/UsageDashboardSection.vue");
    expect(usage).toContain(".seg-cache { background: #7c8db0; }");
    expect(usage).toContain(".seg-thinking { background: #b08d7c; }");
    expect(usage).toContain("background: var(--accent)");
    const topo = src("settings/AgentNetTopology.vue");
    expect(topo).toContain("stroke: var(--accent)");
  });

  it("ui-019 B-2 gear assertion polls past the drawer slide", () => {
    const spec = readFileSync(join(HERE, "../../../e2e/ui-019-style-pra.spec.ts"), "utf8");
    expect(spec).toContain("expect.poll");
    expect(spec).toContain("sidebar-settings");
  });
});
