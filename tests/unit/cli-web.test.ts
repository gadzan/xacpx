import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";

import { handleWebCli } from "../../src/cli/web-cli.js";
import { WebShellService } from "../../src/web-shell/web-shell.js";

function cleanup(path: string) { for (let i = 0; i < 40; i++) { try { rmSync(path, { recursive: true, force: true }); return; } catch { Bun.sleepSync(25); } } }

test("xacpx web CLI manages status, use, preview, reset and scaffold offline", async () => {
  const root = mkdtempSync(join(tmpdir(), "xacpx-web-cli-"));
  const shell = join(root, "external");
  mkdirSync(shell, { recursive: true });
  writeFileSync(join(shell, "index.html"), "<h1>external</h1>");
  const service = new WebShellService({ stateDir: root });
  const lines: string[] = [];
  const run = (args: string[]) => handleWebCli(args, { service, print: (line) => lines.push(line) });
  const last = () => JSON.parse(lines.at(-1)!) as Record<string, unknown>;
  try {
    expect(await run(["status"])).toBe(0);
    expect(last()).toMatchObject({ mode: "builtin", activeDir: null });
    expect(await run(["use", shell])).toBe(0);
    expect(last()).toMatchObject({ mode: "custom", activeDir: shell });
    expect(await run(["preview", shell])).toBe(0);
    expect(last()).toMatchObject({ previewDir: shell });
    expect(await run(["scaffold", "cli-demo", "--template", "blank"])).toBe(0);
    expect(last()).toMatchObject({ dir: join(root, "web", "cli-demo"), files: ["index.html"] });
    expect(readFileSync(join(root, "web", "cli-demo", "index.html"), "utf8")).toContain("Replace this app");
    expect(await run(["scaffold", "cli-active", "--activate"])).toBe(0);
    expect(last()).toMatchObject({ status: { mode: "custom", activeDir: join(root, "web", "cli-active") } });
    expect(await run(["use", "builtin"])).toBe(0);
    expect(last()).toMatchObject({ mode: "builtin", activeDir: null, previewDir: null });
    expect(await run(["reset"])).toBe(0);
    expect(last()).toMatchObject({ mode: "builtin" });
    expect(await run(["scaffold", "../escape"])).toBe(1);
  } finally { cleanup(root); }
});
