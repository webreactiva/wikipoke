---
title: Installing into a repository
type: flow
responsibility: What `wikipoke init`, `wikipoke update` and `wikipoke hooks add` actually write, in what order, and what they refuse to touch.
sources:
  - src/lib/install.ts
  - src/bin/wikipoke.ts
  - src/lib/setup.ts
synced: 82d6377
generated: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
sources_key: 0df80d6a142a
verified: { by: claude-code/claude-opus-5-5, at: 2026-12-07T23:49:59Z }
trigger: wikipoke init, update, hooks add|remove, uninstall
related:
  - ../components/install.md
  - ../components/hooks.md
  - ../decisions/interactive-init.md
---

```
wikipoke init [--dir docs/wiki] [--yes]
   │
   ├─ --dir given?  → chooseWiki() → unusable? exit 2, nothing written
   │
   ├─ stdin and stdout TTYs, no --yes? ──► interactiveInit()  (src/lib/setup.ts)
   │     where should the wiki live? → "This will write" → yes? → init() → hooks note
   │     → checklist → addHooks(new or outdated ticks) → "How to start"
   │
   └─ otherwise: the plain run, what agents read
         │
         ├─ write/remove .wikipoke.json      (its `wiki` key only when not "wiki"; other keys kept)
         ├─ wiki/CONVENTIONS.md    exists? kept (and said if it differs from the template) : written
         ├─ wiki/.wikipokeignore   exists? kept : written from the template
         ├─ .agents/skills/wikipoke-{ingest,query,lint,agents,implement,decision}/SKILL.md  ← always
         ├─ .claude/skills/…                                             ← always: Claude Code reads no other
         │
         ├─ list the hooks: installed, installed but outdated, or used here   (outdated: not touched)
         └─ install none; if none is installed either, invite the agent to ask
```

Both paths write through the same `init()` and `addHooks()` in `src/lib/install.ts`; they differ
only in who decides. The split is `src/bin/wikipoke.ts:224`. Before `f5879b8` there was one path
that asked, in a terminal, for hook names typed on one line, after the files were already written.
Now a person at a terminal is asked before anything is written, and everyone else, agents and pipes
included, gets output byte-identical to what it was. `--yes` sends a terminal to the plain run too,
for agents that run their commands in a real terminal, where a question would wait forever. The
reasons and what was traded are in [the decision](../decisions/interactive-init.md).

## The interactive path

`interactiveInit()` (`src/lib/setup.ts:114`) asks where the wiki should live, with the current
folder as the default and `chooseWiki()` as the validator, unless `--dir` already answered. It then
shows what it is about to write and waits for a yes (`src/lib/setup.ts:156`). A cancel or a no before
that point exits 1 with nothing written (`src/lib/setup.ts:81`), so `wikipoke init && …` stops. A
cancel at the hook checklist exits 0 with the files written and no hook, and says so
(`src/lib/setup.ts:179`). A write that fails, such as a file standing where a directory goes, ends
the frame with `Stopped: <message>` and exit 1 instead of a stack trace (`src/lib/setup.ts:105`).

Choosing a different folder for an existing wiki does not move it. The new folder starts empty, the
old one stays, and a warning says so before the yes (`src/lib/setup.ts:141`). Going back to `wiki/`
lists `.wikipoke.json` as removed (`src/lib/setup.ts:145`).

The checklist starts with the installed hooks and the detected ones ticked
(`src/lib/setup.ts:75`). Unticking an installed hook never removes it: `wanted` returns only new or
outdated ticks, and removal stays with `wikipoke hooks remove` (`src/lib/setup.ts:61`). Each hook
has three wordings that must change together: `HOOKS.when` in `install.ts` for the plain run and
`wikipoke hooks`, `SHORT` for the checklist and `TOUCHES` for the note above it
(`src/lib/setup.ts:30`, `src/lib/setup.ts:41`). The `Record<HookName, …>` type makes a missing one a
type error.

`init` writes no page, no `index.md`, no `log.md` and no checkpoint: the first ingest does. It is
safe to re-run — files that already match are skipped, so an upgrade refreshes the skills and
reports only the difference — and it never overwrites the two files the project owns from the
moment they exist.

## `wikipoke update`

```
wikipoke update
   ├─ no wiki/CONVENTIONS.md?  → "run wikipoke init first", exit 1
   ├─ init()                     the plain run's files and reports, no hook listing
   └─ addHooks(outdated ones)    nothing when all are current; never a hook not installed
```

