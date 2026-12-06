import { afterEach, describe, expect, it } from "vitest";
import { applyHostMetadata } from "../../thread/host-metadata";

function descriptionMeta(): HTMLMetaElement {
  let meta = document.querySelector<HTMLMetaElement>('meta[name="description"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "description";
    document.head.append(meta);
  }
  return meta;
}

afterEach(() => {
  document.title = "";
  document.querySelector('meta[name="description"]')?.remove();
});

describe("applyHostMetadata", () => {
  it("uses workbench metadata for a local host", () => {
    const meta = descriptionMeta();
    applyHostMetadata("local");
    expect(document.title).toBe("XACPX Workbench");
    expect(meta.content).toContain("Local-first AI coding workbench");
  });

  it("keeps the Relay title for a Relay host", () => {
    const meta = descriptionMeta();
    applyHostMetadata("relay");
    expect(document.title).toBe("XACPX HUB");
    expect(meta.content).toContain("Self-hosted relay dashboard");
  });
});
