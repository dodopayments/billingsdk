import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import type { Result } from "../types/registry.js";
import type {
  SupportedFramework,
  SupportedProvider,
} from "../config/matrix.js";
import { transportNameFor } from "../config/matrix.js";
import { confirm, isCancel, log, spinner } from "@clack/prompts";
import { spawnSync } from "child_process";

export class SetupCancelledError extends Error {
  constructor(message = "Setup cancelled by user") {
    super(message);
    this.name = "SetupCancelledError";
  }
}

type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const PACKAGE_SPEC_RE =
  /^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(@[a-z0-9-._~^]+)?$/i;

type AddFilesOptions = {
  registryBase?: string;
  cwd?: string;
  installDeps?: boolean;
  nonInteractive?: boolean;
  forceOverwrite?: boolean;
  dryRun?: boolean;
  verbose?: boolean;
  packageManager?: PackageManager | undefined;
  onConflict?: "prompt" | "overwrite" | "error";
};

function resolvePackageManagerRunner(override?: PackageManager): {
  cmd: string;
  args: string[];
} {
  const pm =
    override ??
    (() => {
      const ua = process.env.npm_config_user_agent || "";
      if (ua.startsWith("bun")) return "bun";
      if (ua.startsWith("pnpm")) return "pnpm";
      if (ua.startsWith("yarn")) return "yarn";
      return "npm";
    })();

  if (pm === "bun") return { cmd: "bun", args: ["add"] };
  if (pm === "pnpm") return { cmd: "pnpm", args: ["add"] };
  if (pm === "yarn") return { cmd: "yarn", args: ["add"] };
  return { cmd: "npm", args: ["install"] };
}

function validateDependencies(deps: unknown, label: string): string[] {
  if (!Array.isArray(deps)) {
    throw new Error(`Invalid transport format: ${label} must be an array`);
  }
  const validated: string[] = [];
  for (const dep of deps) {
    if (typeof dep !== "string" || !PACKAGE_SPEC_RE.test(dep)) {
      throw new Error(
        `Refusing to install invalid package specifier: '${String(dep)}'`,
      );
    }
    validated.push(dep);
  }
  return validated;
}

function installPackages(
  deps: string[],
  dev: boolean,
  cwd: string,
  options: AddFilesOptions,
) {
  if (!deps.length) return;
  const label = dev ? "devDependencies" : "dependencies";
  if (options.dryRun) {
    console.log(`[dry-run] install${dev ? " -D" : ""} ${deps.join(" ")}`);
    return;
  }
  const { cmd, args: baseArgs } = resolvePackageManagerRunner(
    options.packageManager,
  );
  const args = [...baseArgs, ...(dev ? ["-D"] : []), ...deps];
  log.step(`Installing ${label}: ${deps.join(", ")}`);
  if (options.verbose) {
    console.log(`Installing with: ${cmd} ${args.join(" ")}`);
  }
  const res = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    cwd,
  });
  if (res.error || (typeof res.status === "number" && res.status !== 0)) {
    throw res.error || new Error(`Installer exited with status ${res.status}`);
  }
}

