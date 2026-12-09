---
title: OKF 0.3 without renaming wikipoke's keys
type: decision
responsibility: Why the wiki follows Open Knowledge Format 0.3 where OKF has a key of its own, and keeps `sources:` and its other keys unprefixed and with their own meaning.
sources:
  - AGENTS.md
  - templates/CONVENTIONS.md
  - src/lib/lint.ts
synced: 82d6377
sources_key: 575d69573659
decided_by: person
reversible: true
related:
  - ../architecture.md
  - ../components/checks.md
  - ../concepts/schema-lives-in-the-wiki.md
  - ../concepts/two-axes-of-staleness.md
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-08T11:57:50Z }
verified: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
---

**Decision.** Every wiki wikipoke writes is an Open Knowledge Format v0.3 bundle, and stays one
without renaming anything wikipoke already wrote. Where OKF has a key of its own, wikipoke uses it
as OKF means it: `type`, `title`, `status`, `superseded_by`, `generated`, `verified`, and
`okf_version` on `index.md`. Every other key keeps its plain name, with no `x-wikipoke-` prefix,
and `sources:` keeps meaning the code paths and globs a page documents, although OKF defines
`sources` as a list of `{ resource: … }` maps saying where a concept came from. Daniel took it while
`b8a1e63` moved the wiki from OKF 0.2 to 0.3; `AGENTS.md` records it (`AGENTS.md:15`) and
`CONVENTIONS.md` tells every wiki what an OKF reader makes of its keys
(`templates/CONVENTIONS.md:99`).

**Why it is safe to keep the names.** OKF readers must keep keys they do not know and must not
reject them, so `responsibility:`, `synced:`, `sources_key:`, `confidence:`, `decided_by:` and the
rest travel through any OKF tool untouched. The one collision is `sources:`: an OKF reader expects
maps, finds strings, warns about those entries and ignores them. Nothing an OKF reader needs is in
them; they are drift's index, and only wikipoke reads them.

**The two alternatives set aside.**

Prefixing every wikipoke key, `x-wikipoke-sources:`, `x-wikipoke-synced:` and so on, would have
been the textbook way to mark an extension. It was rejected because it churns the frontmatter of
every wiki already written, with nothing gained for a reader that already ignores unknown keys,
and because every page would read worse for the people and agents who write it by hand.

Rewriting to OKF's native shape, `sources: [{ resource: ../src/x.ts }]` and `responsibility` moved
to OKF's `description`, was rejected harder. It breaks every existing wiki outright. A `resource`
is resolved relative to the page, so the same file would be spelled differently on every page and
drift, coverage, `key` and `pages` would all have to resolve paths per page. And a glob, which
`sources:` allows (`src/jobs/*.ts`), is not a resource at all.

**What the checks enforce.** Lint follows OKF on the keys that are OKF's: `index.md` must declare
`okf_version: "0.3"`, quoted (`src/lib/lint.ts:445`), a `status:` must be one of OKF's three values,
a `superseded_by:` goes only on a deprecated page and a deprecated decision must name one
(`src/lib/lint.ts:148`), and only the two trust keys may hold a map (`src/lib/lint.ts:415`). It never
asks for a prefix and never reads `sources:` as OKF would. See [the checks](../components/checks.md).

**Reversible**, at a price that grows with every wiki: going to prefixes or to the native shape
later is the same migration it would be now, on more pages. A wiki written so far needs nothing to
stay conformant beyond `okf_version: "0.3"` in its index, which the next ingest pass that writes
`index.md` adds.