After an upgrade, in place of `init` and then `hooks add` by hand (`9305eff`, #42). `update()`
(`src/lib/install.ts:514`) merges the two reports, and the CLI prints them with the version
(`src/bin/wikipoke.ts:259`). It has no interactive path: it decides nothing a person has not
already chosen, since every hook it touches was installed on request.

Hook detection is a hint, not a decision (`src/lib/install.ts:330`): a `.cursor/` directory marks
the `cursor` hook as `used here` in the listing, or pre-ticks it in the checklist, and nothing more. The hooks change what a terminal
and other agents' sessions do, so they are only ever installed by name — but `init` no longer
leaves it at that when there is nobody to ask, and neither does a bare `wikipoke hooks`. Both print
the invitation described in [the entry point](../components/cli.md).

A hint has to be about something the project put there, not something wikipoke did. `claude` used
to be detected by a bare `.claude/` directory, which stopped meaning anything once `init` began
writing `.claude/skills` into every repository: the sign proved only that wikipoke had run. It is
`CLAUDE.md` and the two settings files now (`src/lib/install.ts:128`).

## `hooks add agents`

The block in `AGENTS.md` that tells Codex and any agent reading that file to run the notifier. Since
`4943211` it also makes `CLAUDE.md` import `AGENTS.md`, adding an `@AGENTS.md` line or creating a
`CLAUDE.md` that holds only that line, because Claude Code reads `AGENTS.md` only where no
`CLAUDE.md` exists; the checklist's note says so (`src/lib/setup.ts:35`). `hooks add decisions` does
the same. An install from before is listed as outdated until the import is there, so
`wikipoke update` adds it. `hooks remove` keeps the line while `AGENTS.md` exists. The rules are
[the installer's](../components/install.md), the reasons [the decision's](../decisions/claude-imports-agents.md).

## `hooks add decisions`

The one hook that runs no notifier. It adds its own block to `AGENTS.md`, between
`wikipoke:decisions` markers so it never touches the `agents` block, and places
`wiki/.inbox/.gitignore` holding `*` unless an agent already wrote one. It does not write the
notifier, and on its own it does not count as an installed hook for the invitation, which then
opens with "No notifier hook was installed". If the project's `CONVENTIONS.md` has no "Decisions
worth recording" section, it says so as a `by hand` line naming the template. `hooks remove
decisions` takes the block out and keeps the ignore file while anything else is in the inbox. See
[the decision](../decisions/capture-decisions.md).

## `hooks add context`

Since `b8a1e63`, the one hook split across tools. It always adds a `PreToolUse` entry to
`.claude/settings.json` on Claude Code's file tools and, since `d4116d3`, its `Bash` tool, running
the notifier with `context`, beside the
`claude` hook's `SessionStart` entry if there is one and never in place of it; and it writes
`.opencode/plugin/wikipoke-context.js` only when the project shows OpenCode's signs
(`src/lib/install.ts:362`). It installs the notifier script, which it runs, but it is not a
notifier: alone, the invitation still opens with "No notifier hook was installed" and names it. Like
`decisions` it has no signs, so the listing never calls it `used here` and the checklist never ticks
it. `hooks remove context` takes out its settings entry and the plugin, and the script stays while
any hook that runs it is left. What it says is [the lookup's answer](../components/pages.md).

## The `--dir` contract

`--dir docs/wiki` writes `{"wiki":"docs/wiki"}` to `.wikipoke.json`, and from then on every
template is rendered with that path substituted for `{{WIKI}}` — the skills say `docs/wiki`, the
hooks run `docs/wiki/.wikipoke-hook.sh`, and `CONVENTIONS.md` documents `docs/wiki`. Passing the
default back (`--dir wiki`) drops the `wiki` key, and removes the config file when nothing else is
left in it rather than writing a redundant one (`src/lib/install.ts:245`). Until `5f746ab` the file
was rewritten as `{"wiki": …}` alone, which would have erased the
[size budgets](../decisions/size-budgets.md) a project keeps in the same file; every other key now
survives `--dir`.

Moving an existing wiki is therefore three steps and no magic: move the folder, edit
`.wikipoke.json`, run `init` again to re-render the skills. Nothing scans for a wiki, so nothing
can find the wrong one.

## What it refuses

Every path here goes through `place()` / `unplace()`, which respect the
[`managed by wikipoke` marker](../concepts/file-ownership.md). A pre-existing `post-commit` hook,
a `SKILL.md` someone edited by hand, an unparseable `.claude/settings.json` — each is left exactly
as it is, and the command prints a `by hand` line telling the person what to add. That is the
whole conflict-resolution strategy, and it is the same for `init`, `hooks add`, `hooks remove` and
`uninstall`.

Following a `by hand` line has to be enough. For the git hook it once was not: `hooks` counted a
`post-commit` as installed only when it carried the marker, and the line the person was told to add
(`src/lib/install.ts:352`) has none, so a hook installed exactly as instructed was listed as missing
forever. Since `25997d8` the git hook counts as installed when `post-commit` runs the notifier
(`src/lib/install.ts:320`), and a project-owned file is never reported as outdated, since the only
thing in it that can fall behind is the notifier it runs (`src/lib/install.ts:314`). The marker
still decides what wikipoke may rewrite; adding it to the person's line would hand their whole
file over.