export const addFiles = async (
  framework: SupportedFramework,
  provider: SupportedProvider,
  options: AddFilesOptions = {},
) => {
  const base =
    options.registryBase ||
    process.env.BILLINGSDK_REGISTRY_BASE ||
    "https://billingsdk.com/tr";
  const name = transportNameFor(framework, provider);
  const url = `${base.replace(/\/$/, "")}/${name}.json`;

  if (options.verbose) {
    console.log(`Using registry: ${url}`);
  }

  let result: Result;
  const u = new URL(url);
  if (u.protocol === "file:") {
    const filePath = fileURLToPath(u);
    if (!fs.existsSync(filePath)) {
      throw new Error(
        `Transport not found at ${filePath}. Did you build templates?`,
      );
    }
    const json = fs.readFileSync(filePath, "utf-8");
    result = JSON.parse(json) as Result;
  } else {
    const fetchSpinner = !options.verbose ? spinner() : null;
    fetchSpinner?.start(`Fetching ${name} template...`);
    const controller = new AbortController();
    const timeoutMs = 15000;
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(u, { signal: controller.signal } as any);
      if (!res.ok) {
        throw new Error(
          `Failed to fetch transport from ${u.toString()} (status ${res.status}).`,
        );
      }
      // enforce max size ~5MB
      const reader = (res as any).body?.getReader?.();
      if (reader) {
        const chunks: Uint8Array[] = [];
        let total = 0;
        const MAX = 5 * 1024 * 1024;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            total += value.byteLength;
            if (total > MAX) {
              throw new Error("Transport JSON too large");
            }
            chunks.push(value);
          }
        }
        const buf = Buffer.concat(chunks);
        result = JSON.parse(buf.toString("utf-8")) as Result;
      } else {
        const text = await (res as any).text();
        if (text.length > 5 * 1024 * 1024)
          throw new Error("Transport JSON too large");
        result = JSON.parse(text) as Result;
      }
      fetchSpinner?.stop(`Fetched ${name} template`);
    } catch (error) {
      fetchSpinner?.stop(`Failed to fetch ${name} template`);
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  // Minimal schema validation
  if (
    !result ||
    typeof result !== "object" ||
    !Array.isArray((result as any).files)
  ) {
    throw new Error("Invalid transport format: missing files array");
  }

  const cwd = options.cwd || process.cwd();
  const frameworksAlwaysUsingSrc = ["nestjs", "express", "fastify", "hono"];
  const hasSrcDir =
    fs.existsSync(path.join(cwd, "src")) &&
    !(framework === "nextjs" && fs.existsSync(path.join(cwd, "app")));
  const shouldUseSrc =
    frameworksAlwaysUsingSrc.includes(framework) || hasSrcDir;
  const addToPath = shouldUseSrc ? "src" : "";
  if (options.verbose) {
    console.log(`Placing files under: ${addToPath || "."}`);
  }

  const failures: string[] = [];
  for (const file of result.files) {
    if (
      path.isAbsolute(file.target) ||
      /(^|[\\/])\.\.([\\/]|$)/.test(file.target)
    ) {
      throw new Error(
        `Refusing to write outside project: invalid target '${file.target}'`,
      );
    }
    const fileName = path.basename(file.target);
    const targetSegments = file.target.split(/[\\/]/).filter(Boolean);
    // Keep root-level config files at the root
    const isRootLevelConfig =
      fileName.startsWith(".env") ||
      fileName === "tsconfig.json" ||
      fileName === "package.json";
    const combined = isRootLevelConfig
      ? path.join(...targetSegments)
      : path.join(addToPath, ...targetSegments);
    const resolved = path.resolve(cwd, combined);
    const resolvedCwd = path.resolve(cwd);
    if (
      !resolved.startsWith(resolvedCwd + path.sep) &&
      resolved !== resolvedCwd
    ) {
      throw new Error(`Resolved path escapes project directory: '${resolved}'`);
    }
    const dirPath = path.dirname(resolved);
    const relativePath =
      path.relative(cwd, resolved) || path.basename(resolved);

    if (options.dryRun) {
      console.log(`[dry-run] mkdir ${path.relative(cwd, dirPath) || "."}`);
      console.log(`[dry-run] write ${relativePath}`);
      continue;
    }

    fs.mkdirSync(dirPath, { recursive: true });
    // Symlink escape hardening (directory and target file, including dangling symlinks)
    const realCwd = fs.realpathSync.native(cwd);
    const realDir = fs.realpathSync.native(dirPath);
    if (!realDir.startsWith(realCwd + path.sep) && realDir !== realCwd) {
      throw new Error(
        `Resolved real path escapes project directory: '${realDir}'`,
      );
    }

    let targetLstat: fs.Stats | null = null;
    try {
      targetLstat = fs.lstatSync(resolved);
    } catch {
      targetLstat = null;
    }

    if (targetLstat?.isSymbolicLink()) {
      const linkTarget = fs.readlinkSync(resolved);
      const resolvedLink = path.resolve(realDir, linkTarget);
      let realTarget = resolvedLink;
      if (fs.existsSync(resolved)) {
        realTarget = fs.realpathSync.native(resolved);
      } else if (fs.existsSync(path.dirname(resolvedLink))) {
        realTarget = path.join(
          fs.realpathSync.native(path.dirname(resolvedLink)),
          path.basename(resolvedLink),
        );
      }
      if (
        !realTarget.startsWith(realCwd + path.sep) &&
        realTarget !== realCwd
      ) {
        throw new Error(
          `Refusing to write through symlink escaping project directory: '${relativePath}'`,
        );
      }
    }

    if (targetLstat) {
      const mode =
        options.onConflict ??
        (options.forceOverwrite
          ? "overwrite"
          : options.nonInteractive
            ? "error"
            : "prompt");
      if (mode === "error") {
        throw new Error(`Conflict: ${relativePath} exists`);
      } else if (mode === "prompt") {
        const overwrite = await confirm({
          message: `File ${relativePath} already exists. Do you want to overwrite it?`,
        });
        if (isCancel(overwrite)) {
          throw new SetupCancelledError(
            "Setup cancelled by user during overwrite prompt",
          );
        }
        if (overwrite !== true) {
          continue;
        }
      }
    }

    try {
      fs.writeFileSync(resolved, file.content);
      if (options.verbose) {
        console.log(`wrote ${relativePath}`);
      }
    } catch (error) {
      failures.push(relativePath);
      console.error(`Failed to add file ${relativePath}:`, error);
    }
  }
  if (failures.length) {
    throw new Error(
      `Aborting: failed to add ${failures.length} file(s): ${failures.join(", ")}`,
    );
  }
  if (options.installDeps !== false) {
    const deps = result.dependencies
      ? validateDependencies(result.dependencies, "dependencies")
      : [];
    const devDeps = result.devDependencies
      ? validateDependencies(result.devDependencies, "devDependencies")
      : [];
    installPackages(deps, false, cwd, options);
    installPackages(devDeps, true, cwd, options);
  }
};
