import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { Bot } from "lucide-vue-next";
import { agentIconSvg } from "../lib/agent-icons";
import { scopeSvgIds } from "../lib/svg-ids";
import AgentIcon from "../components/AgentIcon.vue";

const NEW_DRIVERS = ["antigravity", "pi", "mux", "fast-agent"] as const;

describe("agentIconSvg brand glyphs", () => {
  it.each(NEW_DRIVERS)("returns a brand SVG for %s", (driver) => {
    const svg = agentIconSvg(driver);
    expect(svg, driver).toBeTruthy();
    expect(svg!.trimStart(), driver).toMatch(/^<svg[\s>]/i);
    expect(svg!.trimEnd(), driver).toMatch(/<\/svg>\s*$/i);
    expect(svg!.length, driver).toBeGreaterThan(200);
  });

  it.each(NEW_DRIVERS)("tolerates casing and whitespace drift for %s", (driver) => {
    const plain = agentIconSvg(driver);
    expect(agentIconSvg(` ${driver.toUpperCase()} `)).toBe(plain);
    expect(agentIconSvg(driver[0]!.toUpperCase() + driver.slice(1))).toBe(plain);
  });

  it("returns null for unknown or empty drivers", () => {
    expect(agentIconSvg("not-a-real-agent")).toBeNull();
    expect(agentIconSvg("")).toBeNull();
    expect(agentIconSvg(undefined)).toBeNull();
    expect(agentIconSvg(null)).toBeNull();
    expect(agentIconSvg("   ")).toBeNull();
  });

  it("keeps every existing brand glyph registered", () => {
    for (const driver of ["codex", "claude", "gemini", "cursor", "omp", "kimi", "trae", "kiro", "opencode", "qwen"]) {
      expect(agentIconSvg(driver), driver).toBeTruthy();
    }
  });
});

