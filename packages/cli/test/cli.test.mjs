import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliDir = path.resolve(__dirname, "..");
const cliBin = path.join(cliDir, "dist", "index.js");
const cliPkg = JSON.parse(
  fs.readFileSync(path.join(cliDir, "package.json"), "utf-8"),
);

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [cliBin, ...args], {
    encoding: "utf-8",
    env: { ...process.env, ...env },
  });
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeTransport(dir, name, payload) {
  fs.writeFileSync(
    path.join(dir, `${name}.json`),
    JSON.stringify(payload, null, 2),
    "utf-8",
  );
}

test("--version matches package.json without banner", () => {
  const res = runCli(["--version"]);
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), cliPkg.version);
});

test("--help prints usage without banner", () => {
  const res = runCli(["--help"]);
  assert.equal(res.status, 0);
  assert.match(res.stdout, /^Usage: billingsdk/);
});

test("add rejects invalid component names and blocks shell injection", () => {
  const marker = path.join(os.tmpdir(), `billingsdk-inj-${Date.now()}`);
  for (const bad of [
    `banner; touch ${marker}`,
    "$(whoami)",
    "../secret",
    "pricing table",
  ]) {
    const res = runCli(["add", bad]);
    assert.notEqual(res.status, 0, `expected non-zero for ${bad}`);
    assert.match(res.stderr, /Invalid component name/);
  }
  assert.equal(fs.existsSync(marker), false);
});

test("init rejects invalid --framework, --provider, and --package-manager flags", () => {
  const badFw = runCli([
    "init",
    "--framework",
    "django",
    "--provider",
    "stripe",
    "--yes",
  ]);
  assert.notEqual(badFw.status, 0);
  assert.match(badFw.stdout + badFw.stderr, /Unsupported framework/);

  const badProvider = runCli([
    "init",
    "--framework",
    "express",
    "--provider",
    "paypal",
    "--yes",
  ]);
  assert.notEqual(badProvider.status, 0);
  assert.match(badProvider.stdout + badProvider.stderr, /Unsupported provider/);

  const badPm = runCli([
    "init",
    "--framework",
    "express",
    "--provider",
    "stripe",
    "--package-manager",
    "cargo",
    "--yes",
  ]);
  assert.notEqual(badPm.status, 0);
  assert.match(badPm.stdout + badPm.stderr, /Unsupported package manager/);
});

