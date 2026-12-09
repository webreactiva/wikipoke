---
title: The hooks and the notifier
type: entity
responsibility: The seven optional hooks, the one script six of them run (as the notifier or in context mode), and why none of them can write the wiki.
sources:
  - templates/wikipoke-hook.sh
  - templates/post-commit
  - templates/opencode-plugin.js
  - templates/cursor-rule.mdc
  - templates/agents-block.md
  - templates/agents-decisions.md
  - templates/opencode-context.js
synced: 82d6377
sources_key: 639bd69449a2
related:
  - ./install.md
  - ../decisions/capture-decisions.md
  - ./pages.md
generated: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
---

Five notifier hooks, a sixth that runs nothing, and since `b8a1e63` a seventh that runs the same
script in another mode. `wiki/.wikipoke-hook.sh` is the only thing that actually runs: it finds
the repository root, exits silently when there is no `.wikipoke-state.json` (an unseeded wiki owes
nothing), and otherwise runs `wikipoke check drift` from `node_modules/.bin` or from the global
install. In wikipoke's own repository, which has neither, it runs the CLI from source,
`node src/bin/wikipoke.ts` (`templates/wikipoke-hook.sh:24`, `66343b2`, #55): it recognises the
repository by that file and a `package.json` named `wikipoke`, which no user's repository has. It never fails: every path ends in `exit 0`, including the one where wikipoke is
not installed at all. A hook that can break a commit or a session start would be uninstalled within
the day. Not finding the CLI is the one case where it speaks without a finding: since `b43398e` it
prints one line saying the wiki goes unchecked and how to install it
(`templates/wikipoke-hook.sh:27`), because silence there read exactly like a current wiki (#46).

What differs between the five is only *when* someone is told:

| hook | mechanism | audience |
| --- | --- | --- |
| `git` | `.git/hooks/post-commit` runs the notifier | the person, in their terminal, per clone |
| `claude` | a `SessionStart` entry in `.claude/settings.json`, `sh "$CLAUDE_PROJECT_DIR/wiki/.wikipoke-hook.sh"` | the agent, at session start |
| `opencode` | a plugin on `experimental.chat.system.transform` | the agent, once per session |
| `cursor` | an `alwaysApply` rule telling the agent to run it | the agent, every session |
| `agents` | a block in `AGENTS.md` saying the same, and a `CLAUDE.md` that imports it | Codex, Claude Code and anything else that reads it |

The two agent-side mechanisms are worth telling apart. The OpenCode plugin executes the notifier
itself and pushes the output into the system prompt, memoised per session so a long session runs it
once (`templates/opencode-plugin.js:8`); the Cursor rule and the `AGENTS.md` block only *ask* the
agent to run it, because neither tool offers a place to run a command. The Claude hook sits in
between: Claude Code runs the command, and what it prints reaches the session.

Since `4943211` the `agents` block also reaches Claude Code, which does not read `AGENTS.md` on its
own wherever a `CLAUDE.md` exists: the hook makes `CLAUDE.md` import it with an `@AGENTS.md` line,
creating the file when there is none. How that line is placed, checked and taken away again is
[the installer's](./install.md); the `decisions` block, which lives in the same file, gets the same
import.

## Only one of the five cannot travel

The table's first column decides more than which tool is told: it decides whether a clone gets the
hook at all. `git` writes into `.git/hooks/`, which git never versions, so it is per-clone by
construction — every checkout has to run `wikipoke hooks add git` again, and nothing about the
repository can carry it. The exception is a repository run by husky 9: there the hook goes to
`.husky/post-commit`, a versioned file, and travels like the rest ([the installer](./install.md)).
The other four write ordinary repository files (`.claude/settings.json`,
`.opencode/plugin/wikipoke.js`, `.cursor/rules/wikipoke.mdc`, a block in `AGENTS.md`), so committing
them makes the notice arrive for everyone who clones, with nobody installing anything.

That matters because hooks are never installed by default and `init` only offers them at a TTY
(see [the entry point](./cli.md)): a repository set up through an agent gets none, and drift then
goes unreported until a person happens to run `wikipoke check` by hand. A repository that wants the
notice to survive its own setup should install and commit at least one of the four, `agents` being
the cheapest since it needs no tool-specific file.

## The sixth: `decisions`

Since `35f9c8a` there is a hook that does not notify. `decisions` adds its own block to `AGENTS.md`
(`templates/agents-decisions.md`) asking any agent that writes code here to note the decisions
worth keeping in `wiki/.inbox/`, by the bar in `CONVENTIONS.md`, and to sweep its own diff for one
it missed before finishing, for the next `wikipoke-ingest` to
turn into pages. It prints nothing and installs no notifier, so on its own nothing tells anyone the
wiki is behind; it is meant to sit beside one of the five. Nothing in a repository implies it, so
it is never pre-ticked. The notes it asks for are counted by `drift` as `pending`, which is how the
notifier ends up mentioning them. See [the decision](../decisions/capture-decisions.md).

## The seventh: `context`

The notifier speaks at the edges of a session; `context` speaks in the middle of one, at the moment
an agent opens or edits a file, through a file tool or, since `d4116d3`, a plain shell command. It runs the same script with an argument, `sh .wikipoke-hook.sh
context` (`templates/wikipoke-hook.sh:11`), which hands the agent's tool call on stdin to
`wikipoke pages --hook` instead of running drift, and prints the pages that document that file or
nothing ([the answer](./pages.md)). A missing CLI is silent in this mode
(`templates/wikipoke-hook.sh:26`): the line that says the wiki goes unchecked is worth reading once
per session, not before every file.

| tool | mechanism | when |
| --- | --- | --- |
| Claude Code | a `PreToolUse` entry in `.claude/settings.json` on `^(Read\|Edit\|MultiEdit\|Write\|NotebookEdit\|Bash)$` | before the tool runs, as extra context |
| OpenCode | `.opencode/plugin/wikipoke-context.js` on `tool.execute.after`, written only where the project shows OpenCode | after the tool runs, appended to its output in a `<code-wiki>` block |

The OpenCode plugin builds Claude Code's hook shape itself, so one answer serves both
(`templates/opencode-context.js:17`), and any failure, a timeout included, returns nothing
(`templates/opencode-context.js:27`). For its `bash` tool it passes the command line and the
project directory as `cwd`, and for a file tool the resolved path (`templates/opencode-context.js:35`);
which files a command touches is decided once, in the CLI ([the answer](./pages.md)), not in each
plugin. The matcher is anchored so a tool whose name only starts with
`Read` is left alone. Like `decisions` it has no signs and is never pre-ticked: it speaks on every
file an agent opens, so it is something a project asks for.

It is not a notifier, and the code keeps the two words apart. It never says the wiki is behind, so
`NOTIFIES` excludes it, which keeps `init`'s invitation and bare `wikipoke hooks` from counting it
as one. But it runs the script, so `RUNS_SCRIPT` keeps `.wikipoke-hook.sh` installed while it is
([the installer](./install.md)). Like the notifiers it writes nothing in the wiki; the one thing it
remembers, the pages it already named this session, lives in the system's temporary folder.

The `agents` block and the Cursor rule gained one sentence in the same commit: before changing a
file, `wikipoke pages <file>` names its pages and the decisions that constrain it
(`templates/agents-block.md:7`, `templates/cursor-rule.mdc:11`). That is the manual form of the same
lookup, for agents no hook reaches.

Silence is the design. The notifier prints nothing when the wiki is current, so a current wiki adds
nothing to any prompt and costs nobody attention. Until `aafa306` that was only half true: it ran
`check drift coverage`, and coverage is a backlog meant to outlive every pass, so on any repository
seeded honestly the notifier never went quiet. On a real OpenCode run the plugin put the same
32-file list into the system prompt of every new session, followed by "the wikipoke-ingest skill
reconciles it" — a standing nudge to leave the person's task for a wiki chore. The notifier now runs
drift alone (`templates/wikipoke-hook.sh:19`), which also carries the citations a stale page lost;
coverage stays in `wikipoke check` and in the skills, where someone asked for it. When it does speak it says what is owed and
names the skill — and stops there. **No hook ever writes the wiki**: ingesting is a person's call,
made by launching `wikipoke-ingest`, and an automatic wiki would be a wiki nobody reviewed. See
[the decision](../decisions/notify-never-write.md).
