import { readFileSync } from "node:fs";

/** Version from package.json, so the MCP server never reports a stale hardcoded number. */
export function readVersion(): string {
  const url = new URL("../../package.json", import.meta.url);
  const pkg = JSON.parse(readFileSync(url, "utf8")) as { version?: string };
  if (!pkg.version) throw new Error("package.json has no version");
  return pkg.version;
}
