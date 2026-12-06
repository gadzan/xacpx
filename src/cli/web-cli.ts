import { WebShellService } from "../web-shell/web-shell.js";
import { t } from "../i18n/index.js";

export interface WebCliDeps {
  print?: (line: string) => void;
  service?: WebShellService;
}

function usage(print: (line: string) => void): number {
  print(t().cli.webUsage);
  return 1;
}

export async function handleWebCli(args: string[], deps: WebCliDeps = {}): Promise<number> {
  const print = deps.print ?? console.log;
  const service = deps.service ?? new WebShellService();
  try {
    switch (args[0]) {
      case "status": {
        print(JSON.stringify(await service.status(), null, 2));
        return 0;
      }
      case "use": {
        const dir = args[1];
        if (!dir || args.length !== 2) return usage(print);
        print(JSON.stringify(await (dir === "builtin" ? service.reset() : service.activate(dir)), null, 2));
        return 0;
      }
      case "preview": {
        const dir = args[1];
        if (!dir || args.length !== 2) return usage(print);
        print(JSON.stringify(await service.preview(dir), null, 2));
        return 0;
      }
      case "reset": {
        if (args.length !== 1) return usage(print);
        print(JSON.stringify(await service.reset(), null, 2));
        return 0;
      }
      case "scaffold": {
        const name = args[1];
        if (!name) return usage(print);
        let template: "minimal" | "blank" = "minimal";
        let activate = false;
        let overwrite = false;
        const rest = args.slice(2);
        for (let i = 0; i < rest.length; i += 1) {
          const arg = rest[i]!;
          if (arg === "--activate") activate = true;
          else if (arg === "--overwrite") overwrite = true;
          else if (arg === "--template") {
            const value = rest[++i];
            if (value !== "minimal" && value !== "blank") return usage(print);
            template = value;
          } else if (arg.startsWith("--template=")) {
            const value = arg.slice("--template=".length);
            if (value !== "minimal" && value !== "blank") return usage(print);
            template = value;
          } else return usage(print);
        }
        const result = await service.scaffold({ name, template, activate, overwrite });
        print(JSON.stringify(result, null, 2));
        return 0;
      }
      default:
        return usage(print);
    }
  } catch (error) {
    print(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
