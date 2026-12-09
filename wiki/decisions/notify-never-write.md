---
title: Hooks notify, they never write
type: decision
responsibility: Why no hook updates the wiki automatically, and why the notifier can never fail.
sources:
  - templates/wikipoke-hook.sh
  - templates/post-commit
  - src/lib/context.ts
synced: 82d6377
sources_key: e8b2607c4293
related:
  - ../components/hooks.md
  - ../components/pages.md
generated: { by: claude-code/2.1, at: 2026-12-09T17:04:50Z }
verified: { by: claude-code/claude-opus-5-5, at: 2026-12-08T00:19:47Z }
---

**Decision.** Every hook that runs anything runs the same script, which reports and stops. Writing the wiki always
takes a person launching `wikipoke-ingest`.

**The discarded alternative** is the obvious one: a post-commit hook that calls an agent to
reconcile the pages. It fails on both halves. Unattended writing produces pages nobody reviewed —
and an unreviewed page is worse than a missing one, because a reader trusts it. And a hook that
calls a model makes every commit slow, expensive and occasionally non-deterministic, in a place
where people expect neither latency nor cost.

**Three properties follow**, and all three are load-bearing:

- **It never fails.** Every path in `wiki/.wikipoke-hook.sh` ends in `exit 0`, including "wikipoke
  is not installed" and "not a git repository". A hook that can break a commit gets uninstalled.
- **It is silent when the wiki is current, and only then.** Which is why `drift` prints nothing on a clean run — a
  notifier that speaks every time is muted within the week, and then speaks to nobody when it
  matters. The notifier used to run `coverage` too; `aafa306` took it out, because a backlog is
  never clean on a wiki seeded honestly and the notifier had become one that speaks every time.
  The converse matters as much: with no CLI to run, silence would read as a current wiki, so since
  `b43398e` it says in one line that the wiki goes unchecked (`templates/wikipoke-hook.sh:27`).
- **It exits early on an unseeded wiki.** No `.wikipoke-state.json`, nothing owed: installing
  wikipoke does not start nagging.

The agent-facing hooks put the same output in front of a model instead of a person, which is the
one place automation is welcome: the agent reads that the wiki is three commits behind and can
*offer* to run the skill. The offer is still a person's to accept.

**The `context` hook (`b8a1e63`) speaks while the agent works, and keeps the decision.** It runs the
same script in its other mode (`templates/wikipoke-hook.sh:19`) and tells the agent which pages
document the file it opens or edits, through a file tool or, since `d4116d3`, a plain shell command
([the answer](../components/pages.md)), which is reading the wiki,
not writing it. The three properties hold, with one turned around on purpose. It never fails: every
path still ends in `exit 0`, and the CLI swallows any error in that mode. It never calls a model. It
exits early on an unseeded wiki. But a missing CLI is silent in this mode (`templates/wikipoke-hook.sh:26`):
the line saying the wiki goes unchecked is worth hearing once per session from the notifier, not
before every file. The one thing it writes is the list of pages it already named this session, in
the system's temporary folder, outside the repository; it never touches a page. It is not a
notifier either, since it never says the wiki is behind, which is why the code counts it apart from
the five ([the hooks](../components/hooks.md)).
