# Agent Hook Gateway

The Electron main process starts a local hook ingress at:

```text
http://0.0.0.0:17373
```

Routes:

- `GET /health`
- `POST /hooks/claude-code`
- `POST /hooks/codex-cli`

Transcript import API is documented separately:

- [`transcript-import-api.md`](./transcript-import-api.md)

The gateway normalizes Claude Code and Codex CLI lifecycle payloads into
`AgentHookEnvelope`, keeps the latest 200 events in memory, and broadcasts new
events to the renderer over `agent-hook:event`.

## Built-in Agent Lifecycle Hooks

The built-in (local) agent does not go through HTTP. The main-process supervisor
emits `LocalAgentLifecycleHookEvent` at three moments and `app-services` maps
them into the same envelope stream via `AgentHookGateway.emitLocalEvent`
(`src/core/electron/main/hooks/local-agent-lifecycle.ts`):

- AskUser question before waiting for the user → `AskUser` / `question`
- Command or file-write approval pending → `PermissionRequest` / `permission-request`
- Run reached a terminal status → `Stop` (success), `StopFailure` / `RunStalled`
  (failed), `RunCancelled` / `RunUndone` (session-end)

Envelope `cwd` is the project path, `sessionId` the thread id, `turnId` the run
id. The stream is gated by `agentHooks.localAgent.enabled` (default `true`) and
configurable in Settings → Extensions → Agent Hooks.

## Notification Channels

The gateway event stream feeds two consumer channels, each with its own
`notifyOn` event filter (`stop`, `stop-failure`, `session-end`,
`permission-request`, `question`):

- **Feishu** (`agentHooks.feishu`, default off): interactive card with
  fallbacks to post/text.
- **Desktop** (`agentHooks.desktop`, default on with `question` +
  `permission-request`): system tray notifications via
  `hooks/desktop-notifier.ts`. The existing approval-service tray toast was
  folded into this channel for `source === 'local-agent'` approvals (taskbar
  flashing stays in the approval service); app-tool and CLI approvals keep the
  old inline toast. Notification clicks route to the matching Agent thread.

## Codex CLI

Project-local Codex hooks are configured in `.codex/hooks.json`.

Codex runs command hooks only, so `.codex/hooks/agent-hook-forwarder.mjs` reads
the hook JSON from stdin and forwards it to the gateway. The forwarder exits
successfully even when the gateway is not running.

Prefer exec-form hooks (`"command": "node"` plus `"args": [...]`) instead of a
single shell string. On Windows, shell-wrapped forms can let `cmd` consume the
hook stdin after `node` exits, which makes the JSON payload show up as a second
shell command instead of reaching the forwarder.

After changing hooks, open `/hooks` in Codex and trust the project hooks.

## Claude Code

Use `.claude/settings.hooks.example.json` as the project hook template. Merge the
`hooks` object into your active Claude Code settings file if you want Claude Code
events to appear in the gateway.

The example uses the same command-forwarder approach as Codex:
`.claude/hooks/agent-hook-forwarder.mjs`.

## Security

The gateway listens on `0.0.0.0` by default so WSL-based hooks can reach the
Windows-side Electron process. If `agentHooks.token` is configured in the app
config, hook requests must send:

```text
X-Agent-Hook-Token: <token>
```

The request body is capped at 256 KB by default. The first version is
observe-only and does not block agent execution.

## Manual Test

Start the app, open Settings -> Agent Hooks, then post a test event:

```bash
curl -sS -X POST \
  'http://127.0.0.1:17373/hooks/codex-cli?event=UserPromptSubmit' \
  -H 'content-type: application/json' \
  -d '{"eventName":"UserPromptSubmit","cwd":"/tmp","payload":{"prompt":"hello"}}'
```

The event should appear in the Agent Hooks panel.
