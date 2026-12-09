---
title: CLAUDE.md imports AGENTS.md instead of carrying its own copy
type: decision
responsibility: Why the agents and decisions hooks reach Claude Code through an @AGENTS.md line in CLAUDE.md rather than a second copy of their blocks, and why removing a hook leaves that line while AGENTS.md exists.
sources:
  - src/lib/install.ts
  - src/lib/setup.ts
synced: 82d6377
sources_key: 71d025e26e7a
decided_by: person
reversible: true
related:
  - ../components/install.md
  - ../components/hooks.md
  - ../concepts/file-ownership.md
  - ../flows/install.md
generated: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
---

The `agents` and `decisions` hooks write their blocks into `AGENTS.md`, and until `4943211` that was
all: Codex and the agents that read `AGENTS.md` got them, and Claude Code, which reads `AGENTS.md`
only where no `CLAUDE.md` exists, often did not. Since then both hooks make `CLAUDE.md` import
`AGENTS.md` with one line, `@AGENTS.md`, created as the whole file when there is no `CLAUDE.md`
(`src/lib/install.ts:478`). Daniel confirmed the mechanism: Claude Code follows an `@AGENTS.md`
import in `CLAUDE.md`. This repository got its own `CLAUDE.md` that way, holding only the import.
The details of where the line goes and when it counts as present are
[the installer's](../components/install.md).

## What was set aside, and why

The obvious alternative is a second copy: write the same blocks into `CLAUDE.md`, between the same
markers. Two copies of one instruction drift apart the first time someone edits one by hand, and
an upgrade would have two blocks to compare and rewrite in a file the project owns. The import
keeps one source of what every agent is told, which is the same rule
[`wikipoke-agents`](../components/skills.md) follows for the project's own instructions: content in
`AGENTS.md`, `CLAUDE.md` reduced to an import. A `CLAUDE.md` that is already a link to `AGENTS.md`
is the same file, and gets nothing (`src/lib/install.ts:473`). The weighing of a copy against an
import is this page's reading of the code and of the commit, not something Daniel stated.

## Why removing a hook keeps the line

`hooks remove agents` and `hooks remove decisions` take their blocks out and leave the import while
`AGENTS.md` exists (`src/lib/install.ts:491`). A line wikipoke added and the same line a person wrote
are indistinguishable, and a project that keeps an `AGENTS.md` without wikipoke's blocks still wants
Claude Code to read it; removing the line would silently cut Claude Code off from the project's own
instructions. Once `AGENTS.md` is gone the import points at nothing, so it goes, with `CLAUDE.md`
when it held nothing else. That asymmetry is deliberate, the same caution as
[the ownership rules](../concepts/file-ownership.md): wikipoke takes back only what it can tell is
its own.

An install from before `4943211` has no import, so `outdated()` lists both hooks as outdated until
there is one (`src/lib/install.ts:312`), and `wikipoke update` adds it. Reversing the decision is a
matter of dropping the line from the two hooks; no stored data depends on it.
