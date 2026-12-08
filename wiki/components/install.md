---
title: The installer
type: entity
responsibility: How init, update, hooks add/remove and uninstall write files without ever taking something the project owns.
sources:
  - src/lib/install.ts
synced: b8a1e63
sources_key: 3c41bb713f14
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-08T11:57:50Z }
related:
  - ../concepts/file-ownership.md
  - ./hooks.md
---

The only module in wikipoke that writes anything outside the wiki, and it writes nothing it made
up: every file is a template from `templates/` with `{{WIKI}}` replaced by the repository's real
wiki path (`src/lib/install.ts:139`). That substitution is what lets a project keep its wiki in
`docs/wiki` and still get skills, hooks and a schema that say `docs/wiki` — nothing downstream has
to look the path up, so nothing downstream can disagree about it. A path `chooseWiki()` refuses
makes `init()` throw rather than report (`src/lib/install.ts:228`): the CLI refuses it first, so
only a programmatic caller gets here, and a report that says nothing went wrong while no file was
written is worse than none.

It finds `templates/` through a single relative URL, which resolves from the sources and from the
build alike only because `src/lib/` and `dist/lib/` sit at the same depth. That is why `df4db0e`
moved the modules under `src/` instead of renaming them in place; see
[the build decision](../decisions/typescript-two-ways.md).

Two primitives carry the whole
[ownership rule](../concepts/file-ownership.md): `place()` writes a file only when it is missing or
still carries the `managed by wikipoke` marker, and `unplace()` deletes one under the same
condition (`src/lib/install.ts:163`). Anything else is left alone and reported as a line in
`report.manual` — a step for the person to do by hand, printed in yellow. No flag overrides this.

Three kinds of file, three different rules:

```
templates copied whole     skills, the notifier, the two opencode plugins, the cursor rule
   └── place() / unplace(), marker-gated

the project's from birth   wiki/CONVENTIONS.md · wiki/.wikipokeignore
   └── written once, then `kept` forever, even by a later `init`   (src/lib/install.ts:245)

shared files, edited       .claude/settings.json · AGENTS.md
   └── only wikipoke's own entry is added or removed; the rest is preserved
```

