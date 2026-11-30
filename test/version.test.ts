import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readVersion } from "../src/version.js";

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };

test("readVersion matches package.json", () => {
  assert.equal(readVersion(), pkg.version);
});

test("the CLI prints the package version and help without starting the server", () => {
  const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));
  assert.equal(execFileSync("node", [cli, "--version"]).toString().trim(), pkg.version);
  assert.match(execFileSync("node", [cli, "--help"]).toString(), /Usage: jcode-mcp/);
});
