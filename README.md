# claude-hooks-kit

Small, dependency-free safety hooks and two research skills for [Claude Code](https://code.claude.com). Built and used daily on Windows. Status: v0.2.0.

This is an independent project. It is not affiliated with or endorsed by Anthropic. "Claude" and "Claude Code" are Anthropic's names, used only to say what the tools work with.

Node 18+ for the `.mjs` hooks, Python 3.9+ for `rm_guard.py`. No packages to install.

## Hooks

| Hook | Event | What it does |
|---|---|---|
| `hooks/pretool-guard.mjs` | PreToolUse (Bash, PowerShell, Edit, MultiEdit, Write, NotebookEdit) | Blocks writes to `.env*` files (except `.env.example`), private keys (`id_rsa`, `*.pem`, `*.key`), and `~/.claude.json`. Blocks recursive deletes of drive roots or home folders, and dangerous git commands. If `.claude/lock-tests` exists in a repo, blocks edits to test files. A bug in the hook never freezes your tools: errors exit 0. |
| `hooks/rm_guard.py` | PreToolUse (Bash, PowerShell) | Lets deletes inside the project folder or a temp folder through silently, and asks about everything else (outside the project, `.git`, broad globs, unexpanded variables). When it cannot parse a command it asks. Replaces blanket `rm` ask rules that prompt on every delete. |
| `hooks/session-resilience.mjs` | SessionStart (startup, compact) | On startup, warns if the MCP server config in `~/.claude.json` changed since you last sealed it (a hash only, never secrets). On compact, prints `.claude/handoff/state.json` from the repo so a long task survives compaction. |
| `hooks/brand-contract-check.mjs` | Stop | Reads `.claude/brand-contract.json` and flags changed files where a locked string was reworded or a forbidden string appeared. No contract file means it exits in milliseconds. |

### Install

As a plugin, inside Claude Code:

```
/plugin marketplace add gufuth/claude-hooks-kit
/plugin install hooks-kit@claude-hooks-kit
```

This turns on all four hooks and both skills. Restart Claude Code, then ask it to write to a `.env` file: the write should be blocked.

A plugin cannot do these two things for you:

- Deny rules for reading secrets: copy the `permissions` block from `settings.example.json` into your `~/.claude/settings.json`.
- The MCP baseline: from a clone of this repo, run `node hooks/session-resilience.mjs --seal` once.

To let deletes through in other work folders, set `RM_GUARD_EXTRA_ROOTS` as in step 4 below.

### Install by hand

Use this if you want only some of the hooks. Pick one way to install: with both, each hook runs twice.

1. Copy `hooks/` somewhere stable, for example `~/.claude/hooks/`.
2. Merge `settings.example.json` into your `~/.claude/settings.json`, fixing the paths.
3. Seal the MCP baseline once: `node ~/.claude/hooks/session-resilience.mjs --seal`.
4. Optional: set `RM_GUARD_EXTRA_ROOTS` (`;`-separated folders) for work trees where deletes should never prompt. A folder ending in `*` still asks before deleting a whole repo directly under it.

### Test

```
node tests/run-tests.mjs
```

Runs each guard against sample tool calls and checks the exit code, then runs the plugin's own hook commands the same way. CI runs it on Windows, Linux and macOS. The checks include regression cases for bypasses three automated security reviews found: `.env` spelled with a trailing dot, space, `::$DATA` stream or drive prefix (`C:.env`); deletes hidden in `$( )`, backticks, `@( )` or `os.remove` one-liners; variable names that differ only in letter case; and an untrusted checkpoint file.

## Skills

The plugin installs both. By hand, copy a folder from `skills/` into `~/.claude/skills/`.

- `evidence-check`: traces a claim, stat or quote to its original source and labels it client-sourced, verified, reported, unverified or rejected.
- `check-with-the-community`: finds what real owners, builders and people who quit learned before you commit to a tool, product or method.

## Limits

- Guards are a safety net, not a sandbox. Do not rely on them against a determined attacker.
- `rm_guard.py` is tested on Windows. POSIX paths are handled, with less real-world use.
- Reading secrets is not blocked by `pretool-guard`. Add `Read(.env)` deny rules in your permissions as well.
- `pretool-guard` does not resolve Windows 8.3 short names (for example `ENV~1`) or symlinks to a secret file.
- `rm_guard.py` is regex-based and fails toward asking, not toward allowing. Each review round found another way to hide a delete, so treat it as a prompt-reducer with a safety bias, not a proof. Variable names are matched exactly, so a PowerShell variable used with different letter case makes it ask.
- `rm_guard.py` reads shell text, so a delete built at run time inside a script it cannot see (a program you wrote, a downloaded installer) is not caught.
- A checkpoint file is shown to the model labeled as untrusted data, but the model still reads it. Do not keep secrets in `.claude/handoff/state.json`.

## License

MIT. See `LICENSE`.
