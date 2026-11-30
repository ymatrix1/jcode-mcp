---
name: orchestrate-jcode
description: Delegate coding tasks to parallel jcode agents through the jcode-mcp tools, one git worktree each, and verify their work before accepting it. Use when asked to fan work out to jcode agents.
---

# Orchestrating jcode agents

Use the `jcode-mcp` tools (`spawn_agent`, `wait_agents`, `agent_status`, `agent_output`, `message_agent`, `respond_permission`, `cancel_agent`, `close_agent`).

1. **Split the work** into tasks that touch different files. Two agents editing the same file will conflict.
2. **Spawn one agent per task** with `worktree: { repo, branch }` so each works on its own branch. Set `label` to the task or bean id. Write a self-contained `prompt`: the agent has none of this conversation. Include the files to touch, the acceptance criteria and the exact test commands.
3. **Wait** with `wait_agents` (mode `any` to react to the first finisher, `all` to join). It also returns when an agent asks for a permission: answer with `respond_permission`. Do not poll in a tight loop.
4. **Steer** a running agent with `message_agent`. Use `urgent: true` only to stop it doing something wrong.
5. **Verify, do not trust.** An agent saying it is done is a claim. Read its diff in the worktree, run the project's tests and linters yourself, and only then merge. An agent whose `agent_status` carries a `warning` produced no output: check the jcode provider login before retrying.
6. **Clean up** with `close_agent` (`remove_worktree: true` after the branch is merged or abandoned, `archive: true` to hide the session in jcode Desktop).

Keep `auto_approve` off unless the task is low risk and confined to its worktree.
