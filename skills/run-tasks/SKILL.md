# Workbench Run Tasks configuration skill

Configure runnable tasks for this project so the Workbench desktop app can start the project with one click ("Start All" runs every enabled task as a dependency DAG).

## Steps

1. Inspect the project: root package.json scripts, workspace manifests (pnpm-workspace.yaml / package.json "workspaces"), docker-compose files, and sub-project directories (server/, backend/, apps/*, etc.). Detect package managers from lockfiles (pnpm-lock.yaml / yarn.lock / package-lock.json).
2. Choose the commands needed to run the project during development: dev servers, API services, and dependency startup (e.g. databases via docker compose). Skip one-off scripts such as build or test unless the user asked for them.
3. Read `.yworkbench/run-tasks.json` at the project root if it already exists, preserve existing tasks unless they are wrong, and write the updated file (create the `.yworkbench` directory if needed).
4. Validate before finishing: the JSON parses; every task has a unique id; every dependsOn target exists; the dependency graph has no cycles; there are between 1 and 32 tasks.
5. Report one line per task: id, command, cwd, readiness.

## File schema

```json
{
  "version": 1,
  "updatedAt": 1730000000000,
  "scanDirectories": ["services/api"],
  "tasks": [
    {
      "id": "docker",
      "name": "Docker",
      "command": "docker compose up -d",
      "stopCommand": "docker compose down",
      "readiness": { "strategy": "exit" }
    },
    {
      "id": "backend",
      "name": "Backend",
      "command": "pnpm run dev",
      "cwd": "server",
      "dependsOn": ["docker"],
      "readiness": { "strategy": "port", "port": 8080 },
      "enabled": true
    },
    {
      "id": "frontend",
      "name": "Frontend",
      "command": "pnpm run dev",
      "dependsOn": ["backend"],
      "readiness": { "strategy": "url" },
      "primaryUrl": true
    }
  ]
}
```

## Task fields

- id: required, unique within the file, kebab-case (e.g. "backend").
- name: required, display name.
- command: required, shell command executed from the task cwd.
- cwd: optional, project-relative POSIX directory ("server"); omit for project root. Must stay inside the project.
- stopCommand: optional; executed when the user stops this task and its process has already exited (one-shot tasks), e.g. "docker compose down" for a task running "docker compose up -d".
- dependsOn: optional array of task ids; forms the startup DAG (dependencies start first, downstream tasks wait until dependencies are ready).
- readiness: optional; how downstream tasks know this task is ready:
  - { "strategy": "url" } — first http(s) URL found in the task output (default choice for dev servers). Optional "urlPattern" for a custom regex. Optional "primaryUrlPattern" selects the primary link when several URLs are collected from the output (fallback: the first detected URL).
  - { "strategy": "http", "httpUrl": "http://127.0.0.1:8080/health" } — poll until 2xx.
  - { "strategy": "port", "port": 8080 } — wait until the TCP port listens.
  - { "strategy": "delay", "delayMs": 3000 } — fixed delay.
  - { "strategy": "exit" } — process must exit with code 0 (use for one-shot commands like docker compose up -d).
  - Optional "timeoutMs" (default 60000) on all strategies.
- enabled: optional boolean, default true. Disabled tasks are listed but skipped by Start All (they can still be started manually).
- isDefault: optional, at most one task; marks the task migrated from the legacy single run command.
- useWsl: optional boolean; omit to let Workbench infer Windows vs WSL from the cwd path.
- startupMode: optional "silent" (captured background process, default) or "terminal" (opens an external terminal window; readiness is not awaited).
- primaryUrl: optional boolean; at most one task should set it. Its URL becomes the primary link opened by the app's start-and-open action (pick the user-facing dev server, e.g. the frontend).

## Rules

- Use "scanDirectories" only for sub-projects living outside conventional directories (server/, apps/*, packages/*); paths must be project-relative and must not escape the project root.
- Dev servers should use the exact package-manager command (pnpm run dev / yarn dev / npm run dev) derived from the lockfile in or above the task cwd.
- Do not chain unrelated services with "&&"; model them as separate tasks with dependsOn.
- Windows quoting: commands run through PowerShell, which splits any bareword containing "=" at its first dot — even without spaces, -Dkey=127.0.0.1 shatters into -Dkey=127 and .0.0.1, and Maven fails with a misleading "No plugin found for prefix" error. Single-quote every -D / system-property argument: mvn '-Dspring-boot.run.jvmArguments=-Xms256m -Xmx512m'. Prefer single quotes — double quotes get stripped when a "terminal" task opens an external terminal window.
- Quoting-free alternative on Windows: pass JVM options through the environment instead, e.g. $env:JAVA_TOOL_OPTIONS='-Xms256m -Xmx512m'; mvn -pl service/app spring-boot:run — no -D arguments on the command line, immune to shell tokenization.
- Keep the file human-editable JSON with 2-space indentation and a trailing newline.