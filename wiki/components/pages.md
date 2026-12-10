---
title: The pages lookup and the context answer
type: entity
responsibility: Which pages document a file, from the code's side; the staleness verdict it shares with drift, and the once-per-session note the context hook builds on it, from a file tool or a plain shell command.
sources:
  - src/lib/pages.ts
  - src/lib/context.ts
  - src/lib/shell.ts
synced: ee0add6
sources_key: bc0cc8c955ef
related:
  - ./cli.md
  - ./checks.md
  - ./hooks.md
  - ../concepts/two-axes-of-staleness.md
  - ../decisions/notify-never-write.md
generated: { by: claude-code/2.1, at: 2026-12-10T09:46:44Z }
---

`sources:` has always been an inverted index: drift reads it from a page to its files. Since
`b8a1e63`, `wikipoke pages <file>...` reads it the other way, from a file to the pages that document
it, so an agent about to change a file can learn which decisions constrain it before it undoes one.
It is a lookup, not a check, and like `key` it reads and prints: the line `AGENTS.md` draws for CLI
code was widened in the same commit to "a check or a lookup that is deterministic and read-only"
([the decision](../decisions/cli-read-only.md)).

## Two ways a page documents a file

A page counts when its `sources:` claim the file, or when its body cites lines of it, and the
answer says which (`via`, `src/lib/pages.ts:22`), with the cited lines once each, in order
(`src/lib/pages.ts:99`). Citations count because a page often explains a file it does not own:
this page cites `src/lib/drift.ts`, which [the checks](./checks.md) claim, and a reader about to
change `judge()` wants both.

