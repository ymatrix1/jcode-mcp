# jcode-mcp

An [MCP](https://modelcontextprotocol.io) server that lets Claude (Desktop or Code) orchestrate [jcode](https://github.com/1jehuang/jcode) agent sessions. Claude plans and verifies. jcode agents do the work in parallel, one git worktree each.

Connected to your own jcode, the sessions it creates are normal jcode sessions: they appear in the jcode TUI and in jcode Desktop, where you can watch or steer them.

```
Claude Desktop / Claude Code
        |  MCP (stdio)
        v
    jcode-mcp  --- @1jehuang/jcode-sdk --->  jcode harness API bridge  ---> jcode daemon
                                                                              |  |  |
                                                                  agent sessions (worktrees)
                                                                              ^
                                                              jcode TUI / jcode Desktop
```

## Quick install (copy and paste)

### Claude plugin

The plugin bundles the MCP server and the `orchestrate-jcode` skill in one install:

```text
/plugin marketplace add ymatrix1/jcode-mcp
/plugin install jcode-mcp@jcode-mcp
```

Restart Claude Code afterwards. The plugin pins the server to the release tag in `.claude-plugin/plugin.json` (currently `v0.1.3`), so it does not track `main`. It does not set `JCODE_MCP_ALLOWED_ROOTS`; add that variable to the server's environment if you want to limit where agents start. It needs Node 20 or newer, and on native Windows `npx` may need to run through `cmd /c`.

### Claude Code

Paste this into Claude Code:

````text
Install the jcode-mcp MCP server and its skill for me.

1. Ask me which directory my projects live in (an absolute path). Use it as JCODE_MCP_ALLOWED_ROOTS. Agents will start only inside it. This is not a sandbox.
2. Warm the cache so the first connection does not time out while npm builds the package: run `npx -y github:ymatrix1/jcode-mcp --version` and wait for it to print a version.
3. Register the server, with <DIR> replaced by that directory (on native Windows use "command": "cmd" and "args": ["/c", "npx", "-y", "github:ymatrix1/jcode-mcp"]):
   claude mcp add-json --scope user jcode '{"command":"npx","args":["-y","github:ymatrix1/jcode-mcp"],"env":{"JCODE_MCP_AUTOSTART_BRIDGE":"1","JCODE_MCP_ALLOWED_ROOTS":"<DIR>"}}'
4. Install the skill: mkdir -p ~/.claude/skills/orchestrate-jcode && curl -fsSL https://raw.githubusercontent.com/ymatrix1/jcode-mcp/main/skills/orchestrate-jcode/SKILL.md -o ~/.claude/skills/orchestrate-jcode/SKILL.md
5. Run `claude mcp list` and show me the jcode entry's status.
6. Tell me to restart Claude Code, and that jcode needs a working provider login (an API key is safest) before agents can do real work.
````

It needs Node 20 or newer. Step 2 matters: the first run builds the package from GitHub, which can take longer than a client's connect timeout.

### Claude Desktop

Run `npx -y github:ymatrix1/jcode-mcp --version` once in a terminal to warm the cache. Then add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`), set the directory, and fully quit and reopen Claude Desktop:

```json
{
  "mcpServers": {
    "jcode": {
      "command": "npx",
      "args": ["-y", "github:ymatrix1/jcode-mcp"],
      "env": {
        "JCODE_MCP_AUTOSTART_BRIDGE": "1",
        "JCODE_MCP_ALLOWED_ROOTS": "/path/to/your/projects"
      }
    }
  }
}
```

On Windows (the least tested platform) use `cmd` as the command, `["/c", "npx", "-y", "github:ymatrix1/jcode-mcp"]` as the args, and escape backslashes in JSON. Separate several roots with `;`:

```json
"JCODE_MCP_ALLOWED_ROOTS": "C:\\Users\\me\\projects;D:\\work"
```

### Pin a version

The commands above track `main`, so each cold start can pick up new code that runs with your permissions. For stability, install a tagged release once one exists, for example `github:ymatrix1/jcode-mcp#v0.1.0`, and fetch the skill from the same tag (`.../v0.1.0/skills/...` in the raw URL).

### Check it works

Paste into Claude:

````text
Use the jcode tools to list_jcode_sessions, then spawn a read-only jcode agent in a scratch git repo (in its own worktree) that lists the files and summarizes them. Wait for it and show me its output.
````

If the result carries a `warning` about no output, jcode has no working provider login.

## Install from source

Requires Node 20 or newer. The jcode runtime ships inside the SDK package, so `launch` mode needs no separate jcode install. In the default `connect` mode, `JCODE_MCP_AUTOSTART_BRIDGE=1` needs a jcode that provides the harness API bridge: on Windows that is the jcode Desktop download (set `JCODE_MCP_BINARY` to its `jcode.exe`, or `JCODE_MCP_BRIDGE_BINARY` to `jcode-harness-api-bridge.exe`), or open jcode Desktop first.

```sh
git clone https://github.com/ymatrix1/jcode-mcp
cd jcode-mcp
npm ci && npm run build
```

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "jcode": {
      "command": "node",
      "args": ["/absolute/path/to/jcode-mcp/dist/src/cli.js"],
      "env": { "JCODE_MCP_AUTOSTART_BRIDGE": "1" }
    }
  }
}
```

### Claude Code

```sh
claude mcp add jcode -e JCODE_MCP_AUTOSTART_BRIDGE=1 -- node /absolute/path/to/jcode-mcp/dist/src/cli.js
```

Optionally copy `skills/orchestrate-jcode` into your skills directory so Claude follows a consistent delegate, wait, verify workflow.

## Tools

| Tool | Purpose |
|---|---|
| `spawn_agent` | Start a jcode session on a task, optionally in a fresh git worktree and branch. Returns at once. |
| `wait_agents` | Block up to 50 s until any or all agents finish or ask for a permission. |
| `agent_status` / `list_agents` | State, tool counts, token usage, pending permissions, warnings. |
| `agent_output` | Last final message, optionally the last N transcript messages. |
| `message_agent` | Soft-interrupt a running agent, or start a new turn on an idle one. |
| `respond_permission` | Allow or deny a pending tool permission request. |
| `cancel_agent` | Interrupt the current turn. |
| `close_agent` | Stop tracking; optionally archive the session and remove the worktree. |
| `list_jcode_sessions` | Sessions the jcode daemon knows, including ones not spawned here. |
| `restore_jcode_session` | Unhide a session that `close_agent` archived, so it shows in Desktop again. |

In `connect` mode each agent runs on its own connection to the daemon, because the daemon returns the connection's existing session when `create_session` is called twice on one connection. That is what lets agents run in parallel as separate sessions. `launch` mode shares one private instance and one connection.

States: `starting`, `running`, `idle`, `failed`, `cancelled`, `disconnected`, `closed`. After a daemon reload, running agents show `disconnected`; `message_agent` re-attaches and starts a new turn.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `JCODE_MCP_MODE` | `connect` | `connect` attaches to your jcode so sessions are visible in Desktop and the TUI. `launch` starts a private instance (not visible to your own clients, dies with this process). |
| `JCODE_MCP_AUTOSTART_BRIDGE` | off | Set `1` to start the harness API bridge if nothing is listening (see `JCODE_MCP_BRIDGE_BINARY`). Opening jcode Desktop also starts it. |
| `JCODE_MCP_INHERIT_LOGINS` | `1` | `launch` mode: copy your provider logins into the private instance. `0` starts with none. |
| `JCODE_MCP_SOCKET` | SDK default | Harness API socket path. |
| `JCODE_MCP_BINARY` | bundled | Path to a jcode binary. |
| `JCODE_MCP_BRIDGE_BINARY` | auto | Bridge executable that autostart runs. Default: `jcode-harness-api-bridge` next to `JCODE_MCP_BINARY` or on `PATH` (the Windows `jcode.exe` has no `api-bridge` subcommand; the jcode Desktop download ships the bridge as `jcode-harness-api-bridge.exe`), else `<jcode> api-bridge`. |
| `JCODE_MCP_WORKTREE_ROOT` | `~/.jcode-mcp/worktrees` | Where worktrees are created. |
| `JCODE_MCP_ALLOWED_ROOTS` | unrestricted | Absolute directories agents may start in, separated by `:` (`;` on Windows). Symlinks are resolved. A set but empty value is an error. This limits where an agent starts, not what it can do. Strongly recommended. |

## Seeing sessions in jcode Desktop

In `connect` mode this server talks to the same harness API socket that jcode Desktop uses, and Desktop lists sessions from the daemon. Two things to know:

- Desktop refreshes its session list every `workspace.session_refresh_seconds` (default 60, minimum 5). A new session can take that long to appear.
- Desktop's nested swarm tree is built from jcode's own swarm ownership. Sessions spawned here are ordinary top-level sessions, named `label: title`.

## Safety

- jcode agents run as your OS user with your provider logins. Per-session tool limits are not a sandbox, and `JCODE_MCP_ALLOWED_ROOTS` only limits the directory an agent starts in (and the git checkout a worktree is made from). Set it anyway, keep `auto_approve` off by default, and review diffs before merging.
- jcode picks up provider credentials it finds on the machine. If an agent turn ends with a `warning` about no output, check which provider jcode is using.
- Using a Claude subscription login through third-party harnesses may be restricted by Anthropic's terms. Prefer an API key.

## Development

```sh
npm test                      # unit tests with a fake jcode client and real git
JCODE_MCP_E2E=1 npm test      # also runs the real jcode binary in throwaway state
```

Tests cover the worktree helpers, agent state machine (including reconnect, cancel, permissions, wait), config, and the MCP tool layer through an in-memory MCP client. The e2e test needs no model credentials, so it proves session creation, naming and listing, not model output.

## License

MIT
