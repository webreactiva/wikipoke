---
title: The CLI never writes a page
type: decision
responsibility: Why version 0.2 moved the writing out of the CLI and into the skills, and what was given up.
sources:
  - AGENTS.md
  - src/bin/wikipoke.ts
synced: 82d6377
sources_key: d022e8a241e8
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-08T11:57:50Z }
confidence: inferred
related:
  - ../concepts/skills-as-product.md
  - ./notify-never-write.md
verified: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
---

**Decision.** The skills write the wiki — three when 0.2 drew this line; of the six now, four write
pages, `wikipoke-implement` writes only inbox notes and `wikipoke-agents` nothing in the wiki; `wikipoke check` only measures. No publish step, no
staging area, no writer lock, no completeness seal.

**The discarded alternative was built and shipped.** Version 0.1, on this repository's `main`
history, put the CLI in charge of writing: it planned batches, staged pages, held a writer lock and
sealed a wiki as complete. The README records what happened to it — *"agents ended up driving the
CLI instead of following the skills, and every real run surfaced new rules to add"*. Two distinct
failures. The agent spent its attention operating a tool rather than reading code, and every rule
the tool learned had to be encoded in JavaScript, released, and installed, when the same rule as a
sentence in a skill would have taken effect on the next run.

There is a third, quieter failure in a writing CLI: a lock and a staging area only make sense if
something can be half-written. Pages written directly by an agent, one at a time, are never in a
half-state a tool has to protect.

**What it costs.** Nothing enforces the process. An agent can ignore a skill, and no lock stops two
sessions from writing the same page — so the guarantees moved from the process to the *artifact*:
the frontmatter contract, `sources:`, `synced:` and the link graph are all checkable after the fact
by `lint`, which is the reason they exist in that shape. The project keeps the line drawn in
`AGENTS.md`.

That line moved twice. The first time was `12ff4b8`. Until then it read "the CLI only measures": CLI code was added
only for a check that is deterministic and read-only. `wikipoke atlas` is not a check — it renders
the wiki in a browser and can write a static site — so the rule now reads "the CLI measures it and
shows it, and never writes in it", with atlas named as the one other place CLI code may go, on the
condition that it reads the wiki and writes only outside it (`AGENTS.md:5`). The boundary this page
records is intact: what the CLI may not do is write a page. What changed is that "read-only" now
means read-only *toward the wiki*, not "prints and exits"; see [the atlas](../components/atlas.md)
for how `--out` refuses a target inside it.

The pressure comes back from the agents themselves. An OpenCode agent that mistyped the checkpoint
asked for a `wikipoke seal`, a command that would write it. The fix stayed on this side of the line
(`aafa306`): the skills write the checkpoint with a `printf` around `git rev-parse HEAD`, which
takes the typing away from the agent without giving the CLI its first write. A command that writes
one file is how 0.1 started. The next ask was a `wikipoke refresh`; `init` already refreshed the
skills, and what was missing was saying so, and listing the outdated hooks instead of rewriting
them. The ask came back as #42, and `wikipoke update` (`9305eff`) answered it on the install
side of the line: it rewrites the managed files `init` and `hooks add` already wrote, outside the
wiki, and still writes no page (`src/bin/wikipoke.ts:259`).

Decision capture (`35f9c8a`) came close to the line and stayed on this side of it. Notes go into
`wiki/.inbox/`, but agents write them; the CLI only counts them in drift and, through `hooks add
decisions`, places the inbox's one-line `.gitignore` — setup next to the schema and the notifier,
which `init` and `hooks` already wrote under the wiki directory, never a page and never a note
([the decision](./capture-decisions.md)). Turning a note into a page is `wikipoke-ingest`'s, with a
person there.

The content key (`942d6a6`, `wikipoke key`, `src/bin/wikipoke.ts:307`) follows the same line. It
hashes each page's sources and prints the value, and the skill copies that value into
`sources_key:`, the way it writes the checkpoint: the CLI prints, the skill writes. `check drift
--against <ref>` reads a commit and writes nothing either. Neither command adds a write.

The second move, `b8a1e63`, was a word: CLI code may now go to "a check or a lookup that is
deterministic and read-only (`check`, `key`, `pages`)" (`AGENTS.md:7`). `key` had been a lookup all
along under a rule that named only checks; `wikipoke pages` made the gap visible. It asks the
`sources:` index from the code's side and prints which pages document a file
([the lookup](../components/pages.md)). Its `--hook` mode, behind the `context` hook, is the
nearest the CLI has come to the line: it remembers which pages it already named in a session. That
memory lives in the system's temporary folder, outside the repository, and it is never a page, so
the wiki stays the skills' alone.

`init` asking questions since `f5879b8` does not move the line either. The interactive path in
`src/lib/setup.ts` writes through the same `init()` and `addHooks()` as the plain run, so it writes
the setup a wiki needs and never a page; see [the interactive init](./interactive-init.md).

This page is `confidence: inferred` about the reasoning: the outcome is documented in the README's
["Where this comes from"](../../README.md#where-this-comes-from), but the repository was squashed to a single commit, so the 0.1 code and
its history are not here to read.