The order is the point of the command. Decisions in force come first, every other page after them,
and deprecated decisions last (`src/lib/pages.ts:119`): a decision is the page that says what not to
undo, and a reversed one constrains nothing. A file no page documents is not an empty answer. When
`wiki/.wikipokeignore` keeps it out of the wiki, the answer says so, naming the ignore file by its
path from the root, since `d4116d3` (it said `.wikipokeignore` before, which reads as a file at the
root; `report()` now takes the wiki's name for that). Otherwise it points at
`wikipoke-ingest <file>` (`src/lib/pages.ts:130`). Git is asked for the ignored files only when some
file has no page, and once for all of them (`src/lib/pages.ts:122`).

Paths are taken as someone types them and made relative to the repository root. A path outside the
repository, or inside the wiki, has no answer, because a page is not code a page documents
(`src/lib/pages.ts:47`); the CLI turns that into exit 2. Since `ee0add6` the folders on both sides
are resolved through their links first (`src/lib/pages.ts:61`), because git reports the root by its
real path and an agent names a file as it sees it: on macOS, where `/var` is a link to
`/private/var`, every file of a repository there read as outside it, and the context hook said
nothing. The file's own name is kept, and a folder not made yet resolves through its parent, so a
file a tool is about to create still has an answer.

## The same verdict as drift

Each page carries its state: `current`, `stale`, or `unknown` when drift would skip it (no contract,
or a lost `synced:` with no usable key). That verdict is not recomputed here. The per-page judgment
that used to live inside drift's loop moved in `b8a1e63` into `judge()`
(`src/lib/drift.ts:222`), which answers by `synced:` when the commit exists and by `sources_key:`
when a squash took it away, exactly as described in
[the two axes of staleness](../concepts/two-axes-of-staleness.md). Drift and `pages` both call it, so
they cannot disagree about a page. `judging()` (`src/lib/drift.ts:202`) is the working-tree version
of what it needs, each git call made at most once per run; `pages` asks it lazily, only for pages
that match a file, and once per page however many files it documents (`src/lib/pages.ts:80`).

## The context hook's answer

`hookAnswer()` turns one agent tool call into one short note or nothing (`src/lib/context.ts:63`).
The call arrives in Claude Code's hook shape, and the OpenCode plugin builds the same shape
([the hooks](./hooks.md)). Three kinds of tool get an answer (`src/lib/context.ts:23`): the ones that
open a file, the ones that change it, and, since `d4116d3`, the shell. Anything else, a search for
instance, gets silence, and so does a file no page documents or one documented only by deprecated
decisions (`src/lib/context.ts:94`).

A file tool names one file, and whether it changes it follows from the tool. A shell call names a
command line, and `shellFiles()` (`src/lib/shell.ts:176`) picks out the files it plainly reads or
changes, each once, a change winning over a read; every path is then made relative to the root
against the call's `cwd` (`src/lib/context.ts:74`). So one call can now touch several files, and the
answer is built per file, in order, sharing one memory of what was said: two files of one command
that share a page name it under the first (`src/lib/context.ts:115`). Before `d4116d3` a shell
command always got silence, and the agent that read a file with `cat` or `sed -n` learned nothing.

The rule that keeps it from becoming noise is "once":

```
Read  src/x.ts   ── every page not yet named this session ──► "read the page before exploring"
Edit  src/x.ts   ── every decision on it not yet named for an edit ──► "keep to it, or tell the person"
                 ── and the other pages not yet named ──► "a change here may leave these stale"
Bash  sed -n … src/x.ts; sed -i … src/y.ts   ── the same, file by file: x as a read, y as an edit
```

A page is named the first time the agent meets it. A decision is named once more, the first time the
agent goes to change code it constrains, because that is the moment it matters
(`src/lib/context.ts:97`). Each part names five pages at most and points at `wikipoke pages` for the
rest (`src/lib/context.ts:28`). A stale page is still named, flagged as stale with "where they
disagree, the code is right" (`src/lib/context.ts:57`): the agent should read it, not trust it.

Remembering what it already said is the one thing it writes, and it writes it outside the
repository: a JSON list per session in the system's temporary folder, named by a hash of the root and
the session id (`src/lib/context.ts:39`). It never writes the wiki and never calls a model, which is
what keeps it on the right side of [notify, never write](../decisions/notify-never-write.md). When
that file cannot be written, the agent is told again next time: noise, not harm
(`src/lib/context.ts:125`). Without a session id nothing is remembered at all.

The answer is the JSON Claude Code reads from a hook, `hookSpecificOutput.additionalContext`, under
the event the call named (`src/lib/context.ts:130`). It never fails: malformed input throws inside
`hookAnswer()`, and the CLI swallows it ([the entry point](./cli.md)).

## Reading a command line without running it

`src/lib/shell.ts` reads a command the way a person skimming it would, and its rule is to rather say
nothing than name the wrong pages. It splits the line into simple commands at `;`, `&`, `|`,
parentheses and newlines, honouring quotes, and keeps each command's output redirections apart
(`src/lib/shell.ts:36`). A here-document's body is data, skipped up to its delimiter
(`src/lib/shell.ts:83`), and `2>&1` is a descriptor, not a file (`src/lib/shell.ts:111`). An
unbalanced quote gives up on the whole line (`src/lib/shell.ts:64`).

Then each simple command is judged on its own (`src/lib/shell.ts:130`). Prefixes such as `sudo`,
`env` or `time`, and leading `VAR=value` assignments, are stepped over. The plain readers (`cat`,
`head`, `tail`, `less`, `bat` and a few more, `src/lib/shell.ts:16`) read every plain argument, with
the options that take a value set aside per program (`src/lib/shell.ts:18`). `sed` reads its files
after the script, unless `-e` or `-f` gave the script, and edits them under `-i`. `perl` counts only
with `-e`: `perl script.pl file` runs code rather than reading a file (`src/lib/shell.ts:163`), and
`-i` makes it an edit. `tee` and every output redirection are edits, `/dev/null` aside
(`src/lib/shell.ts:183`). Any other program yields nothing. A word holding something the shell would
expand (a variable, a glob, a backquote, `~`) is never taken as a path (`src/lib/shell.ts:30`). It
never runs the command, and it never resolves a path: that is the caller's, which knows the `cwd`.
