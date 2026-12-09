---
okf_version: "0.3"
title: The wikipoke wiki
description: What wikipoke's own repository knows about itself, written and kept by its skills.
---

# The wikipoke wiki

What this repository knows about itself. Start at
[architecture](./architecture.md); the schema every page follows is in
[CONVENTIONS.md](./CONVENTIONS.md).

## Architecture

- [architecture.md](./architecture.md) — the map of wikipoke: who writes the wiki, who only measures it, and where the boundary between them is drawn.

## Flows

- [flows/check.md](./flows/check.md) — what happens between typing `wikipoke check` and the exit code, across the CLI and the three checks.
- [flows/ingest-pass.md](./flows/ingest-pass.md) — the loop a person and an agent run to seed, reconcile or extend the wiki, and where the checkpoint moves.
- [flows/install.md](./flows/install.md) — what `wikipoke init`, `wikipoke update` and `wikipoke hooks add` actually write, in what order, and what they refuse to touch.

## Components

- [components/cli.md](./components/cli.md) — how `src/bin/wikipoke.ts` dispatches the eight commands and what each exit code means.
- [components/checks.md](./components/checks.md) — what drift, coverage and lint each decide, and why all three are deterministic and read-only.
- [components/lib.md](./components/lib.md) — the git, frontmatter, glob and page-listing helpers the three checks share, and the constraints each one encodes.
- [components/install.md](./components/install.md) — how init, update, hooks add/remove and uninstall write files without ever taking something the project owns.
- [components/hooks.md](./components/hooks.md) — the seven optional hooks, the one script six of them run (as the notifier or in context mode), and why none of them can write the wiki.
- [components/pages.md](./components/pages.md) — which pages document a file, from the code's side; the staleness verdict it shares with drift, and the once-per-session note the context hook builds on it, from a file tool or a plain shell command.
- [components/atlas.md](./components/atlas.md) — how `wikipoke atlas` turns the wiki into one snapshot that a browser page renders, served live or exported as a static site, without ever writing in the wiki.
- [components/skills.md](./components/skills.md) — what each skill template instructs the agent to do, and the boundaries the wiki skills share.

## Concepts

- [concepts/skills-as-product.md](./concepts/skills-as-product.md) — why most of wikipoke's behaviour lives in Markdown templates that no code ever reads.
- [concepts/two-axes-of-staleness.md](./concepts/two-axes-of-staleness.md) — why the wiki tracks both a repository checkpoint and a per-page `synced:`, and what each one catches that the other misses.
- [concepts/coverage-as-debt.md](./concepts/coverage-as-debt.md) — why uncovered code never fails a check, and what that buys.
- [concepts/over-broad-sources.md](./concepts/over-broad-sources.md) — how a too-wide `sources:` entry makes coverage lie, and what the check does about it.
- [concepts/file-ownership.md](./concepts/file-ownership.md) — the `managed by wikipoke` marker, and the three ownership rules every write goes through.
- [concepts/schema-lives-in-the-wiki.md](./concepts/schema-lives-in-the-wiki.md) — why CONVENTIONS.md, a file the project owns and edits, is the authority the checks read from.

## Decisions

- [decisions/capture-decisions.md](./decisions/capture-decisions.md) — why agents note decisions in an uncommitted inbox as they implement, why one strict, editable section of CONVENTIONS.md decides which ones count, and why the hook that asks for them is not a notifier.
- [decisions/checkpoint-fallback.md](./decisions/checkpoint-fallback.md) — why, after a squash or rebase merge, drift counts from the commit that wrote the lost checkpoint instead of calling the wiki broken, when it refuses to, and why `--strict` lets the squash warnings pass.
- [decisions/claude-imports-agents.md](./decisions/claude-imports-agents.md) — why the agents and decisions hooks reach Claude Code through an @AGENTS.md line in CLAUDE.md rather than a second copy of their blocks, and why removing a hook leaves that line while AGENTS.md exists.
- [decisions/cli-read-only.md](./decisions/cli-read-only.md) — why version 0.2 moved the writing out of the CLI and into the skills, and what was given up.
- [decisions/content-key.md](./decisions/content-key.md) — why every page also carries what its sources hashed to, beside the commit rather than instead of it, and why the CLI prints the key instead of writing it.
- [decisions/interactive-init.md](./decisions/interactive-init.md) — why `wikipoke init` asks a person step by step with a bundled @clack/prompts, why agents never see it, and which of its choices are hard to undo.
- [decisions/notify-never-write.md](./decisions/notify-never-write.md) — why no hook updates the wiki automatically, and why the notifier can never fail.
- [decisions/okf-keys-unprefixed.md](./decisions/okf-keys-unprefixed.md) — why the wiki follows Open Knowledge Format 0.3 where OKF has a key of its own, and keeps `sources:` and its other keys unprefixed and with their own meaning.
- [decisions/own-viewer.md](./decisions/own-viewer.md) — why the wiki is shown in wikipoke's own HTML viewer instead of a third-party one like Obsidian, and what that choice leaves open.
- [decisions/plain-markdown-links.md](./decisions/plain-markdown-links.md) — why the wiki uses `[text](./page.md)` and reports `[[term]]` instead of resolving it.
- [decisions/size-budgets.md](./decisions/size-budgets.md) — why lint measures the wiki's size and the distance from index.md only when a project sets budgets in .wikipoke.json, in approximate tokens, and why a hops budget replaces "not listed in index.md".
- [decisions/typescript-two-ways.md](./decisions/typescript-two-ways.md) — why the CLI runs from its TypeScript sources in development but ships compiled, and what that costs.
