# yworkbench

Agent runtime CLI for [Workbench](https://github.com/yyc-labs/Workbench): install and check skills for coding agents, validate `.yscene` scene files, import session transcripts, diagnose the environment.

## Install

```bash
npm install -g yworkbench
```

Requires Node.js >= 22.5. The package is self-contained (no native dependencies) and ships the skill sources it installs from, so no Workbench app is needed on `PATH`.

To use the same CLI inside WSL, install it in the distro as well:

```bash
wsl -d Ubuntu npm install -g yworkbench
```

## Commands

```bash
yworkbench --help                # full usage (also paste-able to an agent)
yworkbench doctor [--deep]       # environment check; quick mode is safe to run before/after edits
yworkbench scene validate <file…>
yworkbench scene init <file.yscene>
yworkbench scene docs [topic]    # protocol | manifest-schema | diagnostic-codes | examples
yworkbench skill list
yworkbench skill status [id]     # --agent/--scope/--project select the target combination
yworkbench skill install <id> --agent <a>
yworkbench skill update [id] | uninstall <id> | cleanup <id> | diff <id>
yworkbench transcript import --project <abs> --file <md> --title <t> --source-label <s>
```

Every file-touching command accepts `--env auto | windows | wsl:<distro>`; Windows-style paths are translated automatically for WSL targets.

## For scripts and agents

Add `--json` and stdout contains exactly one JSON object (errors included); human-readable text goes to stderr. The envelope carries `cliVersion / schemaVersion / diagnosticContractVersion`.

| Exit code | Meaning |
| --- | --- |
| 0 | success |
| 1 | business failure (validation rejected, state machine refusal) |
| 2 | usage error (bad args, ambiguous agent, no unique project root) |
| 3 | environment error (WSL unavailable, corrupt manifest, node missing) |
| 130 | interrupted (SIGINT) |

## Skills root

Skill sources are resolved in this order: `YWORKBENCH_SKILLS_ROOT` → `skills/` next to the installed package → `skills/` in a Workbench checkout → `./skills`.
