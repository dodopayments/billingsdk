#!/usr/bin/env node

import fs from "fs";
import { Command } from "commander";
import { initCommand } from "./commands/init.js";
import { addCommand } from "./commands/add.js";
import { buildCommand } from "./commands/build.js";
import { render } from "ink";
import React from "react";
import { BigTextBanner } from "./components/BigTextBanner.js";

function getCliVersion(): string {
  try {
    const pkg = JSON.parse(
      fs.readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
    );
    return typeof pkg?.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const program = new Command();

program
  .name("billingsdk")
  .description("Billing SDK CLI for managing billing components")
  .version(getCliVersion());

const cliArgs = process.argv.slice(2);
const skipBanner =
  !process.stdout.isTTY ||
  cliArgs.some((arg) =>
    ["-h", "--help", "-V", "--version", "--yes", "-y", "--dry-run"].includes(
      arg,
    ),
  ) ||
  cliArgs[0] === "build" ||
  cliArgs[0] === "help";

if (!skipBanner) {
  const banner = render(
    React.createElement(BigTextBanner, {
      text: "Billing\nSDK",
      font: "block",
      colors: ["white"],
      align: "left",
      showSubtitle: false,
    }),
  );
  banner.unmount();
}

// Register commands
program.addCommand(initCommand);
program.addCommand(addCommand);
program.addCommand(buildCommand);

// Parse arguments
program.parse();