The shared-file cases are where the care shows. `wireClaude()` parses `.claude/settings.json`,
adds one entry and writes the JSON back. Since `b8a1e63` wikipoke keeps two entries there, each
under its own event and described once in `CLAUDE_ENTRIES` (`src/lib/install.ts:86`): the `claude`
hook's `SessionStart` entry and the `context` hook's `PreToolUse` entry. Both run the same script,
so they are told apart by the ` context` argument at the end of the command
(`src/lib/install.ts:91`, `src/lib/install.ts:96`); without that, adding or removing one would take
the other with it. Since `b43398e` the command is anchored to the project,
`sh "$CLAUDE_PROJECT_DIR/<wiki>/.wikipoke-hook.sh"` (`src/lib/install.ts:76`), because Claude Code
runs it from wherever the session started, a subdirectory included, and quoted for a path with
spaces (#47). The 0.4 command, `sh <wiki>/.wikipoke-hook.sh`, still counts as installed
(`src/lib/install.ts:78`). An entry is current only when it is the one wikipoke entry under its
event, with this version's matcher and command (`src/lib/install.ts:510`); a timeout the project
changed by hand stays the project's. Anything else shows as outdated (`src/lib/install.ts:286`) and is
replaced rather than kept beside the new one (`src/lib/install.ts:529`). Until `b8a1e63` "current"
meant only that the command appeared somewhere in the file. `unwireClaude()` removes the hook's entry,
then its event if nothing else is under it, then `hooks`, then the file itself, pruning empty
directories on the way up (`src/lib/install.ts:550`). Unparseable JSON is never overwritten — it
returns `"manual"` and the person is told what to add. `AGENTS.md` gets the same treatment through
HTML-comment delimited blocks — two since `35f9c8a`, the `agents` notifier block and the
`decisions` block, each with its own markers — and is deleted only if removing a block leaves
nothing else. `addBlock()` replaces a block where it sits, so text the project wrote after it stays
after it; before, the `agents` block was cut out and appended again at the end
(`src/lib/install.ts:411`).

The `decisions` hook is the one that writes inside the wiki: besides its block it places
`wiki/.inbox/.gitignore` holding `*`, and a bare `*` an agent wrote in a fresh clone counts as
wikipoke's. It runs no script, so `RUNS_SCRIPT` keeps it from installing `.wikipoke-hook.sh` or
keeping it alive (`src/lib/install.ts:119`, `src/lib/install.ts:461`), and removing it keeps the
ignore file while anything else is in the inbox; see
[the decision](../decisions/capture-decisions.md). Until `b8a1e63` that was `NOTIFIES`, when every
hook that ran the script was a notifier. The `context` hook broke the equation: it runs the script
but tells nobody the wiki is behind, so `NOTIFIES` now answers "does it count as a notifier" for the
CLI's invitation, and `RUNS_SCRIPT` answers "does the script live as long as it does"
(`src/lib/install.ts:117`).

`context` is also the one hook split across tools. `hooks add context` always wires the Claude Code
entry, since Claude Code cannot be detected from a repository, and writes
`.opencode/plugin/wikipoke-context.js` only when the project shows OpenCode's signs
(`src/lib/install.ts:353`). Its outdated check follows the same line: a missing plugin is not
outdated, only one that carries the marker and differs from the template
(`src/lib/install.ts:291`). Removing it takes out both (`src/lib/install.ts:390`).
See [the hooks](./hooks.md) for what it says.

The git hook's file is the one place a path is looked up rather than templated: it is wherever
`git rev-parse --git-path hooks` says (`src/lib/install.ts:194`), so a `core.hooksPath` set by a
hook manager is followed. Husky 9 is the exception it has to see through. It points git at
`.husky/_`, rewrites every file there on each install, and runs the hook of the same name one
level up, so a notifier written into `.husky/_/post-commit` was gone by the next `npm install`.
When the hooks directory holds husky's `h` wrapper, `post-commit` goes to its parent instead
(`src/lib/install.ts:200`), `.husky/post-commit`, which a project versions: in a husky repository
the git hook travels with the clone like the other four.

The skills go into both homes every time (`src/lib/install.ts:211`) — six since `3e94960` put
`wikipoke-decision` in the `SKILLS` list — where the hooks go into none.
The difference is not ownership but whether the file acts on its own, and it is the subject of
[what may be written unasked](../concepts/file-ownership.md).

`init` also reports two things it deliberately does not do (`87d9fd0`): hooks an older wikipoke
installed are marked `outdated` rather than rewritten (`src/lib/install.ts:323`), and a
`CONVENTIONS.md` that differs from the current template gets a `by hand` line naming it rather than
a replacement. Since `62cc97d` that line also says when the kept file predates the Open Knowledge
Format shape, with no frontmatter (`src/lib/install.ts:263`): the skills now write the log in that
shape, so its "State and log" section is the part to carry over first. `hooks add decisions` does
the same for a schema with no "Decisions worth recording" section. Both follow [what may be written unasked](../concepts/file-ownership.md).

`init` is idempotent by construction: `place()` returns early when the content already matches, so
re-running it after an upgrade refreshes the skills and reports only what actually changed.
`update()` (`src/lib/install.ts:448`, since `9305eff`) is `init()` followed by `addHooks()` on the
hooks `hookStatus()` marks outdated, the two reports merged into one. Running it is the yes a hook
update waits for, so a hook that is not installed stays out.
`uninstall` is `removeHooks(every hook)` plus the skills in both homes, and deliberately keeps
`wiki/`: the pages are the project's knowledge, not wikipoke's.

One asymmetry worth knowing: `hooks add claude` also writes the Claude skills, because the session
briefing it installs points at a skill that has to exist; `hooks remove claude` does **not** take
them away, since skills are not a hook. Only `uninstall` removes them (`src/lib/install.ts:381`).
