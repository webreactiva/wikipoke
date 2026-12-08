---
title: Hooks notify, they never write
type: decision
responsibility: Why no hook updates the wiki automatically, and why the notifier can never fail.
sources:
  - templates/wikipoke-hook.sh
  - templates/post-commit
synced: 66343b2
sources_key: 1c9f3b262f4f
related:
  - ../components/hooks.md
generated: { by: claude-code/claude-opus-5-5, at: 2026-12-07T23:49:59Z }
verified: { by: claude-code/claude-opus-5-5, at: 2026-12-08T00:19:47Z }
---

**Decision.** Every hook runs the same notifier, which reports and stops. Writing the wiki always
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
  `b43398e` it says in one line that the wiki goes unchecked (`templates/wikipoke-hook.sh:21`).
- **It exits early on an unseeded wiki.** No `.wikipoke-state.json`, nothing owed: installing
  wikipoke does not start nagging.

The agent-facing hooks put the same output in front of a model instead of a person, which is the
one place automation is welcome: the agent reads that the wiki is three commits behind and can
*offer* to run the skill. The offer is still a person's to accept.
