import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { bundledJcodeBinary } from "@1jehuang/jcode-sdk";

export interface BridgeCommand {
  command: string;
  args: string[];
}

export interface BridgeOptions {
  /** Harness API socket path, when the user overrides the default. */
  socketPath?: string;
  /** jcode binary (JCODE_MCP_BINARY or the SDK's bundled one). */
  binary?: string;
  /** Explicit bridge executable (JCODE_MCP_BRIDGE_BINARY). */
  bridgeBinary?: string;
}

export interface ResolveDeps {
  platform?: NodeJS.Platform;
  pathEnv?: string | undefined;
  exists?: (file: string) => boolean;
  /** The SDK's bundled jcode binary; defaults to the real lookup. */
  bundled?: () => string | undefined;
}

const STANDALONE = (platform: NodeJS.Platform) =>
  platform === "win32" ? "jcode-harness-api-bridge.exe" : "jcode-harness-api-bridge";

/**
 * Picks the command that starts the harness API bridge.
 *
 * Order: JCODE_MCP_BRIDGE_BINARY, then the standalone `jcode-harness-api-bridge`
 * next to the jcode binary or on PATH (the Windows jcode.exe has no `api-bridge`
 * subcommand; the Desktop distribution ships the bridge as its own executable),
 * then `<jcode> api-bridge` for builds that still have the subcommand.
 */
export function resolveBridgeCommand(options: BridgeOptions, deps: ResolveDeps = {}): BridgeCommand {
  const platform = deps.platform ?? process.platform;
  const exists = deps.exists ?? existsSync;
  // Path rules follow the target platform, not the machine running the code.
  const p = platform === "win32" ? path.win32 : path.posix;
  const pathEnv = "pathEnv" in deps ? deps.pathEnv : process.env.PATH;
  const standaloneArgs = options.socketPath ? [options.socketPath] : [];
  const binary = options.binary ?? (deps.bundled ?? bundledJcodeBinary)() ?? undefined;

  if (options.bridgeBinary) return { command: options.bridgeBinary, args: standaloneArgs };

  const name = STANDALONE(platform);
  const candidates: string[] = [];
  if (binary && p.isAbsolute(binary)) candidates.push(p.join(p.dirname(binary), name));
  const delimiter = platform === "win32" ? ";" : ":";
  for (const dir of (pathEnv ?? "").split(delimiter)) {
    if (dir) candidates.push(p.join(dir, name));
  }
  const found = candidates.find((candidate) => exists(candidate));
  if (found) return { command: found, args: standaloneArgs };

  return {
    command: binary ?? "jcode",
    args: ["api-bridge", ...(options.socketPath ? ["--api-socket", options.socketPath] : [])],
  };
}

export interface WaitOptions {
  timeoutMs: number;
  intervalMs?: number;
  /** Returns a reason when the bridge process is already gone, so waiting is pointless. */
  isDead?: () => string | undefined;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Retries `connect` until it succeeds, the bridge process dies, or time runs out.
 * Dialling is the readiness check because on Windows the bridge publishes a named
 * pipe, so there is no socket file to wait for.
 */
export async function waitUntilReachable<T>(connect: () => Promise<T>, options: WaitOptions): Promise<T> {
  const sleep = options.sleep ?? realSleep;
  const now = options.now ?? Date.now;
  const deadline = now() + options.timeoutMs;
  let last: unknown;
  for (;;) {
    try {
      return await connect();
    } catch (error) {
      last = error;
    }
    const dead = options.isDead?.();
    if (dead) throw new Error(`the bridge process ${dead}; last connect error: ${describe(last)}`);
    if (now() >= deadline) {
      throw new Error(`the bridge did not become reachable within ${options.timeoutMs / 1000}s; last connect error: ${describe(last)}`);
    }
    await sleep(options.intervalMs ?? 200);
  }
}

const describe = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Where the detached bridge writes its output, so a failed start can say why. */
export const bridgeLogPath = () => path.join(os.tmpdir(), "jcode-mcp-bridge.log");

function tail(file: string, bytes = 1500): string {
  try {
    return readFileSync(file, "utf8").slice(-bytes).trim();
  } catch {
    return "";
  }
}

/**
 * Starts the bridge detached and resolves with `connect()` once it answers.
 * Output goes to a log file, not a pipe: the bridge outlives this process and a
 * closed pipe would break its writes.
 */
export async function startBridge<T>(options: BridgeOptions, connect: () => Promise<T>, timeoutMs = 15_000): Promise<T> {
  const cmd = resolveBridgeCommand(options);
  const log = bridgeLogPath();
  const fd = openSync(log, "w");
  let dead: string | undefined;
  try {
    const child = spawn(cmd.command, cmd.args, { detached: true, stdio: ["ignore", fd, fd] });
    child.on("error", (error) => {
      dead = `could not start (${error.message})`;
    });
    child.on("exit", (code, signal) => {
      dead = `exited (${signal ?? `code ${code}`})`;
    });
    child.unref();
  } finally {
    closeSync(fd);
  }
  try {
    return await waitUntilReachable(connect, { timeoutMs, isDead: () => dead });
  } catch (error) {
    const output = tail(log);
    throw new Error(
      `${describe(error)}. Command: ${[cmd.command, ...cmd.args].join(" ")}` +
        (output ? `. Output: ${output}` : "") +
        `. Set JCODE_MCP_BRIDGE_BINARY to the jcode-harness-api-bridge executable, or open jcode Desktop.`,
    );
  }
}
