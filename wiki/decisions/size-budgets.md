---
title: Size budgets are opt-in, and distance can replace the index listing
type: decision
responsibility: Why lint measures the wiki's size and the distance from index.md only when a project sets budgets in .wikipoke.json, in approximate tokens, and why a hops budget replaces "not listed in index.md".
sources:
  - src/lib/lib.ts
  - src/lib/lint.ts
  - templates/CONVENTIONS.md
synced: 0c8c9b0
sources_key: 67a5a5da9152
decided_by: person
reversible: true
related:
  - ../components/checks.md
  - ../components/lib.md
  - ../concepts/coverage-as-debt.md
generated: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
verified: { by: claude-code/2.1, at: 2026-12-10T01:15:14Z }
---

The wiki exists to save tokens: an agent with no memory should find what it needs in a few reads.
A growing wiki loses that quietly — `index.md` becomes the most expensive file to read, pages grow
long, some end up several links from the index — and until `5f746ab` nothing measured it. Since
then lint can, through three budgets in `.wikipoke.json`, `{ "budgets": { "index": 4000, "page":
3000, "hops": 2 } }`: two sizes and one distance. How each is measured is
[the checks' page](../components/checks.md); this page is why they look the way they do.

## Off unless a project sets them

Daniel asked for the budgets to be optional, and that is the shape: `readBudgets()` returns no
budgets when the key is absent (`src/lib/lib.ts:131`), and then nothing is measured and nothing is
printed. The alternative set aside was a default limit every wiki is held to. A size nobody chose
would turn into warnings on wikis that are fine for their project, the same standing noise the
notifier once made by repeating coverage (see [coverage as debt](../concepts/coverage-as-debt.md));
and once a project sees warnings it did not ask for, it learns to ignore the ones that matter. A
budget is therefore a warning even when it is set: a plain `check` stays green, and only `--strict`
in a project that turned budgets on fails on one. A malformed budget is a warning naming the key,
and the rest of the run goes on (`src/lib/lint.ts:87`).

## Approximate tokens, not a tokenizer

`approxTokens()` is a quarter of the characters (`src/lib/lib.ts:152`). A real tokenizer would be a
runtime dependency, different for each model the reading agent might use, and a budget only has to
be in the right order of magnitude to say "this index is too long to read first". This half was an
implementation choice, not Daniel's.

## Distance replaces "listed in index.md"

Before budgets, lint warned about every page missing from `index.md`, which makes the index grow
with the wiki until it is the problem the `index` budget names. With `hops` set, that warning is not
given (`src/lib/lint.ts:259`), and a breadth-first walk over the links measures how far each page is
from the index instead (`src/lib/lint.ts:262`). The index may then list areas, each area's page
linking down to its own, which is how a large wiki stays cheap to enter. Keeping both rules would
have made the two budgets fight: the `index` budget asks for fewer lines and the listing rule for
one line per page. Without `hops` the old rule stands, so a wiki that sets no budgets reads exactly
as before.

The ingest skill acts on what these warn about in the same pass: a page over its budget is split,
an index over its budget lists areas ([the skills](../components/skills.md)).