describe("antigravity-color.svg integrity", () => {
  it("does not let stripBackgroundTile remove the <mask> path", () => {
    const svg = agentIconSvg("antigravity")!;
    const mask = svg.match(/<mask\b[^>]*>[\s\S]*?<\/mask>/i)?.[0];
    expect(mask).toBeTruthy();
    // The mask's own shape path is still there, intact, with its white ink.
    expect(mask!).toContain("<path");
    expect(mask!).toContain("d=");
    expect(mask!).toContain('fill="#fff"');
    expect(mask!).toContain("M21.751 22.607");
    expect(mask!).toMatch(/id="[^"]+"/);
    // The mask path must not have been consumed as a full-bleed background tile.
    expect(svg.match(/<path\b/gi)!.length).toBeGreaterThanOrEqual(12);
  });

  it("rewrites <mask> and every <filter> url(#…) reference, with matching ids", () => {
    const svg = agentIconSvg("antigravity")!;

    const ids = new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));
    expect(ids.size).toBeGreaterThan(0);

    const urlRefs = [...svg.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);
    expect(urlRefs.length).toBeGreaterThan(0);
    for (const ref of urlRefs) expect(ids.has(ref), `url(#${ref})`).toBe(true);

    // Specifically: the masked group references an existing <mask>, and every
    // inner filtered group references an existing <filter>.
    const maskId = svg.match(/<mask\b[^>]*\bid="([^"]+)"/i)?.[1];
    expect(maskId).toBeTruthy();
    expect(svg).toContain(`mask="url(#${maskId})"`);
    expect(ids.has(maskId!)).toBe(true);

    const filterIds = new Set([...svg.matchAll(/<filter\b[^>]*\bid="([^"]+)"/gi)].map((m) => m[1]!));
    expect(filterIds.size).toBeGreaterThan(0);
    const filterRefs = [...svg.matchAll(/\bfilter="url\(#([^)]+)\)"/gi)].map((m) => m[1]!);
    expect(filterRefs.length).toBeGreaterThan(0);
    for (const ref of filterRefs) expect(filterIds.has(ref), `filter url(#${ref})`).toBe(true);
  });

  it("scopeSvgIds isolates two mounts: no shared ids, references stay inside", () => {
    const raw = agentIconSvg("antigravity")!;

    const first = scopeSvgIds(raw, "a")!;
    const second = scopeSvgIds(raw, "b")!;

    const idsOf = (svg: string) => new Set([...svg.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));
    const firstIds = idsOf(first);
    const secondIds = idsOf(second);
    expect(firstIds.size).toBeGreaterThan(0);
    expect(secondIds.size).toBe(firstIds.size);
    for (const id of firstIds) expect(secondIds.has(id), id).toBe(false); // no id shared across instances

    for (const [svg, ids] of [[first, firstIds], [second, secondIds]] as const) {
      // Every url(#…) reference resolves inside this instance…
      for (const m of svg.matchAll(/url\(#([^)]+)\)/g)) expect(ids.has(m[1]!), `url(#${m[1]})`).toBe(true);
      // …and no original (unsuffixed) id or reference survives.
      const suffix = svg.includes('id="lobe-icons-antigravity-0-_R_0_-a"') ? "-a" : "-b";
      expect(svg).toContain(`id="lobe-icons-antigravity-0-_R_0_${suffix}"`);
      expect(svg).toContain(`mask="url(#lobe-icons-antigravity-0-_R_0_${suffix})"`);
      expect(svg).not.toContain('id="lobe-icons-antigravity-0-_R_0_"');
      expect(svg).not.toContain('url(#lobe-icons-antigravity-0-_R_0_)');
    }
  });

  it("mounts two AgentIcon instances with disjoint ids and intact references", async () => {
    const wrapper = mount({
      components: { AgentIcon },
      template: `<div><AgentIcon driver="antigravity" /><AgentIcon driver="antigravity" /></div>`,
    });
    await wrapper.vm.$nextTick();

    const html = wrapper.html();
    const icons = wrapper.findAllComponents(AgentIcon);
    expect(icons).toHaveLength(2);

    const perIcon = icons.map((icon) => {
      const ids = new Set([...icon.html().matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!));
      const refs = [...icon.html().matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);
      return { ids, refs };
    });
    expect(perIcon[0]!.ids.size).toBeGreaterThan(0);
    expect(perIcon[1]!.ids.size).toBe(perIcon[0]!.ids.size);
    for (const id of perIcon[0]!.ids) expect(perIcon[1]!.ids.has(id), id).toBe(false);
    for (const { ids, refs } of perIcon) for (const ref of refs) expect(ids.has(ref), ref).toBe(true);

    // Nothing rendered is a broken duplicate: no original ids left over.
    expect(html).not.toContain('id="lobe-icons-antigravity-0-_R_0_"');
  });
});

describe("AgentIcon rendering", () => {
  it.each([
    ["antigravity", "mask=\"url(#lobe-icons-antigravity"],
    ["pi", "fill=\"#0D9488\""],
    ["mux", "fill=\"#B86800\""],
    ["fast-agent", "fill=\"#E8590C\""],
  ] as const)("renders a brand SVG, not the generic Bot fallback, for %s", (driver, marker) => {
    const wrapper = mount(AgentIcon, { props: { driver, size: 16 } });
    const html = wrapper.html();

    expect(wrapper.find("[data-test='agent-icon']").exists()).toBe(true);
    expect(html, driver).toContain("<svg");
    expect(html, driver).toContain(marker);
    expect(wrapper.findComponent(Bot).exists(), driver).toBe(false);
  });

  it("renders brand marks regardless of driver casing or padding", () => {
    const wrapper = mount(AgentIcon, { props: { driver: " Fast-Agent ", size: 24 } });
    expect(wrapper.html()).toContain("fill=\"#E8590C\"");
    expect(wrapper.findComponent(Bot).exists()).toBe(false);
  });

  it("falls back to a generic Bot for unknown drivers", () => {
    const wrapper = mount(AgentIcon, { props: { driver: "definitely-not-an-agent", size: 16 } });
    expect(wrapper.findComponent(Bot).exists()).toBe(true);
  });
});
