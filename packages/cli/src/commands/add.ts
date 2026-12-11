import { Command } from "commander";
import { spawnSync } from "child_process";

const COMPONENT_NAME_RE = /^[a-z0-9][a-z0-9-]*$/i;

function getPackageManagerRunner(): { cmd: string; args: string[] } {
  const userAgent = process.env.npm_config_user_agent || "";

  if (userAgent.startsWith("bun")) {
    return { cmd: "bunx", args: [] };
  } else if (userAgent.startsWith("pnpm")) {
    return { cmd: "pnpm", args: ["dlx"] };
  } else if (userAgent.startsWith("yarn")) {
    return { cmd: "yarn", args: ["dlx"] };
  } else {
    return { cmd: "npx", args: [] };
  }
}

export const addCommand = new Command()
  .name("add")
  .description("Add a billing component to your project")
  .summary("Install and configure billing components")
  .argument("<component>", "Name of the component to add")
  .action(async (component: string) => {
    const trimmed = component?.trim();
    if (!trimmed) {
      console.error("Component name is required");
      console.error("Usage: billingsdk add <component>");
      process.exit(1);
    }

    if (!COMPONENT_NAME_RE.test(trimmed)) {
      console.error(
        `Invalid component name "${component}". Component names may only contain letters, numbers, and hyphens.`,
      );
      process.exit(1);
    }

    const templateRegistry = `@billingsdk/${trimmed}`;
    const { cmd, args } = getPackageManagerRunner();
    const res = spawnSync(
      cmd,
      [...args, "shadcn@latest", "add", templateRegistry],
      {
        stdio: "inherit",
        shell: process.platform === "win32",
      },
    );

    if (res.error) {
      console.error(`Failed to add component "${trimmed}":`, res.error.message);
      process.exit(1);
    }
    if (typeof res.status === "number" && res.status !== 0) {
      process.exit(res.status);
    }
  });
