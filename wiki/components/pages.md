---
title: The pages lookup and the context answer
type: entity
responsibility: Which pages document a file, from the code's side; the staleness verdict it shares with drift, and the once-per-session note the context hook builds on it.
sources:
  - src/lib/pages.ts
  - src/lib/context.ts
synced: b8a1e63
sources_key: 5a9a2d089497
related:
  - ./cli.md
  - ./checks.md
  - ./hooks.md
  - ../concepts/two-axes-of-staleness.md
  - ../decisions/notify-never-write.md
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-08T11:57:50Z }
---

`sources:` has always been an inverted index: drift reads it from a page to its files. Since
`b8a1e63`, `wikipoke pages <file>...` reads it the other way, from a file to the pages that document
it, so an agent about to change a file can learn which decisions constrain it before it undoes one.
It is a lookup, not a check, and like `key` it reads and prints: the line `AGENTS.md` draws for CLI
code was widened in the same commit to "a check or a lookup that is deterministic and read-only"
([the decision](../decisions/cli-read-only.md)).

## Two ways a page documents a file

A page counts when its `sources:` claim the file, or when its body cites lines of it, and the
answer says which (`via`, `src/lib/pages.ts:21`), with the cited lines once each, in order
(`src/lib/pages.ts:81`). Citations count because a page often explains a file it does not own:
this page cites `src/lib/drift.ts`, which [the checks](./checks.md) claim, and a reader about to
change `judge()` wants both.

The order is the point of the command. Decisions in force come first, every other page after them,
and deprecated decisions last (`src/lib/pages.ts:101`): a decision is the page that says what not to
undo, and a reversed one constrains nothing. A file no page documents is not an empty answer. When
`.wikipokeignore` keeps it out of the wiki, the answer says so. Otherwise it points at
`wikipoke-ingest <file>` (`src/lib/pages.ts:113`). Git is asked for the ignored files only when some
file has no page, and once for all of them (`src/lib/pages.ts:104`).

Paths are taken as someone types them and made relative to the repository root. A path outside the
repository, or inside the wiki, has no answer, because a page is not code a page documents
(`src/lib/pages.ts:46`); the CLI turns that into exit 2.

## The same verdict as drift

Each page carries its state: `current`, `stale`, or `unknown` when drift would skip it (no contract,
or a lost `synced:` with no usable key). That verdict is not recomputed here. The per-page judgment
that used to live inside drift's loop moved in `b8a1e63` into `judge()`
(`src/lib/drift.ts:222`), which answers by `synced:` when the commit exists and by `sources_key:`
when a squash took it away, exactly as described in
[the two axes of staleness](../concepts/two-axes-of-staleness.md). Drift and `pages` both call it, so
they cannot disagree about a page. `judging()` (`src/lib/drift.ts:202`) is the working-tree version
of what it needs, each git call made at most once per run; `pages` asks it lazily, only for pages
that match a file, and once per page however many files it documents (`src/lib/pages.ts:62`).

## The context hook's answer

`hookAnswer()` turns one agent tool call into one short note or nothing (`src/lib/context.ts:60`).
The call arrives in Claude Code's hook shape, and the OpenCode plugin builds the same shape
([the hooks](./hooks.md)). Only the tools that open a file and the ones that change it get an
answer (`src/lib/context.ts:21`); a search, a shell command, a file no page documents, or a file
documented only by deprecated decisions gets silence (`src/lib/context.ts:71`).

The rule that keeps it from becoming noise is "once":

```
Read  src/x.ts   ── every page not yet named this session ──► "read the page before exploring"
Edit  src/x.ts   ── every decision on it not yet named for an edit ──► "keep to it, or tell the person"
                 ── and the other pages not yet named ──► "a change here may leave these stale"
```

A page is named the first time the agent meets it. A decision is named once more, the first time the
agent goes to change code it constrains, because that is the moment it matters
(`src/lib/context.ts:79`). Each part names five pages at most and points at `wikipoke pages` for the
rest (`src/lib/context.ts:25`). A stale page is still named, flagged as stale with "where they
disagree, the code is right" (`src/lib/context.ts:54`): the agent should read it, not trust it.

Remembering what it already said is the one thing it writes, and it writes it outside the
repository: a JSON list per session in the system's temporary folder, named by a hash of the root and
the session id (`src/lib/context.ts:36`). It never writes the wiki and never calls a model, which is
what keeps it on the right side of [notify, never write](../decisions/notify-never-write.md). When
that file cannot be written, the agent is told again next time: noise, not harm
(`src/lib/context.ts:105`). Without a session id nothing is remembered at all.

The answer is the JSON Claude Code reads from a hook, `hookSpecificOutput.additionalContext`, under
the event the call named (`src/lib/context.ts:110`). It never fails: malformed input throws inside
`hookAnswer()`, and the CLI swallows it ([the entry point](./cli.md)).