test("detects nestjs over express using --cwd", () => {
  const dir = makeTempDir("billingsdk-nest-");
  const trDir = makeTempDir("billingsdk-tr-");
  try {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        dependencies: {
          express: "^5.0.0",
          "@nestjs/core": "^11.0.0",
        },
      }),
    );
    writeTransport(trDir, "nestjs-dodopayments", {
      name: "nestjs-dodopayments",
      description: "test",
      framework: "nestjs",
      files: [
        {
          target: "lib/dodopayments.ts",
          type: "template",
          content: "export {};\n",
        },
      ],
      dependencies: ["dodopayments"],
      devDependencies: ["@nestjs/cli", "typescript"],
    });

    const res = runCli([
      "init",
      "--framework",
      "nestjs",
      "--provider",
      "dodopayments",
      "--yes",
      "--dry-run",
      "--verbose",
      "--cwd",
      dir,
      "--registry-base",
      pathToFileURL(trDir).href,
    ]);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Detected framework: nestjs/);
    assert.match(res.stdout, /\[dry-run\] install dodopayments/);
    assert.match(res.stdout, /\[dry-run\] install -D @nestjs\/cli typescript/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("places nextjs files under src/ when src/app exists and root when app/ exists", () => {
  const srcProj = makeTempDir("billingsdk-next-src-");
  const rootProj = makeTempDir("billingsdk-next-root-");
  const trDir = makeTempDir("billingsdk-tr-");
  try {
    fs.mkdirSync(path.join(srcProj, "src", "app"), { recursive: true });
    fs.mkdirSync(path.join(rootProj, "app"), { recursive: true });
    writeTransport(trDir, "nextjs-dodopayments", {
      name: "nextjs-dodopayments",
      description: "test",
      framework: "nextjs",
      files: [
        {
          target: "lib/dodopayments.ts",
          type: "template",
          content: "export {};\n",
        },
        { target: ".env.example", type: "template", content: "API_KEY=demo\n" },
      ],
    });
    const baseUrl = pathToFileURL(trDir).href;

    const r1 = runCli([
      "init",
      "--framework",
      "nextjs",
      "--provider",
      "dodopayments",
      "--yes",
      "--no-install",
      "--cwd",
      srcProj,
      "--registry-base",
      baseUrl,
    ]);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(
      fs.existsSync(path.join(srcProj, "src", "lib", "dodopayments.ts")),
      true,
    );
    assert.equal(fs.existsSync(path.join(srcProj, ".env.example")), true);

    const r2 = runCli([
      "init",
      "--framework",
      "nextjs",
      "--provider",
      "dodopayments",
      "--yes",
      "--no-install",
      "--cwd",
      rootProj,
      "--registry-base",
      baseUrl,
    ]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(
      fs.existsSync(path.join(rootProj, "lib", "dodopayments.ts")),
      true,
    );
  } finally {
    fs.rmSync(srcProj, { recursive: true, force: true });
    fs.rmSync(rootProj, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test(".env.example respects conflicts, --force works without --yes, and .env is never mutated", () => {
  const dir = makeTempDir("billingsdk-env-");
  const trDir = makeTempDir("billingsdk-tr-");
  try {
    fs.writeFileSync(path.join(dir, ".env"), "SECRET=keep-me\n", "utf-8");
    writeTransport(trDir, "express-dodopayments", {
      name: "express-dodopayments",
      description: "test",
      framework: "express",
      files: [
        { target: ".env.example", type: "template", content: "DODO_KEY=v1\n" },
        {
          target: "lib/dodopayments.ts",
          type: "template",
          content: "export const v = 1;\n",
        },
      ],
    });
    const baseUrl = pathToFileURL(trDir).href;

    // First run writes files cleanly
    const first = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--yes",
      "--no-install",
      "--cwd",
      dir,
      "--registry-base",
      baseUrl,
    ]);
    assert.equal(first.status, 0, first.stderr);
    assert.equal(
      fs.readFileSync(path.join(dir, ".env"), "utf-8"),
      "SECRET=keep-me\n",
    );
    assert.equal(
      fs.readFileSync(path.join(dir, ".env.example"), "utf-8"),
      "DODO_KEY=v1\n",
    );

    // Update template and re-run without --force: must fail immediately on conflict
    writeTransport(trDir, "express-dodopayments", {
      name: "express-dodopayments",
      description: "test",
      framework: "express",
      files: [
        { target: ".env.example", type: "template", content: "DODO_KEY=v2\n" },
        {
          target: "lib/dodopayments.ts",
          type: "template",
          content: "export const v = 2;\n",
        },
        {
          target: "lib/new-file.ts",
          type: "template",
          content: "should not be written\n",
        },
      ],
    });

    const conflict = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--yes",
      "--no-install",
      "--cwd",
      dir,
      "--registry-base",
      baseUrl,
    ]);
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /Conflict: \.env\.example exists/);
    assert.equal(
      fs.readFileSync(path.join(dir, ".env"), "utf-8"),
      "SECRET=keep-me\n",
    );
    assert.equal(
      fs.readFileSync(path.join(dir, ".env.example"), "utf-8"),
      "DODO_KEY=v1\n",
    );
    assert.equal(
      fs.existsSync(path.join(dir, "src", "lib", "new-file.ts")),
      false,
    );

    // Re-run WITH --force (without --yes!) must overwrite without prompting and leave .env untouched
    const forced = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--force",
      "--no-install",
      "--cwd",
      dir,
      "--registry-base",
      baseUrl,
    ]);
    assert.equal(forced.status, 0, forced.stderr);
    assert.equal(
      fs.readFileSync(path.join(dir, ".env"), "utf-8"),
      "SECRET=keep-me\n",
    );
    assert.equal(
      fs.readFileSync(path.join(dir, ".env.example"), "utf-8"),
      "DODO_KEY=v2\n",
    );
    assert.equal(
      fs.readFileSync(path.join(dir, "src", "lib", "dodopayments.ts"), "utf-8"),
      "export const v = 2;\n",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("blocks writing through existing or dangling symlinks escaping cwd", () => {
  const dir = makeTempDir("billingsdk-sym-");
  const outside = makeTempDir("billingsdk-outside-");
  const trDir = makeTempDir("billingsdk-tr-");
  try {
    const outsideExisting = path.join(outside, "existing.txt");
    const outsideDangling = path.join(outside, "dangling.txt");
    fs.writeFileSync(outsideExisting, "untouched", "utf-8");

    fs.mkdirSync(path.join(dir, "src", "lib"), { recursive: true });
    fs.symlinkSync(
      outsideExisting,
      path.join(dir, "src", "lib", "dodopayments.ts"),
    );
    fs.symlinkSync(
      outsideDangling,
      path.join(dir, "src", "lib", "dangling.ts"),
    );

    const baseUrl = pathToFileURL(trDir).href;

    writeTransport(trDir, "express-dodopayments", {
      name: "express-dodopayments",
      description: "test",
      framework: "express",
      files: [
        { target: "lib/dodopayments.ts", type: "template", content: "pwned" },
      ],
    });
    const r1 = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--yes",
      "--force",
      "--no-install",
      "--cwd",
      dir,
      "--registry-base",
      baseUrl,
    ]);
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /symlink escaping project directory/);
    assert.equal(fs.readFileSync(outsideExisting, "utf-8"), "untouched");

    writeTransport(trDir, "express-dodopayments", {
      name: "express-dodopayments",
      description: "test",
      framework: "express",
      files: [
        { target: "lib/dangling.ts", type: "template", content: "pwned" },
      ],
    });
    const r2 = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--yes",
      "--force",
      "--no-install",
      "--cwd",
      dir,
      "--registry-base",
      baseUrl,
    ]);
    assert.notEqual(r2.status, 0);
    assert.match(r2.stderr, /symlink escaping project directory/);
    assert.equal(fs.existsSync(outsideDangling), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});

test("rejects malicious dependency specifiers in transport JSON", () => {
  const dir = makeTempDir("billingsdk-dep-");
  const trDir = makeTempDir("billingsdk-tr-");
  try {
    writeTransport(trDir, "express-dodopayments", {
      name: "express-dodopayments",
      description: "test",
      framework: "express",
      files: [],
      dependencies: ["zod && echo pwned"],
    });
    const res = runCli([
      "init",
      "--framework",
      "express",
      "--provider",
      "dodopayments",
      "--yes",
      "--dry-run",
      "--cwd",
      dir,
      "--registry-base",
      pathToFileURL(trDir).href,
    ]);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /invalid package specifier/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(trDir, { recursive: true, force: true });
  }
});
